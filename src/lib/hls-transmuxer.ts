import muxjs, { type SegmentTimingInfo } from "mux.js";

const TIMESCALE_90K = 90_000;
const IMPLICIT_BACKWARD_TOLERANCE_90K = 45_000;
const IMPLICIT_FORWARD_JUMP_90K = 30 * TIMESCALE_90K;
const MAX_UINT32 = 0xffff_ffff;

export interface TsSegmentInput {
  data: Uint8Array;
  discontinuity?: boolean;
}

interface NormalizedSegmentInput {
  data: Uint8Array;
  discontinuity: boolean;
}

interface FlushResult {
  initSegment: Uint8Array | null;
  chunks: Uint8Array[];
  startDts?: number;
  endDts?: number;
}

export function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function readU32(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) |
      ((buf[offset + 1] ?? 0) << 16) |
      ((buf[offset + 2] ?? 0) << 8) |
      (buf[offset + 3] ?? 0)) >>>
    0
  );
}

function writeU32(buf: Uint8Array, offset: number, value: number): void {
  const v = value >>> 0;
  buf[offset] = (v >>> 24) & 0xff;
  buf[offset + 1] = (v >>> 16) & 0xff;
  buf[offset + 2] = (v >>> 8) & 0xff;
  buf[offset + 3] = v & 0xff;
}

function readBoxType(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(
    buf[offset + 4] ?? 0,
    buf[offset + 5] ?? 0,
    buf[offset + 6] ?? 0,
    buf[offset + 7] ?? 0,
  );
}

function buildMehdBox(duration90k: number): Uint8Array {
  const rounded = Math.max(0, Math.round(duration90k));
  if (rounded <= MAX_UINT32) {
    const box = new Uint8Array(16);
    writeU32(box, 0, 16);
    box.set([0x6d, 0x65, 0x68, 0x64], 4);
    writeU32(box, 8, 0);
    writeU32(box, 12, rounded);
    return box;
  }

  const box = new Uint8Array(20);
  writeU32(box, 0, 20);
  box.set([0x6d, 0x65, 0x68, 0x64], 4);
  box[8] = 1;
  const high = Math.floor(rounded / 0x1_0000_0000);
  const low = rounded >>> 0;
  writeU32(box, 12, high);
  writeU32(box, 16, low);
  return box;
}

// mux.js writes 0xFFFFFFFF durations for MSE streaming; QuickTime/AVFoundation treats
// that sentinel as ~24h51m on 48kHz audio tracks. Zeroing moov durations and adding mehd
// aligns fragmented MP4 headers with ISO/IEC 14496-12.
function patchInitSegment(
  initSegment: Uint8Array,
  totalDuration90k: number,
): Uint8Array {
  const out = new Uint8Array(initSegment);
  let moovOffset = -1;
  let moovSize = 0;
  let mvexOffset = -1;
  let mvexSize = 0;
  let hasMehd = false;

  const walk = (start: number, end: number) => {
    let off = start;
    while (off + 8 <= end) {
      const size = readU32(out, off);
      if (size < 8 || off + size > end) break;
      const type = readBoxType(out, off);

      if (type === "moov") {
        moovOffset = off;
        moovSize = size;
        walk(off + 8, off + size);
      } else if (type === "trak" || type === "mdia") {
        walk(off + 8, off + size);
      } else if (type === "mvex") {
        mvexOffset = off;
        mvexSize = size;
        walk(off + 8, off + size);
      } else if (type === "mehd") {
        hasMehd = true;
      } else if (type === "mvhd" || type === "mdhd") {
        const version = out[off + 8];
        if (version === 0 && size >= 28) {
          writeU32(out, off + 24, 0);
        } else if (version === 1 && size >= 40) {
          writeU32(out, off + 32, 0);
          writeU32(out, off + 36, 0);
        }
      } else if (type === "tkhd") {
        const version = out[off + 8];
        if (version === 0 && size >= 32) {
          writeU32(out, off + 28, 0);
        } else if (version === 1 && size >= 44) {
          writeU32(out, off + 36, 0);
          writeU32(out, off + 40, 0);
        }
      }

      off += size;
    }
  };

  walk(0, out.length);

  if (totalDuration90k > 0 && !hasMehd && moovOffset >= 0 && mvexOffset >= 0) {
    const mehd = buildMehdBox(totalDuration90k);
    const merged = concatUint8Arrays([
      out.subarray(0, mvexOffset + 8),
      mehd,
      out.subarray(mvexOffset + 8),
    ]);
    writeU32(merged, moovOffset, moovSize + mehd.byteLength);
    writeU32(merged, mvexOffset, mvexSize + mehd.byteLength);
    return merged;
  }

  return out;
}

// mux.js reuses the same mfhd sequence_number across audio and video moofs in one
// segment (starting from 0); AVFoundation drops duplicate/non-monotonic moof boxes.
function renumberMoofSequences(mediaChunks: Uint8Array[]): Uint8Array[] {
  let seq = 1;
  return mediaChunks.map((chunk) => {
    const out = new Uint8Array(chunk);
    let off = 0;
    while (off + 8 <= out.length) {
      const size = readU32(out, off);
      if (size < 8 || off + size > out.length) break;
      if (readBoxType(out, off) === "moof") {
        let sub = off + 8;
        const end = off + size;
        while (sub + 8 <= end) {
          const subSize = readU32(out, sub);
          if (subSize < 8 || sub + subSize > end) break;
          if (readBoxType(out, sub) === "mfhd" && subSize >= 16) {
            writeU32(out, sub + 12, seq);
            seq += 1;
            break;
          }
          sub += subSize;
        }
      }
      off += size;
    }
    return out;
  });
}

function createTransmuxSession(baseMediaDecodeTime: number) {
  const transmuxer = new muxjs.mp4.Transmuxer({
    keepOriginalTimestamps: false,
    remux: true,
    baseMediaDecodeTime,
  });

  let pendingInit: Uint8Array | null = null;
  let pendingChunks: Uint8Array[] = [];
  let videoTimings: SegmentTimingInfo[] = [];
  let audioTimings: SegmentTimingInfo[] = [];

  transmuxer.on("videoSegmentTimingInfo", (info) => {
    videoTimings.push(info);
  });

  transmuxer.on("audioSegmentTimingInfo", (info) => {
    audioTimings.push(info);
  });

  transmuxer.on("data", (segment) => {
    if (!pendingInit && segment.initSegment.byteLength > 0) {
      pendingInit = new Uint8Array(segment.initSegment);
    }
    if (segment.data.byteLength > 0) {
      pendingChunks.push(new Uint8Array(segment.data));
    }
  });

  return {
    pushAndFlush(chunk: Uint8Array): FlushResult {
      pendingInit = null;
      pendingChunks = [];
      videoTimings = [];
      audioTimings = [];

      transmuxer.push(chunk);
      transmuxer.flush();

      const startDts = videoTimings[0]?.start.dts ?? audioTimings[0]?.start.dts;
      let endDts: number | undefined;
      for (const timing of [...videoTimings, ...audioTimings]) {
        if (endDts === undefined || timing.end.dts > endDts) {
          endDts = timing.end.dts;
        }
      }

      return {
        initSegment: pendingInit,
        chunks: pendingChunks,
        startDts,
        endDts,
      };
    },
  };
}

function normalizeInputs(
  tsSegments: Array<Uint8Array | TsSegmentInput>,
): NormalizedSegmentInput[] {
  const result: NormalizedSegmentInput[] = [];
  let pendingDiscontinuity = false;

  for (const item of tsSegments) {
    const data = item instanceof Uint8Array ? item : item.data;
    const isDisc =
      item instanceof Uint8Array ? false : Boolean(item.discontinuity);
    if (isDisc) {
      pendingDiscontinuity = true;
    }
    if (data.byteLength === 0) continue;
    result.push({
      data,
      discontinuity: pendingDiscontinuity && result.length > 0,
    });
    pendingDiscontinuity = false;
  }

  return result;
}

export function transmuxTsToMp4(
  tsSegments: Array<Uint8Array | TsSegmentInput>,
): Uint8Array {
  const inputs = normalizeInputs(tsSegments);
  if (inputs.length === 0) {
    throw new Error("没有可封装的视频分片");
  }

  let initSegment: Uint8Array | null = null;
  const mediaChunks: Uint8Array[] = [];
  let timelineCursor90k = 0;
  let lastAcceptedStartDts: number | undefined;
  let session = createTransmuxSession(0);

  for (const input of inputs) {
    if (input.discontinuity && mediaChunks.length > 0) {
      session = createTransmuxSession(timelineCursor90k);
    }

    let flushed = session.pushAndFlush(input.data);

    // Detect undeclared timestamp resets or large forward clock jumps and re-transmux
    // this segment on a fresh timeline anchored at the previous segment's end.
    if (
      mediaChunks.length > 0 &&
      flushed.chunks.length > 0 &&
      flushed.startDts !== undefined
    ) {
      const backwardReset =
        (lastAcceptedStartDts !== undefined &&
          flushed.startDts <= lastAcceptedStartDts) ||
        flushed.startDts + IMPLICIT_BACKWARD_TOLERANCE_90K < timelineCursor90k;
      const hugeForwardJump =
        flushed.startDts > timelineCursor90k + IMPLICIT_FORWARD_JUMP_90K;

      if (backwardReset || hugeForwardJump) {
        session = createTransmuxSession(timelineCursor90k);
        flushed = session.pushAndFlush(input.data);
      }
    }

    if (!initSegment && flushed.initSegment) {
      initSegment = flushed.initSegment;
    }
    if (flushed.chunks.length > 0) {
      mediaChunks.push(...flushed.chunks);
      if (flushed.startDts !== undefined) {
        lastAcceptedStartDts = flushed.startDts;
      }
      if (flushed.endDts !== undefined && flushed.endDts > timelineCursor90k) {
        timelineCursor90k = flushed.endDts;
      }
    }
  }

  if (!initSegment || mediaChunks.length === 0) {
    throw new Error("TS 转封装 MP4 失败：未生成有效的 MP4 媒体轨道");
  }

  const patchedInit = patchInitSegment(initSegment, timelineCursor90k);
  const renumberedChunks = renumberMoofSequences(mediaChunks);
  return concatUint8Arrays([patchedInit, ...renumberedChunks]);
}
