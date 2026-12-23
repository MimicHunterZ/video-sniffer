import { useEffect, useState } from "react";
import {
  buildFfmpegCommand,
  extractUrlDisplayName,
  formatBytes,
  formatDuration,
  sanitizeFilename,
} from "../../../lib/format";
import type {
  HlsOutputFormat,
  MediaResource,
  ParsedM3u8,
  ParsedMediaPlaylist,
} from "../../../lib/types";
import styles from "../App.module.css";
import { fetchAndParseM3u8 } from "../hls-client";

interface ResourceCardProps {
  resource: MediaResource;
  pageTitle: string;
  defaultHlsFormat: HlsOutputFormat;
  onDownloadDirect: (resource: MediaResource, filename: string) => void;
  onDownloadHls: (options: {
    resource: MediaResource;
    playlist: ParsedMediaPlaylist;
    filename: string;
    format: HlsOutputFormat;
    qualityLabel?: string;
  }) => void;
}

export function ResourceCard({
  resource,
  pageTitle,
  defaultHlsFormat,
  onDownloadDirect,
  onDownloadHls,
}: ResourceCardProps) {
  const [hlsStatus, setHlsStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >(resource.kind === "hls" ? "loading" : "idle");
  const [parsed, setParsed] = useState<ParsedM3u8 | null>(null);
  const [selectedVariantUrl, setSelectedVariantUrl] = useState<string>("");
  const [activeMedia, setActiveMedia] = useState<ParsedMediaPlaylist | null>(
    null,
  );
  const [variantLoading, setVariantLoading] = useState(false);
  const [hlsError, setHlsError] = useState<string | null>(null);
  const [outputFormat, setOutputFormat] =
    useState<HlsOutputFormat>(defaultHlsFormat);
  const [copiedKey, setCopiedKey] = useState<"url" | "ffmpeg" | null>(null);

  useEffect(() => {
    setOutputFormat(defaultHlsFormat);
  }, [defaultHlsFormat]);

  // Auto-inspect M3U8 manifest
  useEffect(() => {
    if (resource.kind !== "hls") return;
    let cancelled = false;
    setHlsStatus("loading");
    setHlsError(null);

    void (async () => {
      try {
        const result = await fetchAndParseM3u8(resource.url, resource.referer);
        if (cancelled) return;
        setParsed(result);
        if (result.type === "media") {
          setActiveMedia(result);
          setHlsStatus("ready");
        } else {
          const firstVariant = result.variants[0];
          if (firstVariant) {
            setSelectedVariantUrl(firstVariant.url);
          }
          setHlsStatus("ready");
        }
      } catch (err) {
        if (cancelled) return;
        setHlsError(err instanceof Error ? err.message : "解析 M3U8 失败");
        setHlsStatus("error");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [resource.kind, resource.url, resource.referer]);

  // Load selected variant media playlist when master playlist is active
  useEffect(() => {
    if (parsed?.type !== "master" || !selectedVariantUrl) return;
    let cancelled = false;
    setVariantLoading(true);
    setHlsError(null);

    void (async () => {
      try {
        const result = await fetchAndParseM3u8(
          selectedVariantUrl,
          resource.referer,
        );
        if (cancelled) return;
        if (result.type === "media") {
          setActiveMedia(result);
        } else {
          setActiveMedia(null);
          setHlsError("该清晰度返回了嵌套主列表，请复制链接使用 ffmpeg");
        }
      } catch (err) {
        if (cancelled) return;
        setActiveMedia(null);
        setHlsError(err instanceof Error ? err.message : "拉取清晰度列表失败");
      } finally {
        if (!cancelled) setVariantLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [parsed, selectedVariantUrl, resource.referer]);

  const effectiveTitle = pageTitle || resource.pageTitle || "video";
  const selectedVariant =
    parsed?.type === "master"
      ? parsed.variants.find((v) => v.url === selectedVariantUrl)
      : undefined;

  const activeUrl =
    resource.kind === "hls" && selectedVariantUrl
      ? selectedVariantUrl
      : resource.url;

  const effectiveFormat: HlsOutputFormat = activeMedia?.isFmp4
    ? "mp4"
    : outputFormat;

  const targetFilename =
    resource.kind === "hls"
      ? sanitizeFilename(
          effectiveTitle,
          effectiveFormat,
          selectedVariant?.label,
        )
      : sanitizeFilename(effectiveTitle, resource.extension ?? "mp4");

  const copyText = async (text: string, key: "url" | "ffmpeg") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1400);
    } catch {
      // Clipboard blocked
    }
  };

  const badgeClass =
    resource.kind === "hls"
      ? styles.badgeHls
      : resource.kind === "segment"
        ? styles.badgeMuted
        : styles.badgeDirect;

  const kindLabel =
    resource.kind === "hls"
      ? "HLS"
      : resource.kind === "segment"
        ? `分片 ${(resource.extension ?? "ts").toUpperCase()}`
        : (resource.extension ?? "MP4").toUpperCase();

  const isLive = activeMedia?.isLive ?? false;

  return (
    <article className={styles.card}>
      <div className={styles.cardTop}>
        <div className={styles.badges}>
          <span className={`${styles.badge} ${badgeClass}`}>{kindLabel}</span>
          <span className={styles.badgeSubtle}>
            {resource.source === "network" ? "网络" : "DOM"}
          </span>
          {resource.kind !== "hls" && resource.size !== undefined && (
            <span className={styles.metaText}>
              {formatBytes(resource.size)}
            </span>
          )}
          {activeMedia && (
            <>
              {isLive ? (
                <span className={`${styles.badge} ${styles.badgeDanger}`}>
                  直播
                </span>
              ) : (
                <span className={styles.metaText}>
                  {formatDuration(activeMedia.totalDuration)} ·{" "}
                  {activeMedia.segments.length} 分片
                </span>
              )}
              {activeMedia.encrypted && (
                <span className={`${styles.badge} ${styles.badgeWarn}`}>
                  {activeMedia.encryptionMethod ?? "AES-128"}
                </span>
              )}
              {activeMedia.isFmp4 && (
                <span className={styles.badgeSubtle}>fMP4</span>
              )}
            </>
          )}
        </div>
      </div>

      <div className={styles.urlLine} title={activeUrl}>
        {extractUrlDisplayName(activeUrl)}
      </div>

      {resource.kind === "hls" && (
        <div className={styles.hlsControls}>
          {hlsStatus === "loading" && (
            <span className={styles.hintText}>正在解析 M3U8 列表...</span>
          )}

          {parsed?.type === "master" && parsed.variants.length > 0 && (
            <div className={styles.controlRow}>
              <select
                className={styles.selectCompact}
                value={selectedVariantUrl}
                onChange={(e) => setSelectedVariantUrl(e.target.value)}
                aria-label="选择清晰度"
              >
                {parsed.variants.map((v) => {
                  const bw = v.bandwidth
                    ? ` · ${(v.bandwidth / 1_000_000).toFixed(1)} Mbps`
                    : "";
                  return (
                    <option key={v.url} value={v.url}>
                      {v.label}
                      {bw}
                    </option>
                  );
                })}
              </select>

              {!isLive && (
                <select
                  className={styles.selectFormat}
                  value={effectiveFormat}
                  disabled={activeMedia?.isFmp4}
                  onChange={(e) =>
                    setOutputFormat(e.target.value as HlsOutputFormat)
                  }
                  aria-label="输出格式"
                >
                  <option value="mp4">MP4</option>
                  <option value="ts">TS</option>
                </select>
              )}
            </div>
          )}

          {parsed?.type === "media" && !isLive && (
            <div className={styles.controlRow}>
              <span className={styles.hintText}>输出格式：</span>
              <select
                className={styles.selectFormat}
                value={effectiveFormat}
                disabled={activeMedia?.isFmp4}
                onChange={(e) =>
                  setOutputFormat(e.target.value as HlsOutputFormat)
                }
                aria-label="输出格式"
              >
                <option value="mp4">MP4</option>
                <option value="ts">TS</option>
              </select>
            </div>
          )}

          {parsed?.type === "master" && parsed.hasExternalAudio && (
            <div className={styles.warnNotice}>
              检测到独立音轨声明，如合并后无声音请使用 ffmpeg 命令下载。
            </div>
          )}

          {isLive && (
            <div className={styles.warnNotice}>
              直播流不支持全量合并，请点击右侧 ffmpeg 复制录制命令。
            </div>
          )}

          {variantLoading && (
            <span className={styles.hintText}>正在读取清晰度分片信息...</span>
          )}

          {hlsError && <div className={styles.errorText}>{hlsError}</div>}
        </div>
      )}

      <div className={styles.cardActions}>
        {resource.kind === "hls" ? (
          <button
            type="button"
            className={styles.primaryButton}
            disabled={
              hlsStatus !== "ready" || variantLoading || !activeMedia || isLive
            }
            onClick={() => {
              if (!activeMedia) return;
              onDownloadHls({
                resource,
                playlist: activeMedia,
                filename: targetFilename,
                format: effectiveFormat,
                qualityLabel: selectedVariant?.label,
              });
            }}
          >
            {isLive ? "仅支持 ffmpeg" : `下载 ${effectiveFormat.toUpperCase()}`}
          </button>
        ) : (
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => onDownloadDirect(resource, targetFilename)}
          >
            下载
          </button>
        )}

        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => void copyText(activeUrl, "url")}
        >
          {copiedKey === "url" ? "已复制链接" : "复制链接"}
        </button>

        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => {
            const cmd = buildFfmpegCommand(activeUrl, targetFilename, {
              referer: resource.referer,
              isHls: resource.kind === "hls",
            });
            void copyText(cmd, "ffmpeg");
          }}
        >
          {copiedKey === "ffmpeg" ? "已复制命令" : "ffmpeg"}
        </button>
      </div>
    </article>
  );
}
