export type MediaKind = "direct" | "hls" | "segment";

export type MediaSource = "network" | "dom";

export type HlsOutputFormat = "mp4" | "ts";

export interface MediaResource {
  id: string;
  url: string;
  kind: MediaKind;
  source: MediaSource;
  tabId: number;
  pageUrl: string;
  pageTitle: string;
  referer?: string;
  mimeType?: string;
  extension?: string;
  size?: number;
  detectedAt: number;
}

export interface HlsVariant {
  url: string;
  bandwidth?: number;
  resolution?: {
    width: number;
    height: number;
  };
  label: string;
  codecs?: string;
  frameRate?: number;
}

export interface HlsKeyInfo {
  method: string;
  uri?: string;
  iv?: Uint8Array;
}

export interface HlsByteRange {
  length: number;
  offset: number;
}

export interface HlsSegment {
  index: number;
  mediaSequence: number;
  url: string;
  duration: number;
  discontinuity?: boolean;
  byteRange?: HlsByteRange;
  key?: HlsKeyInfo;
  mapUrl?: string;
  mapByteRange?: HlsByteRange;
}

export interface ParsedMasterPlaylist {
  type: "master";
  url: string;
  variants: HlsVariant[];
  hasExternalAudio: boolean;
}

export interface ParsedMediaPlaylist {
  type: "media";
  url: string;
  targetDuration: number;
  mediaSequence: number;
  isLive: boolean;
  totalDuration: number;
  encrypted: boolean;
  encryptionMethod?: string;
  isFmp4: boolean;
  segments: HlsSegment[];
}

export type ParsedM3u8 = ParsedMasterPlaylist | ParsedMediaPlaylist;

export interface UserSettings {
  concurrency: number;
  minSizeKB: number;
  defaultHlsFormat: HlsOutputFormat;
}

export const DEFAULT_SETTINGS: UserSettings = {
  concurrency: 6,
  minSizeKB: 100,
  defaultHlsFormat: "mp4",
};

export type DownloadTaskStatus =
  | "preparing"
  | "downloading"
  | "paused"
  | "needs_attention"
  | "muxing"
  | "saving"
  | "completed"
  | "failed"
  | "cancelled";

export interface DownloadTaskSnapshot {
  id: string;
  title: string;
  filename: string;
  url: string;
  kind: "direct" | "hls";
  format: string;
  status: DownloadTaskStatus;
  totalSegments: number;
  completedSegments: number;
  failedSegmentIndices: number[];
  downloadedBytes: number;
  totalBytes?: number;
  speedBytesPerSec: number;
  warning?: string;
  error?: string;
  createdAt: number;
}

export interface TabInfoSnapshot {
  tabId: number;
  title: string;
  url: string;
}

export interface DomDetectedVideo {
  url: string;
  mimeType?: string;
}

export type RuntimeRequest =
  | { type: "GET_ACTIVE_TAB_STATE" }
  | { type: "GET_TAB_RESOURCES"; tabId: number }
  | { type: "CLEAR_TAB_RESOURCES"; tabId: number }
  | { type: "RESCAN_TAB_DOM"; tabId: number }
  | {
      type: "DOM_VIDEOS_FOUND";
      pageUrl: string;
      pageTitle: string;
      videos: DomDetectedVideo[];
    }
  | {
      type: "START_DIRECT_DOWNLOAD";
      url: string;
      filename: string;
      referer?: string;
    }
  | {
      type: "REGISTER_HEADER_RULE";
      domains: string[];
      referer?: string;
    }
  | {
      type: "REMOVE_HEADER_RULE";
      ruleId: number;
    }
  | {
      type: "SETTINGS_UPDATED";
      settings: UserSettings;
    };

export type BackgroundPushEvent =
  | {
      type: "TAB_RESOURCES_UPDATED";
      tabId: number;
      resources: MediaResource[];
    }
  | {
      type: "ACTIVE_TAB_CHANGED";
      tab: TabInfoSnapshot;
      resources: MediaResource[];
    };
