import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HlsDownloadController } from "../src/lib/hls-downloader";
import { transmuxTsToMp4 } from "../src/lib/hls-transmuxer";
import { buildDefaultAesIv, parseM3u8 } from "../src/lib/m3u8-parser";
import type { DownloadTaskSnapshot } from "../src/lib/types";

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("HLS transmuxer and downloader end-to-end", () => {
  it.skipIf(!hasFfmpeg())(
    "transmuxes real multi-segment H.264+AAC MPEG-TS to valid MP4 verified by ffprobe",
    async () => {
      const workDir = mkdtempSync(join(tmpdir(), "video-sniffer-test-"));
      try {
        const playlistPath = join(workDir, "index.m3u8");
        execFileSync(
          "ffmpeg",
          [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=3:size=320x180:rate=25",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "25",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-f",
            "hls",
            "-hls_time",
            "1",
            "-hls_list_size",
            "0",
            "-hls_segment_filename",
            join(workDir, "seg_%03d.ts"),
            playlistPath,
          ],
          { stdio: "ignore" },
        );

        const m3u8Text = readFileSync(playlistPath, "utf8");
        const parsed = parseM3u8(m3u8Text, "http://fixture.local/index.m3u8");
        expect(parsed.type).toBe("media");
        if (parsed.type !== "media") return;
        expect(parsed.segments.length).toBeGreaterThanOrEqual(2);

        const segBuffers = parsed.segments.map((seg) => {
          const name = seg.url.split("/").pop() ?? "";
          return new Uint8Array(readFileSync(join(workDir, name)));
        });

        const mp4Bytes = transmuxTsToMp4(segBuffers);
        expect(mp4Bytes.byteLength).toBeGreaterThan(1000);

        const outMp4 = join(workDir, "transmuxed.mp4");
        writeFileSync(outMp4, mp4Bytes);

        // Independent verification via ffprobe
        const probeJson = execFileSync(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            outMp4,
          ],
          { encoding: "utf8" },
        );
        const probe = JSON.parse(probeJson) as {
          streams: Array<{ codec_type: string; codec_name: string }>;
          format: { duration: string };
        };

        const codecTypes = probe.streams.map((s) => s.codec_type).sort();
        expect(codecTypes).toEqual(["audio", "video"]);
        expect(Number(probe.format.duration)).toBeGreaterThan(2.0);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  );

  it("decrypts AES-128 segments, handles failed segment recovery, and falls back to .ts on non-TS data", async () => {
    const rawKey = new Uint8Array([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      rawKey,
      { name: "AES-CBC" },
      false,
      ["encrypt"],
    );

    const plain0 = new TextEncoder().encode("SEGMENT-ZERO-PAYLOAD-123456");
    const plain1 = new TextEncoder().encode("SEGMENT-ONE-PAYLOAD-ABCDEF");
    const enc0 = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-CBC", iv: buildDefaultAesIv(5) },
        cryptoKey,
        plain0,
      ),
    );
    const enc1 = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-CBC", iv: buildDefaultAesIv(6) },
        cryptoKey,
        plain1,
      ),
    );

    const m3u8 = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:4",
      "#EXT-X-MEDIA-SEQUENCE:5",
      '#EXT-X-KEY:METHOD=AES-128,URI="enc.key"',
      "#EXTINF:4.0,",
      "seg0.ts",
      "#EXTINF:4.0,",
      "seg1.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const parsed = parseM3u8(m3u8, "https://aes.example.com/list.m3u8");
    expect(parsed.type).toBe("media");
    if (parsed.type !== "media") return;

    let failSeg1 = true;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/enc.key")) {
        return new Response(rawKey, { status: 200 });
      }
      if (url.endsWith("/seg0.ts")) {
        return new Response(enc0, { status: 200 });
      }
      if (url.endsWith("/seg1.ts")) {
        if (failSeg1) {
          return new Response("Temporary error", { status: 503 });
        }
        return new Response(enc1, { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const states: DownloadTaskSnapshot[] = [];
    let outputBytes: Uint8Array | null = null;
    let outputFilename = "";
    let outputWarning: string | undefined;

    const controller = new HlsDownloadController({
      taskId: "t1",
      title: "AES Demo",
      filename: "AES Demo.mp4",
      playlist: parsed,
      targetFormat: "mp4",
      concurrency: 2,
      fetchImpl: mockFetch,
      onUpdate: (snap) => states.push(snap),
      onComplete: async (result) => {
        outputBytes = new Uint8Array(await result.blob.arrayBuffer());
        outputFilename = result.filename;
        outputWarning = result.warning;
      },
    });

    // First run: seg1 fails all retries -> enters needs_attention
    await controller.start();
    expect(controller.getSnapshot().status).toBe("needs_attention");
    expect(controller.getSnapshot().failedSegmentIndices).toEqual([1]);

    // Now heal seg1 and trigger retryFailed()
    failSeg1 = false;
    await controller.retryFailed();

    expect(controller.getSnapshot().status).toBe("completed");
    // Because plain payloads aren't valid MPEG-TS packets, transmux automatically falls back to .ts!
    expect(outputFilename).toBe("AES Demo.ts");
    expect(outputWarning).toContain("已自动降级导出 .ts");
    expect(outputBytes).not.toBeNull();
    if (!outputBytes) return;
    expect(new TextDecoder().decode(outputBytes)).toBe(
      "SEGMENT-ZERO-PAYLOAD-123456SEGMENT-ONE-PAYLOAD-ABCDEF",
    );
  });
});
