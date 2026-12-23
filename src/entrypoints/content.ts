import type { DomDetectedVideo } from "../lib/types";

function toAbsoluteHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("javascript:")
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, window.location.href).href;
    return /^https?:\/\//i.test(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function collectDomVideos(): DomDetectedVideo[] {
  const found = new Map<string, DomDetectedVideo>();

  const register = (rawUrl: string | null | undefined, mimeType?: string) => {
    const url = toAbsoluteHttpUrl(rawUrl);
    if (!url) return;
    const prev = found.get(url);
    if (!prev || (!prev.mimeType && mimeType)) {
      found.set(url, { url, mimeType: mimeType || undefined });
    }
  };

  const videos = document.querySelectorAll("video");
  for (const video of videos) {
    register(video.currentSrc);
    register(video.getAttribute("src"));
    const sources = video.querySelectorAll("source");
    for (const source of sources) {
      register(
        source.getAttribute("src") ?? source.src,
        source.getAttribute("type") ?? undefined,
      );
    }
  }

  return [...found.values()];
}

export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  allFrames: true,
  runAt: "document_idle",
  main() {
    const reported = new Set<string>();
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    const scanAndReport = () => {
      const videos = collectDomVideos();
      const fresh = videos.filter((v) => !reported.has(v.url));
      if (fresh.length === 0) return;

      for (const v of fresh) {
        reported.add(v.url);
      }

      try {
        void chrome.runtime
          .sendMessage({
            type: "DOM_VIDEOS_FOUND",
            pageUrl: window.location.href,
            pageTitle: document.title || window.location.hostname,
            videos: fresh,
          })
          .catch(() => {
            // Extension context may be reloading
          });
      } catch {
        // Ignore invalidated context
      }
    };

    const scheduleScan = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(scanAndReport, 350);
    };

    scanAndReport();

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && m.target instanceof HTMLElement) {
          const tag = m.target.tagName;
          if (tag === "VIDEO" || tag === "SOURCE") {
            scheduleScan();
            return;
          }
        }
        if (m.addedNodes.length > 0) {
          scheduleScan();
          return;
        }
      }
    });

    if (document.documentElement) {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src"],
      });
    }

    document.addEventListener("loadedmetadata", scheduleScan, true);
    document.addEventListener("play", scheduleScan, true);
  },
});
