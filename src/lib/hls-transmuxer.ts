import muxjs from "mux.js";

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

/**
 * Transmux MPEG-TS segments into a single fragmented MP4 (ftyp + moov + moof/mdat...).
 * Keeps audio+video muxed without re-encoding.
 */
export function transmuxTsToMp4(tsSegments: Uint8Array[]): Uint8Array {
  if (tsSegments.length === 0) {
    throw new Error("没有可封装的视频分片");
  }

  const transmuxer = new muxjs.mp4.Transmuxer({
    keepOriginalTimestamps: false,
    remux: true,
  });

  let initSegment: Uint8Array | null = null;
  const mediaChunks: Uint8Array[] = [];

  transmuxer.on("data", (segment) => {
    if (!initSegment && segment.initSegment.byteLength > 0) {
      initSegment = new Uint8Array(segment.initSegment);
    }
    if (segment.data.byteLength > 0) {
      mediaChunks.push(new Uint8Array(segment.data));
    }
  });

  for (const chunk of tsSegments) {
    if (chunk.byteLength === 0) continue;
    transmuxer.push(chunk);
  }
  transmuxer.flush();

  if (!initSegment || mediaChunks.length === 0) {
    throw new Error("TS 转封装 MP4 失败：未生成有效的 MP4 媒体轨道");
  }

  return concatUint8Arrays([initSegment, ...mediaChunks]);
}
