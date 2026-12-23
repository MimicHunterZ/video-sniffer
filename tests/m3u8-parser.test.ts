import { describe, expect, it } from "vitest";
import {
  buildDefaultAesIv,
  parseAttributeList,
  parseHexIv,
  parseM3u8,
} from "../src/lib/m3u8-parser";

describe("m3u8-parser", () => {
  it("parses attribute lists with quoted commas", () => {
    const attrs = parseAttributeList(
      'BANDWIDTH=2400000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",FRAME-RATE=30.0',
    );
    expect(attrs.BANDWIDTH).toBe("2400000");
    expect(attrs.RESOLUTION).toBe("1280x720");
    expect(attrs.CODECS).toBe("avc1.64001f,mp4a.40.2");
    expect(attrs["FRAME-RATE"]).toBe("30.0");
  });

  it("parses master playlist and sorts variants descending by resolution", () => {
    const master = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="en",URI="audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
      "360p/index.m3u8",
      '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
      "1080p/index.m3u8",
      "#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720",
      "/abs/720p.m3u8",
    ].join("\n");

    const parsed = parseM3u8(master, "https://cdn.example.com/hls/master.m3u8");
    expect(parsed.type).toBe("master");
    if (parsed.type !== "master") return;

    expect(parsed.hasExternalAudio).toBe(true);
    expect(parsed.variants.map((v) => v.label)).toEqual([
      "1080p",
      "720p",
      "360p",
    ]);
    expect(parsed.variants[0]?.url).toBe(
      "https://cdn.example.com/hls/1080p/index.m3u8",
    );
    expect(parsed.variants[1]?.url).toBe(
      "https://cdn.example.com/abs/720p.m3u8",
    );
  });

  it("parses AES-128 media playlist, sequence numbers, and key transitions", () => {
    const media = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:6",
      "#EXT-X-MEDIA-SEQUENCE:10",
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key",IV=0x0000000000000000000000000000002a',
      "#EXTINF:5.5,",
      "seg0.ts",
      "#EXTINF:4.5,",
      "seg1.ts",
      "#EXT-X-KEY:METHOD=NONE",
      "#EXTINF:3.0,",
      "seg2.ts",
      "#EXT-X-ENDLIST",
    ].join("\r\n");

    const parsed = parseM3u8(media, "https://cdn.example.com/video/index.m3u8");
    expect(parsed.type).toBe("media");
    if (parsed.type !== "media") return;

    expect(parsed.isLive).toBe(false);
    expect(parsed.encrypted).toBe(true);
    expect(parsed.encryptionMethod).toBe("AES-128");
    expect(parsed.totalDuration).toBeCloseTo(13.0, 4);
    expect(parsed.segments).toHaveLength(3);
    expect(parsed.segments[0]?.mediaSequence).toBe(10);
    expect(parsed.segments[0]?.key?.uri).toBe(
      "https://cdn.example.com/video/keys/enc.key",
    );
    expect(parsed.segments[0]?.key?.iv?.[15]).toBe(0x2a);
    expect(parsed.segments[2]?.key).toBeUndefined();
  });

  it("detects live streams when #EXT-X-ENDLIST is missing and handles fMP4 + BYTERANGE", () => {
    const liveFmp4 = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:4",
      '#EXT-X-MAP:URI="init.mp4"',
      "#EXTINF:4.0,",
      "#EXT-X-BYTERANGE:1000@200",
      "stream.m4s",
      "#EXTINF:4.0,",
      "#EXT-X-BYTERANGE:1500",
      "stream.m4s",
    ].join("\n");

    const parsed = parseM3u8(liveFmp4, "https://live.example.com/live.m3u8");
    expect(parsed.type).toBe("media");
    if (parsed.type !== "media") return;

    expect(parsed.isLive).toBe(true);
    expect(parsed.isFmp4).toBe(true);
    expect(parsed.segments[0]?.mapUrl).toBe(
      "https://live.example.com/init.mp4",
    );
    expect(parsed.segments[0]?.byteRange).toEqual({
      length: 1000,
      offset: 200,
    });
    expect(parsed.segments[1]?.byteRange).toEqual({
      length: 1500,
      offset: 1200,
    });
  });

  it("builds default big-endian AES IV from media sequence and parses hex IV", () => {
    const iv = buildDefaultAesIv(258); // 0x0102
    expect(iv.byteLength).toBe(16);
    expect(iv[14]).toBe(0x01);
    expect(iv[15]).toBe(0x02);

    const parsedIv = parseHexIv("0x0102030405060708090a0b0c0d0e0f10");
    expect(Array.from(parsedIv)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
  });

  it("parses #EXT-X-DISCONTINUITY markers on subsequent segments", () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:4",
      "#EXTINF:4.0,",
      "ad_0.ts",
      "#EXT-X-DISCONTINUITY",
      "#EXTINF:4.0,",
      "main_0.ts",
      "#EXTINF:4.0,",
      "main_1.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const parsed = parseM3u8(playlist, "https://cdn.example.com/list.m3u8");
    expect(parsed.type).toBe("media");
    if (parsed.type !== "media") return;

    expect(parsed.segments.map((s) => Boolean(s.discontinuity))).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("rejects non-M3U8 content", () => {
    expect(() =>
      parseM3u8("<html>Not a playlist</html>", "https://ex.com/a.m3u8"),
    ).toThrow(/#EXTM3U/);
  });
});
