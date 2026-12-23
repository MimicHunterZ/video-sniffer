import {
  clearAllSessionHeaderRules,
  registerRefererRule,
  removeRefererRule,
} from "../lib/dnr-headers";
import { loadSettings } from "../lib/settings";
import {
  classifyMediaUrl,
  extractHeaderValue,
  extractSizeFromHeaders,
  filterVisibleResources,
  upsertMediaResource,
} from "../lib/sniffer-rules";
import {
  type BackgroundPushEvent,
  DEFAULT_SETTINGS,
  type DomDetectedVideo,
  type MediaResource,
  type RuntimeRequest,
  type TabInfoSnapshot,
  type UserSettings,
} from "../lib/types";

const SESSION_STORE_KEY = "video_sniffer_tab_resources_v1";
const MAX_RESOURCES_PER_TAB = 200;

export default defineBackground(() => {
  const tabResources = new Map<number, MediaResource[]>();
  const tabMeta = new Map<number, { title: string; url: string }>();
  const directDownloadRules = new Map<number, number>();

  let currentSettings: UserSettings = { ...DEFAULT_SETTINGS };
  let hydratePromise: Promise<void> | null = null;

  function ensureHydrated(): Promise<void> {
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      currentSettings = await loadSettings();
      try {
        const stored = await chrome.storage.session.get(SESSION_STORE_KEY);
        const mapObj = stored[SESSION_STORE_KEY] as
          | Record<string, MediaResource[]>
          | undefined;
        if (mapObj) {
          for (const [key, list] of Object.entries(mapObj)) {
            const tabId = Number(key);
            if (Number.isFinite(tabId) && Array.isArray(list)) {
              tabResources.set(tabId, list);
            }
          }
        }
      } catch {
        // Ignore session storage errors
      }
    })();
    return hydratePromise;
  }

  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  function schedulePersist(): void {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const serialized: Record<string, MediaResource[]> = {};
      for (const [tabId, list] of tabResources.entries()) {
        if (list.length > 0) {
          serialized[String(tabId)] = list;
        }
      }
      void chrome.storage.session
        .set({ [SESSION_STORE_KEY]: serialized })
        .catch(() => {});
    }, 150);
  }

  function broadcastEvent(event: BackgroundPushEvent): void {
    void chrome.runtime.sendMessage(event).catch(() => {
      // Side panel might not be open
    });
  }

  async function updateBadge(tabId: number): Promise<void> {
    if (tabId < 0) return;
    const list = tabResources.get(tabId) ?? [];
    const visibleCount = filterVisibleResources(list, {
      showAll: false,
      minSizeKB: currentSettings.minSizeKB,
    }).length;
    const text =
      visibleCount > 0
        ? visibleCount > 99
          ? "99+"
          : String(visibleCount)
        : "";
    try {
      await chrome.action.setBadgeText({ tabId, text });
      if (visibleCount > 0) {
        await chrome.action.setBadgeBackgroundColor({
          tabId,
          color: "#2563eb",
        });
      }
    } catch {
      // Tab may already be closed
    }
  }

  async function getTabSnapshot(tabId: number): Promise<TabInfoSnapshot> {
    const cached = tabMeta.get(tabId);
    try {
      const tab = await chrome.tabs.get(tabId);
      const snapshot: TabInfoSnapshot = {
        tabId,
        title: tab.title ?? cached?.title ?? "",
        url: tab.url ?? cached?.url ?? "",
      };
      tabMeta.set(tabId, { title: snapshot.title, url: snapshot.url });
      return snapshot;
    } catch {
      return {
        tabId,
        title: cached?.title ?? "",
        url: cached?.url ?? "",
      };
    }
  }

  async function recordResource(
    tabId: number,
    resource: MediaResource,
  ): Promise<void> {
    await ensureHydrated();
    const existing = tabResources.get(tabId) ?? [];
    const updated = upsertMediaResource(existing, resource).slice(
      0,
      MAX_RESOURCES_PER_TAB,
    );
    tabResources.set(tabId, updated);
    schedulePersist();
    await updateBadge(tabId);
    broadcastEvent({
      type: "TAB_RESOURCES_UPDATED",
      tabId,
      resources: updated,
    });
  }

  async function clearTabResources(tabId: number): Promise<void> {
    await ensureHydrated();
    tabResources.delete(tabId);
    schedulePersist();
    await updateBadge(tabId);
    broadcastEvent({
      type: "TAB_RESOURCES_UPDATED",
      tabId,
      resources: [],
    });
  }

  async function rescanTabDom(tabId: number): Promise<MediaResource[]> {
    await ensureHydrated();
    const tab = await getTabSnapshot(tabId);
    if (!/^https?:\/\//i.test(tab.url)) {
      return tabResources.get(tabId) ?? [];
    }

    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => {
          const found: Array<{ url: string; mimeType?: string }> = [];
          const seen = new Set<string>();
          const push = (raw: string | null | undefined, mimeType?: string) => {
            if (!raw) return;
            const trimmed = raw.trim();
            if (
              !trimmed ||
              trimmed.startsWith("blob:") ||
              trimmed.startsWith("data:")
            ) {
              return;
            }
            try {
              const abs = new URL(trimmed, window.location.href).href;
              if (/^https?:\/\//i.test(abs) && !seen.has(abs)) {
                seen.add(abs);
                found.push({ url: abs, mimeType: mimeType || undefined });
              }
            } catch {
              // ignore invalid URL
            }
          };

          for (const video of document.querySelectorAll("video")) {
            push(video.currentSrc);
            push(video.getAttribute("src"));
            for (const source of video.querySelectorAll("source")) {
              push(
                source.getAttribute("src") ?? source.src,
                source.getAttribute("type") ?? undefined,
              );
            }
          }
          return {
            pageUrl: window.location.href,
            pageTitle: document.title || window.location.hostname,
            videos: found,
          };
        },
      });

      for (const frameResult of results) {
        const payload = frameResult.result;
        if (!payload?.videos?.length) continue;
        await ingestDomVideos(
          tabId,
          payload.pageUrl || tab.url,
          tab.title || payload.pageTitle,
          payload.videos,
        );
      }
    } catch {
      // Restricted pages (chrome://, Chrome Web Store, etc.)
    }

    return tabResources.get(tabId) ?? [];
  }

  async function ingestDomVideos(
    tabId: number,
    pageUrl: string,
    pageTitle: string,
    videos: DomDetectedVideo[],
  ): Promise<void> {
    for (const v of videos) {
      const classified = classifyMediaUrl(v.url, v.mimeType) ?? {
        kind: "direct" as const,
        extension: "mp4",
        mimeType: v.mimeType,
      };
      await recordResource(tabId, {
        id: v.url,
        url: v.url,
        kind: classified.kind,
        source: "dom",
        tabId,
        pageUrl,
        pageTitle,
        referer: /^https?:\/\//i.test(pageUrl) ? pageUrl : undefined,
        mimeType: classified.mimeType,
        extension: classified.extension,
        detectedAt: Date.now(),
      });
    }
  }

  // Open side panel when clicking the toolbar icon
  const configureSidePanel = () => {
    void chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch(() => {});
  };
  configureSidePanel();

  chrome.runtime.onInstalled.addListener(() => {
    configureSidePanel();
    void clearAllSessionHeaderRules();
  });

  chrome.runtime.onStartup.addListener(() => {
    configureSidePanel();
    void clearAllSessionHeaderRules();
  });

  // Main network sniffer
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (details.tabId < 0) return;
      if (details.method === "OPTIONS" || details.method === "HEAD") return;
      if (details.statusCode < 200 || details.statusCode >= 400) return;
      if (details.statusCode === 204) return;

      const contentType = extractHeaderValue(
        details.responseHeaders,
        "content-type",
      );
      const classified = classifyMediaUrl(details.url, contentType);
      if (!classified) return;

      const size = extractSizeFromHeaders(details.responseHeaders);

      void (async () => {
        const tab = await getTabSnapshot(details.tabId);
        const referer = /^https?:\/\//i.test(tab.url)
          ? tab.url
          : details.initiator && /^https?:\/\//i.test(details.initiator)
            ? details.initiator
            : undefined;

        await recordResource(details.tabId, {
          id: details.url,
          url: details.url,
          kind: classified.kind,
          source: "network",
          tabId: details.tabId,
          pageUrl: tab.url,
          pageTitle: tab.title,
          referer,
          mimeType: classified.mimeType,
          extension: classified.extension,
          size,
          detectedAt: Date.now(),
        });
      })();
    },
    { urls: ["http://*/*", "https://*/*"] },
    ["responseHeaders"],
  );

  // Clear resources only on full main-frame navigation / reload (preserve SPA pushState)
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0 || details.tabId < 0) return;
    tabMeta.set(details.tabId, {
      title: tabMeta.get(details.tabId)?.title ?? "",
      url: details.url,
    });
    void clearTabResources(details.tabId);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    tabMeta.delete(tabId);
    tabResources.delete(tabId);
    schedulePersist();
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.title || changeInfo.url) {
      tabMeta.set(tabId, {
        title: tab.title ?? "",
        url: tab.url ?? "",
      });
    }
  });

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void (async () => {
      await ensureHydrated();
      const tab = await getTabSnapshot(tabId);
      const resources = tabResources.get(tabId) ?? [];
      await updateBadge(tabId);
      broadcastEvent({
        type: "ACTIVE_TAB_CHANGED",
        tab,
        resources,
      });
    })();
  });

  // Clean up direct download DNR rules when finished
  chrome.downloads.onChanged.addListener((delta) => {
    const state = delta.state?.current;
    if (state === "complete" || state === "interrupted") {
      const ruleId = directDownloadRules.get(delta.id);
      if (ruleId !== undefined) {
        directDownloadRules.delete(delta.id);
        void removeRefererRule(ruleId);
      }
    }
  });

  // Message router
  chrome.runtime.onMessage.addListener(
    (message: RuntimeRequest, sender, sendResponse) => {
      void (async () => {
        await ensureHydrated();

        switch (message.type) {
          case "GET_ACTIVE_TAB_STATE": {
            const [activeTab] = await chrome.tabs.query({
              active: true,
              lastFocusedWindow: true,
            });
            const tabId = activeTab?.id ?? -1;
            if (tabId < 0) {
              sendResponse({
                tab: { tabId: -1, title: "", url: "" },
                resources: [],
              });
              return;
            }
            const tab: TabInfoSnapshot = {
              tabId,
              title: activeTab?.title ?? "",
              url: activeTab?.url ?? "",
            };
            tabMeta.set(tabId, { title: tab.title, url: tab.url });
            const resources = tabResources.get(tabId) ?? [];
            sendResponse({ tab, resources });
            return;
          }

          case "GET_TAB_RESOURCES": {
            sendResponse({
              resources: tabResources.get(message.tabId) ?? [],
            });
            return;
          }

          case "CLEAR_TAB_RESOURCES": {
            await clearTabResources(message.tabId);
            sendResponse({ ok: true });
            return;
          }

          case "RESCAN_TAB_DOM": {
            const resources = await rescanTabDom(message.tabId);
            sendResponse({ resources });
            return;
          }

          case "DOM_VIDEOS_FOUND": {
            const tabId = sender.tab?.id ?? -1;
            if (tabId >= 0) {
              const tab = await getTabSnapshot(tabId);
              await ingestDomVideos(
                tabId,
                message.pageUrl || tab.url,
                tab.title || message.pageTitle,
                message.videos,
              );
            }
            sendResponse({ ok: true });
            return;
          }

          case "START_DIRECT_DOWNLOAD": {
            let ruleId: number | null = null;
            try {
              const domain = new URL(message.url).hostname;
              ruleId = await registerRefererRule({
                domains: [domain],
                referer: message.referer,
              });
              const downloadId = await chrome.downloads.download({
                url: message.url,
                filename: message.filename,
                saveAs: false,
              });
              if (ruleId !== null) {
                directDownloadRules.set(downloadId, ruleId);
                // Safety cleanup after 2 minutes in case onChanged misses a transient download
                setTimeout(() => {
                  const pendingRule = directDownloadRules.get(downloadId);
                  if (pendingRule !== undefined) {
                    directDownloadRules.delete(downloadId);
                    void removeRefererRule(pendingRule);
                  }
                }, 120_000);
              }
              sendResponse({ ok: true, downloadId });
            } catch (err) {
              if (ruleId !== null) {
                await removeRefererRule(ruleId);
              }
              sendResponse({
                ok: false,
                error: err instanceof Error ? err.message : "启动下载失败",
              });
            }
            return;
          }

          case "REGISTER_HEADER_RULE": {
            try {
              const ruleId = await registerRefererRule({
                domains: message.domains,
                referer: message.referer,
              });
              sendResponse({ ok: true, ruleId });
            } catch (err) {
              sendResponse({
                ok: false,
                error:
                  err instanceof Error ? err.message : "注册请求头规则失败",
              });
            }
            return;
          }

          case "REMOVE_HEADER_RULE": {
            await removeRefererRule(message.ruleId);
            sendResponse({ ok: true });
            return;
          }

          case "SETTINGS_UPDATED": {
            currentSettings = message.settings;
            for (const tabId of tabResources.keys()) {
              await updateBadge(tabId);
            }
            sendResponse({ ok: true });
            return;
          }
        }
      })();

      return true;
    },
  );
});
