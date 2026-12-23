const ILLEGAL_FILENAME_RE = /[\\/:*?"<>|]+/g;
const WHITESPACE_RE = /\s+/g;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

export function sanitizeFilename(
  rawTitle: string,
  extension: string,
  suffix?: string,
): string {
  const cleanExt = extension.replace(/^\.+/, "").toLowerCase() || "mp4";
  const base = stripControlChars(rawTitle)
    .replace(ILLEGAL_FILENAME_RE, " ")
    .replace(WHITESPACE_RE, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 80)
    .trim();

  const safeBase = base || "video";
  const safeSuffix = suffix
    ? `_${stripControlChars(suffix)
        .replace(ILLEGAL_FILENAME_RE, "")
        .replace(WHITESPACE_RE, "_")
        .trim()}`
    : "";

  return `${safeBase}${safeSuffix}.${cleanExt}`;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "未知大小";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return "0 KB/s";
  }
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return "--:--";
  }
  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildFfmpegCommand(
  url: string,
  outputFilename: string,
  options?: {
    referer?: string;
    isHls?: boolean;
  },
): string {
  const parts: string[] = ["ffmpeg"];
  const referer = options?.referer?.trim();
  if (referer && /^https?:\/\//i.test(referer)) {
    let originHeader = "";
    try {
      originHeader = `Origin: ${new URL(referer).origin}\\r\\n`;
    } catch {
      originHeader = "";
    }
    const headerVal = `Referer: ${referer}\\r\\n${originHeader}`;
    parts.push("-headers", shellQuote(headerVal));
  }
  parts.push("-i", shellQuote(url), "-c", "copy");
  if (options?.isHls && outputFilename.toLowerCase().endsWith(".mp4")) {
    parts.push("-bsf:a", "aac_adtstoasc");
  }
  parts.push(shellQuote(outputFilename));
  return parts.join(" ");
}

export function extractUrlDisplayName(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments.at(-1);
    if (last) {
      return decodeURIComponent(last);
    }
    return parsed.hostname;
  } catch {
    return url.slice(0, 64);
  }
}
