import { describe, expect, it } from "vitest";
import {
  classifyMediaUrl,
  extractSizeFromHeaders,
  filterVisibleResources,
  parseContentRangeTotal,
  upsertMediaResource,
} from "../src/lib/sniffer-rules";
import type { MediaResource } from "../src/lib/types";

describe("classifyMediaUrl", () => {
  it("detects direct MP4/WebM videos by MIME or extension", () => {
    expect(
      classifyMediaUrl("https://cdn.example.com/v/123", "video/mp4"),
    ).toEqual({
      kind: "direct",
      extension: "mp4",
      mimeType: "video/mp4",
    });

    expect(
      classifyMediaUrl(
        "https://cdn.example.com/movie.webm?token=abc",
        "application/octet-stream",
      ),
    ).toEqual({
      kind: "direct",
      extension: "webm",
      mimeType: "application/octet-stream",
    });
  });

  it("detects HLS m3u8 playlists even with text/plain MIME", () => {
    expect(
      classifyMediaUrl(
        "https://cdn.example.com/live/master.m3u8?auth=1",
        "application/vnd.apple.mpegurl; charset=utf-8",
      ),
    ).toEqual({
      kind: "hls",
      extension: "m3u8",
      mimeType: "application/vnd.apple.mpegurl",
    });

    expect(
      classifyMediaUrl("https://cdn.example.com/index.m3u8", "text/plain"),
    ).toEqual({
      kind: "hls",
      extension: "m3u8",
      mimeType: "text/plain",
    });
  });

  it("classifies video/mp2t as segment and ignores TypeScript source .ts files", () => {
    expect(
      classifyMediaUrl("https://cdn.example.com/seg001.ts", "video/mp2t"),
    ).toEqual({
      kind: "segment",
      extension: "ts",
      mimeType: "video/mp2t",
    });

    expect(
      classifyMediaUrl(
        "http://localhost:5173/src/main.ts",
        "application/javascript",
      ),
    ).toBeNull();
    expect(
      classifyMediaUrl("http://localhost:5173/src/app.ts", "text/typescript"),
    ).toBeNull();
  });

  it("ignores blob and data URLs", () => {
    expect(
      classifyMediaUrl("blob:https://example.com/1234", "video/mp4"),
    ).toBeNull();
    expect(
      classifyMediaUrl("data:video/mp4;base64,AAAA", "video/mp4"),
    ).toBeNull();
  });
});

describe("size headers and resource store", () => {
  it("parses Content-Range total over Content-Length for 206 partial responses", () => {
    expect(parseContentRangeTotal("bytes 0-1048575/52428800")).toBe(52428800);
    expect(
      extractSizeFromHeaders([
        { name: "Content-Length", value: "1048576" },
        { name: "Content-Range", value: "bytes 0-1048575/52428800" },
      ]),
    ).toBe(52428800);
  });

  it("deduplicates by URL without fragment and merges richer metadata", () => {
    const base: MediaResource = {
      id: "https://cdn.example.com/a.mp4",
      url: "https://cdn.example.com/a.mp4",
      kind: "direct",
      source: "dom",
      tabId: 1,
      pageUrl: "https://example.com/watch",
      pageTitle: "Demo",
      detectedAt: 1000,
    };

    const incoming: MediaResource = {
      ...base,
      url: "https://cdn.example.com/a.mp4#t=10",
      source: "network",
      size: 5_000_000,
      mimeType: "video/mp4",
      detectedAt: 2000,
    };

    const merged = upsertMediaResource([base], incoming);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.source).toBe("network");
    expect(merged[0]?.size).toBe(5_000_000);
    expect(merged[0]?.detectedAt).toBe(1000);
  });

  it("filters segments and tiny direct files while keeping HLS manifests visible", () => {
    const list: MediaResource[] = [
      {
        id: "https://ex.com/master.m3u8",
        url: "https://ex.com/master.m3u8",
        kind: "hls",
        source: "network",
        tabId: 1,
        pageUrl: "https://ex.com",
        pageTitle: "Test",
        size: 1200, // 1.2 KB manifest must stay visible!
        detectedAt: 1,
      },
      {
        id: "https://ex.com/seg1.ts",
        url: "https://ex.com/seg1.ts",
        kind: "segment",
        source: "network",
        tabId: 1,
        pageUrl: "https://ex.com",
        pageTitle: "Test",
        size: 800_000,
        detectedAt: 2,
      },
      {
        id: "https://ex.com/tiny.mp4",
        url: "https://ex.com/tiny.mp4",
        kind: "direct",
        source: "network",
        tabId: 1,
        pageUrl: "https://ex.com",
        pageTitle: "Test",
        size: 40 * 1024,
        detectedAt: 3,
      },
      {
        id: "https://ex.com/main.mp4",
        url: "https://ex.com/main.mp4",
        kind: "direct",
        source: "network",
        tabId: 1,
        pageUrl: "https://ex.com",
        pageTitle: "Test",
        size: 500 * 1024,
        detectedAt: 4,
      },
    ];

    const filtered = filterVisibleResources(list, {
      showAll: false,
      minSizeKB: 100,
    });
    expect(filtered.map((r) => r.id)).toEqual([
      "https://ex.com/master.m3u8",
      "https://ex.com/main.mp4",
    ]);

    const all = filterVisibleResources(list, { showAll: true, minSizeKB: 100 });
    expect(all).toHaveLength(4);
  });
});
