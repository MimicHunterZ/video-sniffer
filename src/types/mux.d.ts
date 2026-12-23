declare module "mux.js" {
  export interface TransmuxedSegment {
    type: "video" | "audio" | "combined";
    initSegment: Uint8Array;
    data: Uint8Array;
  }

  export interface SegmentTimingInfo {
    start: {
      dts: number;
      pts: number;
    };
    end: {
      dts: number;
      pts: number;
    };
    prependedContentDuration: number;
    baseMediaDecodeTime: number;
  }

  export interface TransmuxerOptions {
    keepOriginalTimestamps?: boolean;
    remux?: boolean;
    baseMediaDecodeTime?: number;
    firstSequenceNumber?: number;
  }

  export class Transmuxer {
    constructor(options?: TransmuxerOptions);
    on(event: "data", listener: (segment: TransmuxedSegment) => void): void;
    on(
      event: "videoSegmentTimingInfo" | "audioSegmentTimingInfo",
      listener: (timing: SegmentTimingInfo) => void,
    ): void;
    on(event: "done", listener: () => void): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
    push(data: Uint8Array): void;
    flush(): void;
  }

  export interface MuxJsModule {
    mp4: {
      Transmuxer: typeof Transmuxer;
    };
  }

  const muxjs: MuxJsModule;
  export default muxjs;
}
