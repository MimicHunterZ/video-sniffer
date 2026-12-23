import { useState } from "react";
import type { HlsOutputFormat, UserSettings } from "../../../lib/types";
import styles from "../App.module.css";

interface SettingsPanelProps {
  settings: UserSettings;
  onSave: (next: UserSettings) => void;
  onClose: () => void;
}

export function SettingsPanel({
  settings,
  onSave,
  onClose,
}: SettingsPanelProps) {
  const [concurrency, setConcurrency] = useState(String(settings.concurrency));
  const [minSizeKB, setMinSizeKB] = useState(String(settings.minSizeKB));
  const [defaultHlsFormat, setDefaultHlsFormat] = useState<HlsOutputFormat>(
    settings.defaultHlsFormat,
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      concurrency: Number(concurrency) || 6,
      minSizeKB: Math.max(0, Number(minSizeKB) || 0),
      defaultHlsFormat,
    });
    onClose();
  };

  return (
    <form className={styles.settingsPanel} onSubmit={handleSubmit}>
      <div className={styles.settingsHeader}>
        <span className={styles.settingsTitle}>下载与过滤设置</span>
        <button type="button" className={styles.ghostButton} onClick={onClose}>
          关闭
        </button>
      </div>

      <div className={styles.settingsGrid}>
        <label className={styles.settingField}>
          <span>HLS 并发数 (1-16)</span>
          <input
            type="number"
            min={1}
            max={16}
            value={concurrency}
            onChange={(e) => setConcurrency(e.target.value)}
            className={styles.input}
          />
        </label>

        <label className={styles.settingField}>
          <span>最小过滤体积 (KB)</span>
          <input
            type="number"
            min={0}
            max={10240}
            value={minSizeKB}
            onChange={(e) => setMinSizeKB(e.target.value)}
            className={styles.input}
          />
        </label>

        <label className={styles.settingField}>
          <span>HLS 默认输出格式</span>
          <select
            value={defaultHlsFormat}
            onChange={(e) =>
              setDefaultHlsFormat(e.target.value as HlsOutputFormat)
            }
            className={styles.select}
          >
            <option value="mp4">MP4（无损转封装）</option>
            <option value="ts">TS（原始拼接）</option>
          </select>
        </label>
      </div>

      <div className={styles.settingsActions}>
        <button type="submit" className={styles.primaryButton}>
          保存设置
        </button>
      </div>
    </form>
  );
}
