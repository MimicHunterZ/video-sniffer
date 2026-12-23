declare module "mux.js" {
  export interface TransmuxedSegment {
    type: "video" | "audio" | "combined";
    initSegment: Uint8Array;
    data: Uint8Array;
  }

  export interface TransmuxerOptions {
    keepOriginalTimestamps?: boolean;
    remux?: boolean;
  }

  export class Transmuxer {
    constructor(options?: TransmuxerOptions);
    on(event: "data", listener: (segment: TransmuxedSegment) => void): void;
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
