import type {
  HlsByteRange,
  HlsKeyInfo,
  HlsSegment,
  HlsVariant,
  ParsedM3u8,
  ParsedMasterPlaylist,
  ParsedMediaPlaylist,
} from "./types";

export function parseAttributeList(input: string): Record<string, string> {
  const result: Record<string, string> = {};
  let i = 0;
  const len = input.length;

  while (i < len) {
    while (i < len && (input[i] === "," || input[i] === " ")) i += 1;
    if (i >= len) break;

    const eqIdx = input.indexOf("=", i);
    if (eqIdx === -1) break;

    const key = input.slice(i, eqIdx).trim().toUpperCase();
    i = eqIdx + 1;

    let value = "";
    if (input[i] === '"') {
      i += 1;
      const start = i;
      while (i < len && input[i] !== '"') {
        i += 1;
      }
      value = input.slice(start, i);
      if (input[i] === '"') i += 1;
    } else {
      const start = i;
      while (i < len && input[i] !== ",") {
        i += 1;
      }
      value = input.slice(start, i).trim();
    }

    if (key) {
      result[key] = value;
    }
  }

  return result;
}

export function resolveUrl(uri: string, baseUrl: string): string {
  try {
    return new URL(uri, baseUrl).href;
  } catch {
    return uri;
  }
}

export function parseHexIv(hexString: string): Uint8Array<ArrayBuffer> {
  const cleaned = hexString.replace(/^0x/i, "").trim();
  const padded = cleaned.padStart(32, "0").slice(-32);
  const bytes = new Uint8Array(new ArrayBuffer(16));
  for (let i = 0; i < 16; i++) {
    const byteStr = padded.slice(i * 2, i * 2 + 2);
    bytes[i] = Number.parseInt(byteStr, 16) || 0;
  }
  return bytes;
}

export function buildDefaultAesIv(
  mediaSequence: number,
): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(new ArrayBuffer(16));
  let seq = BigInt(Math.max(0, Math.floor(mediaSequence)));
  for (let i = 15; i >= 0 && seq > 0n; i--) {
    iv[i] = Number(seq & 0xffn);
    seq >>= 8n;
  }
  return iv;
}

function parseByteRange(
  raw: string,
  previousEndOffset: number,
): HlsByteRange | undefined {
  const trimmed = raw.replace(/^"|"$/g, "").trim();
  const [lenPart, offsetPart] = trimmed.split("@");
  const length = Number(lenPart);
  if (!Number.isFinite(length) || length <= 0) return undefined;
  const offset =
    offsetPart !== undefined && offsetPart.length > 0
      ? Number(offsetPart)
      : previousEndOffset;
  if (!Number.isFinite(offset) || offset < 0) return undefined;
  return { length, offset };
}

function formatVariantLabel(variant: {
  resolution?: { width: number; height: number };
  bandwidth?: number;
  name?: string;
}): string {
  if (variant.resolution) {
    const h = variant.resolution.height;
    if (h >= 2160) return `4K (${h}p)`;
    return `${h}p`;
  }
  if (variant.name) {
    return variant.name;
  }
  if (variant.bandwidth) {
    const mbps = variant.bandwidth / 1_000_000;
    if (mbps >= 1) return `${mbps.toFixed(1)} Mbps`;
    return `${Math.round(variant.bandwidth / 1000)} kbps`;
  }
  return "默认清晰度";
}

function parseMasterPlaylist(
  lines: string[],
  baseUrl: string,
): ParsedMasterPlaylist {
  const variants: HlsVariant[] = [];
  let hasExternalAudio = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (line.startsWith("#EXT-X-MEDIA:")) {
      const attrs = parseAttributeList(line.slice("#EXT-X-MEDIA:".length));
      if (attrs.TYPE === "AUDIO" && attrs.URI) {
        hasExternalAudio = true;
      }
      continue;
    }

    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const attrs = parseAttributeList(line.slice("#EXT-X-STREAM-INF:".length));
      let nextUriLine: string | undefined;
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j] ?? "";
        if (!candidate || candidate.startsWith("#")) continue;
        nextUriLine = candidate;
        i = j;
        break;
      }
      if (!nextUriLine) continue;

      let resolution: { width: number; height: number } | undefined;
      if (attrs.RESOLUTION) {
        const resMatch = /^(\d+)x(\d+)$/i.exec(attrs.RESOLUTION);
        if (resMatch?.[1] && resMatch[2]) {
          resolution = {
            width: Number(resMatch[1]),
            height: Number(resMatch[2]),
          };
        }
      }

      const bandwidth = attrs.BANDWIDTH ? Number(attrs.BANDWIDTH) : undefined;
      const frameRate = attrs["FRAME-RATE"]
        ? Number(attrs["FRAME-RATE"])
        : undefined;

      variants.push({
        url: resolveUrl(nextUriLine, baseUrl),
        bandwidth: Number.isFinite(bandwidth) ? bandwidth : undefined,
        resolution,
        codecs: attrs.CODECS,
        frameRate: Number.isFinite(frameRate) ? frameRate : undefined,
        label: formatVariantLabel({
          resolution,
          bandwidth: Number.isFinite(bandwidth) ? bandwidth : undefined,
          name: attrs.NAME,
        }),
      });
    }
  }

  variants.sort((a, b) => {
    const heightDiff =
      (b.resolution?.height ?? 0) - (a.resolution?.height ?? 0);
    if (heightDiff !== 0) return heightDiff;
    return (b.bandwidth ?? 0) - (a.bandwidth ?? 0);
  });

  return {
    type: "master",
    url: baseUrl,
    variants,
    hasExternalAudio,
  };
}

function parseMediaPlaylist(
  lines: string[],
  baseUrl: string,
): ParsedMediaPlaylist {
  let targetDuration = 0;
  let mediaSequence = 0;
  let hasEndlist = false;
  let currentKey: HlsKeyInfo | undefined;
  let currentMapUrl: string | undefined;
  let currentMapByteRange: HlsByteRange | undefined;
  let pendingDuration: number | undefined;
  let pendingByteRange: HlsByteRange | undefined;
  let pendingDiscontinuity = false;
  let lastByteRangeEnd = 0;
  let encrypted = false;
  let encryptionMethod: string | undefined;
  let isFmp4 = false;

  const segments: HlsSegment[] = [];

  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      const val = Number(line.slice("#EXT-X-TARGETDURATION:".length).trim());
      if (Number.isFinite(val)) targetDuration = val;
      continue;
    }

    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      const val = Number(line.slice("#EXT-X-MEDIA-SEQUENCE:".length).trim());
      if (Number.isFinite(val)) mediaSequence = val;
      continue;
    }

    if (line === "#EXT-X-ENDLIST") {
      hasEndlist = true;
      continue;
    }

    if (line === "#EXT-X-DISCONTINUITY") {
      pendingDiscontinuity = true;
      continue;
    }

    if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseAttributeList(line.slice("#EXT-X-KEY:".length));
      const method = (attrs.METHOD ?? "NONE").toUpperCase();
      if (method === "NONE") {
        currentKey = undefined;
      } else {
        encrypted = true;
        encryptionMethod = method;
        currentKey = {
          method,
          uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : undefined,
          iv: attrs.IV ? parseHexIv(attrs.IV) : undefined,
        };
      }
      continue;
    }

    if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseAttributeList(line.slice("#EXT-X-MAP:".length));
      if (attrs.URI) {
        isFmp4 = true;
        currentMapUrl = resolveUrl(attrs.URI, baseUrl);
        currentMapByteRange = attrs.BYTERANGE
          ? parseByteRange(attrs.BYTERANGE, 0)
          : undefined;
      }
      continue;
    }

    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      const range = parseByteRange(
        line.slice("#EXT-X-BYTERANGE:".length),
        lastByteRangeEnd,
      );
      if (range) {
        pendingByteRange = range;
        lastByteRangeEnd = range.offset + range.length;
      }
      continue;
    }

    if (line.startsWith("#EXTINF:")) {
      const raw = line.slice("#EXTINF:".length).split(",")[0]?.trim() ?? "0";
      const val = Number(raw);
      pendingDuration = Number.isFinite(val) ? val : 0;
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    const segIndex = segments.length;
    segments.push({
      index: segIndex,
      mediaSequence: mediaSequence + segIndex,
      url: resolveUrl(line, baseUrl),
      duration: pendingDuration ?? 0,
      discontinuity: pendingDiscontinuity || undefined,
      byteRange: pendingByteRange,
      key: currentKey,
      mapUrl: currentMapUrl,
      mapByteRange: currentMapByteRange,
    });

    pendingDuration = undefined;
    pendingByteRange = undefined;
    pendingDiscontinuity = false;
  }

  const totalDuration = segments.reduce((sum, s) => sum + s.duration, 0);

  return {
    type: "media",
    url: baseUrl,
    targetDuration,
    mediaSequence,
    isLive: !hasEndlist,
    totalDuration,
    encrypted,
    encryptionMethod,
    isFmp4,
    segments,
  };
}

export function parseM3u8(content: string, baseUrl: string): ParsedM3u8 {
  const cleaned = content.replace(/^\uFEFF/, "");
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (!lines.some((line) => line.startsWith("#EXTM3U"))) {
    throw new Error("无效的 M3U8 文件（缺少 #EXTM3U 文件头）");
  }

  const isMaster = lines.some((line) => line.startsWith("#EXT-X-STREAM-INF:"));
  if (isMaster) {
    return parseMasterPlaylist(lines, baseUrl);
  }

  return parseMediaPlaylist(lines, baseUrl);
}
