import { concatUint8Arrays, transmuxTsToMp4 } from "./hls-transmuxer";
import { buildDefaultAesIv } from "./m3u8-parser";
import type {
  DownloadTaskSnapshot,
  HlsByteRange,
  HlsOutputFormat,
  HlsSegment,
  ParsedMediaPlaylist,
} from "./types";

const MAX_RETRIES = 3;
const RETRY_DELAYS_MS = [400, 1000, 2000];

export interface HlsDownloadResult {
  blob: Blob;
  filename: string;
  actualFormat: HlsOutputFormat;
  warning?: string;
}

export interface HlsDownloaderOptions {
  taskId: string;
  title: string;
  filename: string;
  playlist: ParsedMediaPlaylist;
  targetFormat: HlsOutputFormat;
  concurrency: number;
  fetchImpl?: typeof fetch;
  onUpdate: (snapshot: DownloadTaskSnapshot) => void;
  onComplete: (result: HlsDownloadResult) => Promise<void>;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function replaceFilenameExtension(
  filename: string,
  newExt: HlsOutputFormat,
): string {
  return filename.replace(/\.[a-z0-9]{2,5}$/i, `.${newExt}`);
}

export class HlsDownloadController {
  private readonly options: HlsDownloaderOptions;
  private readonly fetchFn: typeof fetch;
  private readonly segmentBuffers: Array<Uint8Array | undefined>;
  private readonly keyCache = new Map<string, CryptoKey>();
  private readonly mapCache = new Map<string, Uint8Array>();

  private abortController = new AbortController();
  private paused = false;
  private cancelled = false;
  private pauseWaiters: Array<() => void> = [];
  private failedIndices = new Set<number>();

  private snapshot: DownloadTaskSnapshot;
  private speedSamples: Array<{ time: number; bytes: number }> = [];
  private lastEmitTime = 0;

  constructor(options: HlsDownloaderOptions) {
    this.options = options;
    this.fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.segmentBuffers = new Array(options.playlist.segments.length);
    this.snapshot = {
      id: options.taskId,
      title: options.title,
      filename: options.filename,
      url: options.playlist.url,
      kind: "hls",
      format: options.playlist.isFmp4 ? "mp4" : options.targetFormat,
      status: "preparing",
      totalSegments: options.playlist.segments.length,
      completedSegments: 0,
      failedSegmentIndices: [],
      downloadedBytes: 0,
      speedBytesPerSec: 0,
      createdAt: Date.now(),
    };
  }

  getSnapshot(): DownloadTaskSnapshot {
    return { ...this.snapshot };
  }

  async start(): Promise<void> {
    if (this.options.playlist.isLive) {
      this.updateSnapshot({
        status: "failed",
        error:
          "检测到直播流（无 ENDLIST），不支持全量合并，请使用 ffmpeg 命令录制。",
      });
      return;
    }

    if (this.options.playlist.segments.length === 0) {
      this.updateSnapshot({
        status: "failed",
        error: "M3U8 中未找到任何视频分片。",
      });
      return;
    }

    const unsupportedKey = this.options.playlist.segments.find(
      (s) => s.key && s.key.method !== "NONE" && s.key.method !== "AES-128",
    );
    if (unsupportedKey?.key) {
      this.updateSnapshot({
        status: "failed",
        error: `暂不支持 ${unsupportedKey.key.method} 加密方式（可能为 DRM 保护内容）。`,
      });
      return;
    }

    const allIndices = this.options.playlist.segments.map((s) => s.index);
    await this.runIndices(allIndices);
  }

  pause(): void {
    if (this.snapshot.status !== "downloading") return;
    this.paused = true;
    this.updateSnapshot({ status: "paused", speedBytesPerSec: 0 }, true);
  }

  resume(): void {
    if (!this.paused || this.cancelled) return;
    this.paused = false;
    this.updateSnapshot({ status: "downloading" }, true);
    const waiters = this.pauseWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  cancel(): void {
    this.cancelled = true;
    this.paused = false;
    this.abortController.abort();
    const waiters = this.pauseWaiters.splice(0);
    for (const resolve of waiters) resolve();
    this.updateSnapshot({ status: "cancelled", speedBytesPerSec: 0 }, true);
  }

  async retryFailed(): Promise<void> {
    if (this.cancelled || this.failedIndices.size === 0) return;
    const indices = [...this.failedIndices].sort((a, b) => a - b);
    this.failedIndices.clear();
    this.abortController = new AbortController();
    await this.runIndices(indices);
  }

  async skipFailedAndMerge(): Promise<void> {
    if (this.cancelled) return;
    const skippedCount = this.failedIndices.size;
    await this.finalizeAndSave(
      skippedCount > 0 ? `已跳过 ${skippedCount} 个失败分片并合并` : undefined,
    );
  }

  private async waitIfPaused(): Promise<void> {
    while (this.paused && !this.cancelled) {
      await new Promise<void>((resolve) => {
        this.pauseWaiters.push(resolve);
      });
    }
    if (this.cancelled) {
      throw new DOMException("Cancelled", "AbortError");
    }
  }

  private async runIndices(indices: number[]): Promise<void> {
    this.updateSnapshot(
      {
        status: "downloading",
        error: undefined,
        failedSegmentIndices: [],
      },
      true,
    );

    let cursor = 0;
    const workerCount = Math.max(
      1,
      Math.min(this.options.concurrency, indices.length),
    );

    const worker = async () => {
      while (cursor < indices.length) {
        if (this.cancelled) return;
        await this.waitIfPaused();
        const segIdx = indices[cursor];
        cursor += 1;
        if (segIdx === undefined) return;
        const segment = this.options.playlist.segments[segIdx];
        if (!segment) continue;

        try {
          const data = await this.downloadSegmentWithRetry(segment);
          if (this.cancelled) return;
          this.segmentBuffers[segIdx] = data;
          this.failedIndices.delete(segIdx);
          this.recordBytes(data.byteLength);
          this.updateSnapshot({
            completedSegments: this.countCompleted(),
            downloadedBytes: this.snapshot.downloadedBytes + data.byteLength,
            speedBytesPerSec: this.computeSpeed(),
          });
        } catch (err) {
          if (this.cancelled) return;
          this.failedIndices.add(segIdx);
          this.updateSnapshot(
            {
              failedSegmentIndices: [...this.failedIndices].sort(
                (a, b) => a - b,
              ),
              error: err instanceof Error ? err.message : "部分分片下载失败",
            },
            true,
          );
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } catch {
      if (this.cancelled) return;
    }

    if (this.cancelled) return;

    if (this.failedIndices.size > 0) {
      this.updateSnapshot(
        {
          status: "needs_attention",
          speedBytesPerSec: 0,
          failedSegmentIndices: [...this.failedIndices].sort((a, b) => a - b),
          error: `${this.failedIndices.size} 个分片重试 ${MAX_RETRIES} 次后仍失败`,
        },
        true,
      );
      return;
    }

    await this.finalizeAndSave();
  }

  private async downloadSegmentWithRetry(
    segment: HlsSegment,
  ): Promise<Uint8Array> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      await this.waitIfPaused();
      try {
        if (segment.mapUrl && !this.mapCache.has(segment.mapUrl)) {
          const mapData = await this.fetchBinary(
            segment.mapUrl,
            segment.mapByteRange,
          );
          this.mapCache.set(segment.mapUrl, mapData);
        }

        const raw = await this.fetchBinary(segment.url, segment.byteRange);
        if (
          segment.key &&
          segment.key.method === "AES-128" &&
          segment.key.uri
        ) {
          return await this.decryptAes128(
            raw,
            segment.key.uri,
            segment.key.iv ?? buildDefaultAesIv(segment.mediaSequence),
          );
        }
        return raw;
      } catch (err) {
        if (this.cancelled) throw err;
        lastError = err;
        if (attempt < MAX_RETRIES) {
          const delay = RETRY_DELAYS_MS[attempt] ?? 2000;
          await sleep(delay, this.abortController.signal);
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`分片 #${segment.index + 1} 下载失败`);
  }

  private async fetchBinary(
    url: string,
    byteRange?: HlsByteRange,
  ): Promise<Uint8Array> {
    const headers: Record<string, string> = {};
    if (byteRange) {
      const end = byteRange.offset + byteRange.length - 1;
      headers.Range = `bytes=${byteRange.offset}-${end}`;
    }

    const response = await this.fetchFn(url, {
      credentials: "include",
      cache: "no-store",
      headers,
      signal: this.abortController.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} (${url.slice(0, 60)})`);
    }

    const buf = await response.arrayBuffer();
    return new Uint8Array(buf);
  }

  private async decryptAes128(
    ciphertext: Uint8Array,
    keyUri: string,
    iv: Uint8Array,
  ): Promise<Uint8Array> {
    let cryptoKey = this.keyCache.get(keyUri);
    if (!cryptoKey) {
      const keyBytes = await this.fetchBinary(keyUri);
      if (keyBytes.byteLength !== 16) {
        throw new Error(
          `AES-128 密钥长度异常（期望 16 字节，实际 ${keyBytes.byteLength} 字节）`,
        );
      }
      const keyCopy = new Uint8Array(keyBytes);
      cryptoKey = await crypto.subtle.importKey(
        "raw",
        keyCopy,
        { name: "AES-CBC" },
        false,
        ["decrypt"],
      );
      this.keyCache.set(keyUri, cryptoKey);
    }

    const ivCopy = new Uint8Array(iv);
    const dataCopy = new Uint8Array(ciphertext);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-CBC", iv: ivCopy },
      cryptoKey,
      dataCopy,
    );
    return new Uint8Array(decrypted);
  }

  private async finalizeAndSave(extraWarning?: string): Promise<void> {
    const validBuffers = this.segmentBuffers.filter(
      (b): b is Uint8Array => b !== undefined && b.byteLength > 0,
    );

    if (validBuffers.length === 0) {
      this.updateSnapshot(
        {
          status: "failed",
          speedBytesPerSec: 0,
          error: "没有可用的已下载分片，无法合并。",
        },
        true,
      );
      return;
    }

    this.updateSnapshot({ status: "muxing", speedBytesPerSec: 0 }, true);

    let outputBytes: Uint8Array;
    let actualFormat: HlsOutputFormat = this.options.playlist.isFmp4
      ? "mp4"
      : this.options.targetFormat;
    let warning = extraWarning;

    if (this.options.playlist.isFmp4) {
      const parts: Uint8Array[] = [];
      let lastMapUrl: string | undefined;
      for (const seg of this.options.playlist.segments) {
        const buf = this.segmentBuffers[seg.index];
        if (!buf) continue;
        if (seg.mapUrl && seg.mapUrl !== lastMapUrl) {
          const mapBuf = this.mapCache.get(seg.mapUrl);
          if (mapBuf) parts.push(mapBuf);
          lastMapUrl = seg.mapUrl;
        }
        parts.push(buf);
      }
      outputBytes = concatUint8Arrays(parts);
      actualFormat = "mp4";
    } else if (this.options.targetFormat === "mp4") {
      try {
        const tsInputs: Array<{ data: Uint8Array; discontinuity?: boolean }> =
          [];
        let pendingDiscontinuity = false;
        for (const seg of this.options.playlist.segments) {
          if (seg.discontinuity) {
            pendingDiscontinuity = true;
          }
          const buf = this.segmentBuffers[seg.index];
          if (!buf || buf.byteLength === 0) {
            pendingDiscontinuity = true;
            continue;
          }
          tsInputs.push({
            data: buf,
            discontinuity:
              pendingDiscontinuity && tsInputs.length > 0 ? true : undefined,
          });
          pendingDiscontinuity = false;
        }
        outputBytes = transmuxTsToMp4(tsInputs);
        actualFormat = "mp4";
      } catch (err) {
        outputBytes = concatUint8Arrays(validBuffers);
        actualFormat = "ts";
        const reason = err instanceof Error ? err.message : "流结构不兼容";
        const fallbackMsg = `MP4 转封装失败（${reason}），已自动降级导出 .ts`;
        warning = warning ? `${warning}；${fallbackMsg}` : fallbackMsg;
      }
    } else {
      outputBytes = concatUint8Arrays(validBuffers);
      actualFormat = "ts";
    }

    const finalFilename = replaceFilenameExtension(
      this.options.filename,
      actualFormat,
    );
    const mimeType = actualFormat === "mp4" ? "video/mp4" : "video/mp2t";
    const blobBytes = new Uint8Array(outputBytes);
    const blob = new Blob([blobBytes], { type: mimeType });

    this.updateSnapshot(
      {
        status: "saving",
        format: actualFormat,
        filename: finalFilename,
        warning,
      },
      true,
    );

    try {
      await this.options.onComplete({
        blob,
        filename: finalFilename,
        actualFormat,
        warning,
      });
      this.updateSnapshot(
        {
          status: "completed",
          format: actualFormat,
          filename: finalFilename,
          warning,
          error: undefined,
        },
        true,
      );
    } catch (err) {
      this.updateSnapshot(
        {
          status: "failed",
          error: err instanceof Error ? err.message : "保存文件失败",
        },
        true,
      );
    }
  }

  private countCompleted(): number {
    let count = 0;
    for (const buf of this.segmentBuffers) {
      if (buf !== undefined) count += 1;
    }
    return count;
  }

  private recordBytes(bytes: number): void {
    const now = Date.now();
    this.speedSamples.push({ time: now, bytes });
    const cutoff = now - 3000;
    while (
      this.speedSamples.length > 0 &&
      (this.speedSamples[0]?.time ?? 0) < cutoff
    ) {
      this.speedSamples.shift();
    }
  }

  private computeSpeed(): number {
    if (this.speedSamples.length === 0) return 0;
    const now = Date.now();
    const earliest = this.speedSamples[0]?.time ?? now;
    const elapsedSec = Math.max(0.5, (now - earliest) / 1000);
    const total = this.speedSamples.reduce((sum, s) => sum + s.bytes, 0);
    return total / elapsedSec;
  }

  private updateSnapshot(
    patch: Partial<DownloadTaskSnapshot>,
    force = false,
  ): void {
    this.snapshot = { ...this.snapshot, ...patch };
    const now = Date.now();
    if (force || now - this.lastEmitTime >= 120) {
      this.lastEmitTime = now;
      this.options.onUpdate(this.getSnapshot());
    }
  }
}
