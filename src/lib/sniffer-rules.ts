import type { MediaKind, MediaResource } from "./types";

const HLS_MIME_SET = new Set([
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl",
  "application/mpegurl",
]);

const DIRECT_VIDEO_MIME_MAP: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
  "video/ogg": "ogv",
  "video/x-flv": "flv",
  "video/x-matroska": "mkv",
  "video/3gpp": "3gp",
  "video/mpeg": "mpeg",
};

const SEGMENT_MIME_SET = new Set(["video/mp2t", "video/iso.segment"]);

const NON_MEDIA_MIME_PREFIXES = [
  "text/html",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "application/json",
  "text/typescript",
  "application/typescript",
  "image/",
  "font/",
];

const DIRECT_VIDEO_EXTS = new Set([
  "mp4",
  "webm",
  "mov",
  "m4v",
  "ogv",
  "flv",
  "mkv",
]);

const SEGMENT_EXTS = new Set(["ts", "m4s", "m4f", "cmfv", "cmfa"]);

export interface ClassificationResult {
  kind: MediaKind;
  extension: string;
  mimeType?: string;
}

export function normalizeMimeType(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.split(";")[0]?.trim().toLowerCase();
  return cleaned || undefined;
}

export function extractExtensionFromUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const filename = parsed.pathname.split("/").pop() ?? "";
    const dotIdx = filename.lastIndexOf(".");
    if (dotIdx <= 0 || dotIdx === filename.length - 1) return undefined;
    const ext = filename.slice(dotIdx + 1).toLowerCase();
    return /^[a-z0-9]{2,5}$/.test(ext) ? ext : undefined;
  } catch {
    return undefined;
  }
}

export function classifyMediaUrl(
  url: string,
  rawMimeType?: string,
): ClassificationResult | null {
  if (!/^https?:\/\//i.test(url)) {
    return null;
  }

  const mime = normalizeMimeType(rawMimeType);
  const ext = extractExtensionFromUrl(url);

  // Explicit HLS MIME
  if (mime && HLS_MIME_SET.has(mime)) {
    return { kind: "hls", extension: "m3u8", mimeType: mime };
  }

  // .m3u8 URL (some servers serve m3u8 as text/plain or application/octet-stream)
  if (ext === "m3u8") {
    if (mime && (mime.startsWith("text/html") || mime.startsWith("image/"))) {
      return null;
    }
    return { kind: "hls", extension: "m3u8", mimeType: mime };
  }

  // Filter out clearly non-media MIME types (e.g. TypeScript .ts files in dev tools)
  if (
    mime &&
    NON_MEDIA_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))
  ) {
    return null;
  }

  // Explicit segment MIME
  if (mime && SEGMENT_MIME_SET.has(mime)) {
    return {
      kind: "segment",
      extension: ext && SEGMENT_EXTS.has(ext) ? ext : "ts",
      mimeType: mime,
    };
  }

  // Explicit direct video MIME
  if (mime && DIRECT_VIDEO_MIME_MAP[mime]) {
    return {
      kind: "direct",
      extension: DIRECT_VIDEO_MIME_MAP[mime],
      mimeType: mime,
    };
  }

  // Generic video/* MIME
  if (mime?.startsWith("video/")) {
    return {
      kind: "direct",
      extension: ext && DIRECT_VIDEO_EXTS.has(ext) ? ext : "mp4",
      mimeType: mime,
    };
  }

  // Extension fallback when MIME is missing or generic binary (octet-stream)
  const isGenericOrMissingMime =
    !mime ||
    mime === "application/octet-stream" ||
    mime === "binary/octet-stream";

  if (ext && isGenericOrMissingMime) {
    if (DIRECT_VIDEO_EXTS.has(ext)) {
      return { kind: "direct", extension: ext, mimeType: mime };
    }
    if (SEGMENT_EXTS.has(ext)) {
      // Avoid matching TypeScript source files served as text/plain
      if (ext === "ts" && mime?.startsWith("text/")) {
        return null;
      }
      return { kind: "segment", extension: ext, mimeType: mime };
    }
  }

  return null;
}

export function parseContentRangeTotal(
  headerValue?: string,
): number | undefined {
  if (!headerValue) return undefined;
  const match = /bytes\s+\d+-\d+\/(\d+)/i.exec(headerValue);
  if (!match?.[1]) return undefined;
  const total = Number(match[1]);
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

export interface HeaderEntry {
  name: string;
  value?: string;
}

export function extractSizeFromHeaders(
  headers?: HeaderEntry[],
): number | undefined {
  if (!headers || headers.length === 0) return undefined;
  let contentRangeTotal: number | undefined;
  let contentLength: number | undefined;

  for (const h of headers) {
    const name = h.name.toLowerCase();
    if (name === "content-range" && h.value) {
      contentRangeTotal = parseContentRangeTotal(h.value);
    } else if (name === "content-length" && h.value) {
      const parsed = Number(h.value.trim());
      if (Number.isFinite(parsed) && parsed > 0) {
        contentLength = parsed;
      }
    }
  }

  return contentRangeTotal ?? contentLength;
}

export function extractHeaderValue(
  headers: HeaderEntry[] | undefined,
  headerName: string,
): string | undefined {
  if (!headers) return undefined;
  const lower = headerName.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value;
}

export function normalizeResourceUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

export function upsertMediaResource(
  existing: MediaResource[],
  incoming: MediaResource,
): MediaResource[] {
  const normalizedId = normalizeResourceUrl(incoming.url);
  const idx = existing.findIndex((item) => item.id === normalizedId);

  if (idx === -1) {
    return [{ ...incoming, id: normalizedId }, ...existing];
  }

  const prev = existing[idx];
  if (!prev) {
    return [{ ...incoming, id: normalizedId }, ...existing];
  }

  const mergedSize =
    incoming.size !== undefined && prev.size !== undefined
      ? Math.max(incoming.size, prev.size)
      : (incoming.size ?? prev.size);

  const merged: MediaResource = {
    ...prev,
    ...incoming,
    id: normalizedId,
    source: prev.source === "network" ? "network" : incoming.source,
    mimeType: incoming.mimeType ?? prev.mimeType,
    extension: incoming.extension ?? prev.extension,
    referer: incoming.referer ?? prev.referer,
    pageTitle: incoming.pageTitle || prev.pageTitle,
    pageUrl: incoming.pageUrl || prev.pageUrl,
    size: mergedSize,
    detectedAt: prev.detectedAt,
  };

  const next = existing.slice();
  next[idx] = merged;
  return next;
}

export function filterVisibleResources(
  resources: MediaResource[],
  options: { showAll: boolean; minSizeKB: number },
): MediaResource[] {
  if (options.showAll) {
    return resources;
  }
  const minBytes = Math.max(0, options.minSizeKB) * 1024;
  return resources.filter((item) => {
    if (item.kind === "segment") {
      return false;
    }
    // HLS playlists are small text manifests and should never be hidden by size threshold
    if (item.kind === "hls") {
      return true;
    }
    if (item.size !== undefined && item.size < minBytes) {
      return false;
    }
    return true;
  });
}
