import { formatBytes, formatSpeed } from "../../../lib/format";
import type { DownloadTaskSnapshot } from "../../../lib/types";
import styles from "../App.module.css";

interface DownloadCardProps {
  task: DownloadTaskSnapshot;
  onPause: (taskId: string) => void;
  onResume: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onRetryFailed: (taskId: string) => void;
  onSkipAndMerge: (taskId: string) => void;
  onDismiss: (taskId: string) => void;
}

const STATUS_LABELS: Record<DownloadTaskSnapshot["status"], string> = {
  preparing: "准备中",
  downloading: "下载中",
  paused: "已暂停",
  needs_attention: "存在失败分片",
  muxing: "封装中",
  saving: "保存中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export function DownloadCard({
  task,
  onPause,
  onResume,
  onCancel,
  onRetryFailed,
  onSkipAndMerge,
  onDismiss,
}: DownloadCardProps) {
  const percent =
    task.kind === "hls" && task.totalSegments > 0
      ? Math.min(
          100,
          Math.round((task.completedSegments / task.totalSegments) * 100),
        )
      : task.status === "completed"
        ? 100
        : 0;

  const isTerminal =
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "cancelled";

  return (
    <article className={styles.taskCard}>
      <div className={styles.taskHeader}>
        <div className={styles.taskTitle} title={task.filename}>
          {task.filename}
        </div>
        <span
          className={`${styles.statusPill} ${
            task.status === "completed"
              ? styles.statusSuccess
              : task.status === "failed" || task.status === "needs_attention"
                ? styles.statusError
                : styles.statusActive
          }`}
        >
          {STATUS_LABELS[task.status]}
        </span>
      </div>

      {task.kind === "hls" && (
        <>
          <div className={styles.progressTrack}>
            <div
              className={styles.progressFill}
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className={styles.taskMeta}>
            <span>
              {task.completedSegments}/{task.totalSegments} 分片 ({percent}%)
            </span>
            <span>
              {formatBytes(task.downloadedBytes)}
              {task.status === "downloading" && task.speedBytesPerSec > 0
                ? ` · ${formatSpeed(task.speedBytesPerSec)}`
                : ""}
            </span>
          </div>
        </>
      )}

      {task.warning && <div className={styles.warnNotice}>{task.warning}</div>}
      {task.error && <div className={styles.errorText}>{task.error}</div>}

      <div className={styles.taskActions}>
        {task.status === "downloading" && (
          <>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => onPause(task.id)}
            >
              暂停
            </button>
            <button
              type="button"
              className={styles.dangerGhostButton}
              onClick={() => onCancel(task.id)}
            >
              取消
            </button>
          </>
        )}

        {task.status === "paused" && (
          <>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => onResume(task.id)}
            >
              继续
            </button>
            <button
              type="button"
              className={styles.dangerGhostButton}
              onClick={() => onCancel(task.id)}
            >
              取消
            </button>
          </>
        )}

        {task.status === "needs_attention" && (
          <>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => onRetryFailed(task.id)}
            >
              重试失败分片 ({task.failedSegmentIndices.length})
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => onSkipAndMerge(task.id)}
            >
              跳过坏分片并合并
            </button>
            <button
              type="button"
              className={styles.dangerGhostButton}
              onClick={() => onCancel(task.id)}
            >
              取消
            </button>
          </>
        )}

        {isTerminal && (
          <button
            type="button"
            className={styles.ghostButton}
            onClick={() => onDismiss(task.id)}
          >
            移除记录
          </button>
        )}
      </div>
    </article>
  );
}
