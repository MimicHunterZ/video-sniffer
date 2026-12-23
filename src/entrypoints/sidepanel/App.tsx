import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HlsDownloadController } from "../../lib/hls-downloader";
import { loadSettings, saveSettings } from "../../lib/settings";
import { filterVisibleResources } from "../../lib/sniffer-rules";
import {
  type BackgroundPushEvent,
  DEFAULT_SETTINGS,
  type DownloadTaskSnapshot,
  type HlsOutputFormat,
  type MediaResource,
  type ParsedMediaPlaylist,
  type TabInfoSnapshot,
  type UserSettings,
} from "../../lib/types";
import styles from "./App.module.css";
import { DownloadCard } from "./components/DownloadCard";
import { ResourceCard } from "./components/ResourceCard";
import { SettingsPanel } from "./components/SettingsPanel";
import {
  collectPlaylistDomains,
  registerHeaderRuleViaBackground,
  removeHeaderRuleViaBackground,
  saveBlobAsDownload,
} from "./hls-client";

interface ActiveTaskHandle {
  controller: HlsDownloadController;
  ruleId: number | null;
}

const ACTIVE_TASK_STATUSES = new Set<DownloadTaskSnapshot["status"]>([
  "preparing",
  "downloading",
  "paused",
  "needs_attention",
  "muxing",
  "saving",
]);

function formatHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabInfoSnapshot>({
    tabId: -1,
    title: "",
    url: "",
  });
  const [resources, setResources] = useState<MediaResource[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tasks, setTasks] = useState<DownloadTaskSnapshot[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const activeTabIdRef = useRef(-1);
  const taskHandlesRef = useRef(new Map<string, ActiveTaskHandle>());

  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2400);
  }, []);

  const upsertTask = useCallback((snapshot: DownloadTaskSnapshot) => {
    setTasks((prev) => {
      const idx = prev.findIndex((t) => t.id === snapshot.id);
      if (idx === -1) return [snapshot, ...prev];
      const next = prev.slice();
      next[idx] = snapshot;
      return next;
    });
  }, []);

  // Load initial settings and active tab state
  useEffect(() => {
    void loadSettings().then(setSettings);

    void chrome.runtime
      .sendMessage({ type: "GET_ACTIVE_TAB_STATE" })
      .then((res: { tab: TabInfoSnapshot; resources: MediaResource[] }) => {
        if (!res) return;
        activeTabIdRef.current = res.tab.tabId;
        setActiveTab(res.tab);
        setResources(res.resources ?? []);
        if (res.tab.tabId >= 0) {
          void chrome.runtime
            .sendMessage({ type: "RESCAN_TAB_DOM", tabId: res.tab.tabId })
            .then((scanRes: { resources?: MediaResource[] }) => {
              if (
                activeTabIdRef.current === res.tab.tabId &&
                scanRes?.resources
              ) {
                setResources(scanRes.resources);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, []);

  // Listen to background push events (resource updates & tab switch)
  useEffect(() => {
    const listener = (message: BackgroundPushEvent) => {
      if (message.type === "ACTIVE_TAB_CHANGED") {
        activeTabIdRef.current = message.tab.tabId;
        setActiveTab(message.tab);
        setResources(message.resources);
        return;
      }
      if (
        message.type === "TAB_RESOURCES_UPDATED" &&
        message.tabId === activeTabIdRef.current
      ) {
        setResources(message.resources);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  // Warn before closing side panel if any HLS download is active
  const hasActiveTasks = useMemo(
    () => tasks.some((t) => ACTIVE_TASK_STATUSES.has(t.status)),
    [tasks],
  );

  useEffect(() => {
    if (!hasActiveTasks) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => {
      window.removeEventListener("beforeunload", handler);
    };
  }, [hasActiveTasks]);

  // Cleanup any lingering DNR rules on unmount
  useEffect(() => {
    const handles = taskHandlesRef.current;
    return () => {
      for (const handle of handles.values()) {
        handle.controller.cancel();
        void removeHeaderRuleViaBackground(handle.ruleId);
      }
      handles.clear();
    };
  }, []);

  const visibleResources = useMemo(
    () =>
      filterVisibleResources(resources, {
        showAll,
        minSizeKB: settings.minSizeKB,
      }),
    [resources, showAll, settings.minSizeKB],
  );

  const hiddenCount = Math.max(0, resources.length - visibleResources.length);

  const handleSaveSettings = async (next: UserSettings) => {
    const saved = await saveSettings(next);
    setSettings(saved);
    void chrome.runtime
      .sendMessage({ type: "SETTINGS_UPDATED", settings: saved })
      .catch(() => {});
    showToast("设置已保存");
  };

  const handleRescan = async () => {
    if (activeTab.tabId < 0) return;
    setScanning(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: "RESCAN_TAB_DOM",
        tabId: activeTab.tabId,
      })) as { resources?: MediaResource[] } | undefined;
      if (res?.resources) {
        setResources(res.resources);
      }
      showToast("已重新扫描页面视频标签");
    } finally {
      setScanning(false);
    }
  };

  const handleClear = async () => {
    if (activeTab.tabId < 0) return;
    await chrome.runtime.sendMessage({
      type: "CLEAR_TAB_RESOURCES",
      tabId: activeTab.tabId,
    });
    setResources([]);
  };

  const handleDownloadDirect = async (
    resource: MediaResource,
    filename: string,
  ) => {
    const taskId = `direct-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    upsertTask({
      id: taskId,
      title: resource.pageTitle || filename,
      filename,
      url: resource.url,
      kind: "direct",
      format: resource.extension ?? "mp4",
      status: "preparing",
      totalSegments: 1,
      completedSegments: 0,
      failedSegmentIndices: [],
      downloadedBytes: 0,
      totalBytes: resource.size,
      speedBytesPerSec: 0,
      createdAt: Date.now(),
    });

    try {
      const res = (await chrome.runtime.sendMessage({
        type: "START_DIRECT_DOWNLOAD",
        url: resource.url,
        filename,
        referer: resource.referer,
      })) as { ok?: boolean; error?: string } | undefined;

      if (res?.ok) {
        upsertTask({
          id: taskId,
          title: resource.pageTitle || filename,
          filename,
          url: resource.url,
          kind: "direct",
          format: resource.extension ?? "mp4",
          status: "completed",
          totalSegments: 1,
          completedSegments: 1,
          failedSegmentIndices: [],
          downloadedBytes: resource.size ?? 0,
          totalBytes: resource.size,
          speedBytesPerSec: 0,
          warning: "已交由浏览器下载管理器保存",
          createdAt: Date.now(),
        });
        showToast(`开始下载 ${filename}`);
      } else {
        throw new Error(res?.error || "启动下载失败");
      }
    } catch (err) {
      upsertTask({
        id: taskId,
        title: resource.pageTitle || filename,
        filename,
        url: resource.url,
        kind: "direct",
        format: resource.extension ?? "mp4",
        status: "failed",
        totalSegments: 1,
        completedSegments: 0,
        failedSegmentIndices: [],
        downloadedBytes: 0,
        speedBytesPerSec: 0,
        error: err instanceof Error ? err.message : "启动下载失败",
        createdAt: Date.now(),
      });
    }
  };

  const cleanupTaskRule = async (taskId: string) => {
    const handle = taskHandlesRef.current.get(taskId);
    if (!handle) return;
    if (handle.ruleId !== null) {
      const idToRemove = handle.ruleId;
      handle.ruleId = null;
      await removeHeaderRuleViaBackground(idToRemove);
    }
  };

  const handleDownloadHls = async (options: {
    resource: MediaResource;
    playlist: ParsedMediaPlaylist;
    filename: string;
    format: HlsOutputFormat;
    qualityLabel?: string;
  }) => {
    const taskId = `hls-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const domains = collectPlaylistDomains(options.playlist);
    const ruleId = await registerHeaderRuleViaBackground(
      domains,
      options.resource.referer,
    );

    const controller = new HlsDownloadController({
      taskId,
      title: options.resource.pageTitle || options.filename,
      filename: options.filename,
      playlist: options.playlist,
      targetFormat: options.format,
      concurrency: settings.concurrency,
      onUpdate: (snap) => {
        upsertTask(snap);
        if (
          snap.status === "completed" ||
          snap.status === "failed" ||
          snap.status === "cancelled"
        ) {
          void cleanupTaskRule(taskId);
        }
      },
      onComplete: async (result) => {
        await saveBlobAsDownload(result.blob, result.filename);
        showToast(`已保存 ${result.filename}`);
      },
    });

    taskHandlesRef.current.set(taskId, { controller, ruleId });
    upsertTask(controller.getSnapshot());
    void controller.start();
  };

  const handlePauseTask = (taskId: string) => {
    taskHandlesRef.current.get(taskId)?.controller.pause();
  };

  const handleResumeTask = (taskId: string) => {
    taskHandlesRef.current.get(taskId)?.controller.resume();
  };

  const handleCancelTask = (taskId: string) => {
    taskHandlesRef.current.get(taskId)?.controller.cancel();
    void cleanupTaskRule(taskId);
    taskHandlesRef.current.delete(taskId);
  };

  const handleRetryFailed = (taskId: string) => {
    void taskHandlesRef.current.get(taskId)?.controller.retryFailed();
  };

  const handleSkipAndMerge = (taskId: string) => {
    void taskHandlesRef.current.get(taskId)?.controller.skipFailedAndMerge();
  };

  const handleDismissTask = (taskId: string) => {
    void cleanupTaskRule(taskId);
    taskHandlesRef.current.delete(taskId);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
  };

  const handleClearFinishedTasks = () => {
    setTasks((prev) =>
      prev.filter((t) => {
        const active = ACTIVE_TASK_STATUSES.has(t.status);
        if (!active) {
          taskHandlesRef.current.delete(t.id);
        }
        return active;
      }),
    );
  };

  const finishedCount = tasks.filter(
    (t) => !ACTIVE_TASK_STATUSES.has(t.status),
  ).length;

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.brandRow}>
          <div>
            <h1 className={styles.title}>Video Sniffer</h1>
            <div className={styles.tabSubtitle} title={activeTab.url}>
              {activeTab.title || formatHost(activeTab.url) || "等待页面加载"}
            </div>
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.iconButton}
              disabled={scanning || activeTab.tabId < 0}
              onClick={() => void handleRescan()}
              title="重新扫描当前页面 DOM 视频标签"
            >
              {scanning ? "扫描中" : "扫描"}
            </button>
            <button
              type="button"
              className={styles.iconButton}
              disabled={resources.length === 0}
              onClick={() => void handleClear()}
              title="清空当前标签页嗅探列表"
            >
              清空
            </button>
            <button
              type="button"
              className={`${styles.iconButton} ${settingsOpen ? styles.iconButtonActive : ""}`}
              onClick={() => setSettingsOpen((v) => !v)}
              title="设置"
            >
              设置
            </button>
          </div>
        </div>
      </header>

      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          onSave={(next) => void handleSaveSettings(next)}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {toast && <div className={styles.toast}>{toast}</div>}

      <main className={styles.main}>
        <section className={styles.section}>
          <div className={styles.sectionBar}>
            <div className={styles.sectionHeading}>
              <span>当前页视频 ({visibleResources.length})</span>
              {!showAll && hiddenCount > 0 && (
                <span className={styles.mutedCaption}>
                  已过滤 {hiddenCount} 项
                </span>
              )}
            </div>
            <label className={styles.toggleLabel}>
              <input
                type="checkbox"
                checked={showAll}
                onChange={(e) => setShowAll(e.target.checked)}
              />
              <span>显示全部</span>
            </label>
          </div>

          {visibleResources.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyTitle}>暂未检测到可下载视频</p>
              <p className={styles.emptyDesc}>
                播放页面视频、刷新网页或点击右上角「扫描」即可自动捕获 MP4 /
                WebM 与 HLS (m3u8) 资源。
              </p>
            </div>
          ) : (
            <div className={styles.list}>
              {visibleResources.map((resource) => (
                <ResourceCard
                  key={resource.id}
                  resource={resource}
                  pageTitle={activeTab.title}
                  defaultHlsFormat={settings.defaultHlsFormat}
                  onDownloadDirect={(r, filename) =>
                    void handleDownloadDirect(r, filename)
                  }
                  onDownloadHls={(opts) => void handleDownloadHls(opts)}
                />
              ))}
            </div>
          )}
        </section>

        {tasks.length > 0 && (
          <section className={styles.section}>
            <div className={styles.sectionBar}>
              <div className={styles.sectionHeading}>
                <span>下载任务 ({tasks.length})</span>
                {hasActiveTasks && (
                  <span className={styles.mutedCaption}>切换标签页不中断</span>
                )}
              </div>
              {finishedCount > 0 && (
                <button
                  type="button"
                  className={styles.ghostButton}
                  onClick={handleClearFinishedTasks}
                >
                  清理已完成
                </button>
              )}
            </div>

            <div className={styles.list}>
              {tasks.map((task) => (
                <DownloadCard
                  key={task.id}
                  task={task}
                  onPause={handlePauseTask}
                  onResume={handleResumeTask}
                  onCancel={handleCancelTask}
                  onRetryFailed={handleRetryFailed}
                  onSkipAndMerge={handleSkipAndMerge}
                  onDismiss={handleDismissTask}
                />
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
