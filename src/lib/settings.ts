import { DEFAULT_SETTINGS, type UserSettings } from "./types";

const STORAGE_KEY = "video_sniffer_settings_v1";

export function clampSettings(partial?: Partial<UserSettings>): UserSettings {
  const concurrency = Math.max(
    1,
    Math.min(
      16,
      Math.round(partial?.concurrency ?? DEFAULT_SETTINGS.concurrency),
    ),
  );
  const minSizeKB = Math.max(
    0,
    Math.min(
      10240,
      Math.round(partial?.minSizeKB ?? DEFAULT_SETTINGS.minSizeKB),
    ),
  );
  const defaultHlsFormat = partial?.defaultHlsFormat === "ts" ? "ts" : "mp4";

  return { concurrency, minSizeKB, defaultHlsFormat };
}

export async function loadSettings(): Promise<UserSettings> {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const saved = result[STORAGE_KEY] as Partial<UserSettings> | undefined;
    return clampSettings(saved);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(
  settings: Partial<UserSettings>,
): Promise<UserSettings> {
  const next = clampSettings(settings);
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}
