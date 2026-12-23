import { parseM3u8 } from "../../lib/m3u8-parser";
import type { ParsedM3u8, ParsedMediaPlaylist } from "../../lib/types";

function extractHostname(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export function collectPlaylistDomains(
  playlist: ParsedMediaPlaylist,
): string[] {
  const domains = new Set<string>();
  const add = (url?: string) => {
    if (!url) return;
    const host = extractHostname(url);
    if (host) domains.add(host);
  };

  add(playlist.url);
  for (const seg of playlist.segments) {
    add(seg.url);
    add(seg.key?.uri);
    add(seg.mapUrl);
  }
  return [...domains];
}

export async function registerHeaderRuleViaBackground(
  domains: string[],
  referer?: string,
): Promise<number | null> {
  if (!referer || domains.length === 0) return null;
  try {
    const res = (await chrome.runtime.sendMessage({
      type: "REGISTER_HEADER_RULE",
      domains,
      referer,
    })) as { ok?: boolean; ruleId?: number | null } | undefined;
    return res?.ok ? (res.ruleId ?? null) : null;
  } catch {
    return null;
  }
}

export async function removeHeaderRuleViaBackground(
  ruleId: number | null,
): Promise<void> {
  if (ruleId === null) return;
  try {
    await chrome.runtime.sendMessage({
      type: "REMOVE_HEADER_RULE",
      ruleId,
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function fetchAndParseM3u8(
  url: string,
  referer?: string,
): Promise<ParsedM3u8> {
  const host = extractHostname(url);
  const ruleId = host
    ? await registerHeaderRuleViaBackground([host], referer)
    : null;

  try {
    const response = await fetch(url, {
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`拉取 M3U8 失败（HTTP ${response.status}）`);
    }
    const text = await response.text();
    return parseM3u8(text, response.url || url);
  } finally {
    await removeHeaderRuleViaBackground(ruleId);
  }
}

export async function saveBlobAsDownload(
  blob: Blob,
  filename: string,
): Promise<number> {
  const blobUrl = URL.createObjectURL(blob);
  try {
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename,
      saveAs: false,
    });

    const cleanup = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id !== downloadId) return;
      const state = delta.state?.current;
      if (state === "complete" || state === "interrupted") {
        chrome.downloads.onChanged.removeListener(cleanup);
        URL.revokeObjectURL(blobUrl);
      }
    };
    chrome.downloads.onChanged.addListener(cleanup);
    setTimeout(() => {
      chrome.downloads.onChanged.removeListener(cleanup);
      URL.revokeObjectURL(blobUrl);
    }, 300_000);

    return downloadId;
  } catch (err) {
    URL.revokeObjectURL(blobUrl);
    throw err;
  }
}
