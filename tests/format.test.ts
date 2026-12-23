import { describe, expect, it } from "vitest";
import {
  buildFfmpegCommand,
  formatBytes,
  formatDuration,
  sanitizeFilename,
} from "../src/lib/format";

describe("format utilities", () => {
  it("sanitizes illegal filename characters and adds quality suffix", () => {
    expect(sanitizeFilename('Demo: Part 1 / "Test"?', "mp4", "1080p")).toBe(
      "Demo Part 1 Test_1080p.mp4",
    );
    expect(sanitizeFilename("   ...", ".ts")).toBe("video.ts");
  });

  it("formats byte sizes and durations cleanly", () => {
    expect(formatBytes(undefined)).toBe("未知大小");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(12.5 * 1024 * 1024)).toBe("12.5 MB");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(3661)).toBe("01:01:01");
  });

  it("builds safe ffmpeg commands with Referer, Origin, and HLS bitstream filter", () => {
    const cmd = buildFfmpegCommand(
      "https://cdn.example.com/a/index.m3u8?k=1&v=2",
      "My Video_1080p.mp4",
      {
        referer: "https://site.example.com/watch?id=9",
        isHls: true,
      },
    );

    expect(cmd).toContain(
      "-headers 'Referer: https://site.example.com/watch?id=9\\r\\nOrigin: https://site.example.com\\r\\n'",
    );
    expect(cmd).toContain("-i 'https://cdn.example.com/a/index.m3u8?k=1&v=2'");
    expect(cmd).toContain("-c copy -bsf:a aac_adtstoasc");
    expect(cmd).toContain("'My Video_1080p.mp4'");
  });
});
