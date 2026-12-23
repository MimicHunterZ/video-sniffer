import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { extname, join, normalize } from "node:path";

const PORT = Number(process.env.FIXTURE_PORT ?? 4173);
const HOST = "127.0.0.1";
const ORIGIN = `http://${HOST}:${PORT}`;
const CACHE_DIR = join(process.cwd(), ".fixture-cache");

function ensureFixtures(): void {
  const readyMarker = join(CACHE_DIR, ".ready-v1");
  if (existsSync(readyMarker)) return;

  console.log("[fixture] 首次启动，正在使用 ffmpeg 生成测试视频流...");
  mkdirSync(join(CACHE_DIR, "media"), { recursive: true });
  mkdirSync(join(CACHE_DIR, "hls", "720p"), { recursive: true });
  mkdirSync(join(CACHE_DIR, "hls", "360p"), { recursive: true });
  mkdirSync(join(CACHE_DIR, "hls-aes"), { recursive: true });

  // 1. Direct MP4 (~4s, > 150KB so it passes default 100KB filter)
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=duration=5:size=640x360:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=523:duration=5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-b:v",
      "450k",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      join(CACHE_DIR, "media", "sample.mp4"),
    ],
    { stdio: "ignore" },
  );

  // 2. Multi-variant HLS (720p + 360p)
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=duration=6:size=1280x720:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=6",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "50",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-f",
      "hls",
      "-hls_time",
      "2",
      "-hls_list_size",
      "0",
      "-hls_segment_filename",
      join(CACHE_DIR, "hls", "720p", "seg_%03d.ts"),
      join(CACHE_DIR, "hls", "720p", "index.m3u8"),
    ],
    { stdio: "ignore" },
  );

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=duration=6:size=640x360:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=6",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "50",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-f",
      "hls",
      "-hls_time",
      "2",
      "-hls_list_size",
      "0",
      "-hls_segment_filename",
      join(CACHE_DIR, "hls", "360p", "seg_%03d.ts"),
      join(CACHE_DIR, "hls", "360p", "index.m3u8"),
    ],
    { stdio: "ignore" },
  );

  writeFileSync(
    join(CACHE_DIR, "hls", "master.m3u8"),
    [
      "#EXTM3U",
      '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
      "720p/index.m3u8",
      '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"',
      "360p/index.m3u8",
      "",
    ].join("\n"),
  );

  // 3. AES-128 encrypted HLS
  const keyBytes = randomBytes(16);
  const keyFile = join(CACHE_DIR, "hls-aes", "enc.key");
  const keyInfoFile = join(CACHE_DIR, "hls-aes", "key.info");
  writeFileSync(keyFile, keyBytes);
  writeFileSync(
    keyInfoFile,
    `enc.key\n${keyFile}\n00000000000000000000000000000001\n`,
  );

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=duration=6:size=640x360:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=660:duration=6",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "50",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-f",
      "hls",
      "-hls_time",
      "2",
      "-hls_list_size",
      "0",
      "-hls_key_info_file",
      keyInfoFile,
      "-hls_segment_filename",
      join(CACHE_DIR, "hls-aes", "seg_%03d.ts"),
      join(CACHE_DIR, "hls-aes", "playlist.m3u8"),
    ],
    { stdio: "ignore" },
  );

  writeFileSync(readyMarker, new Date().toISOString());
  console.log("[fixture] 测试视频流生成完成。");
}

const MIME_MAP: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".key": "application/octet-stream",
};

function serveFileWithRange(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
): void {
  if (!existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }

  const stat = statSync(filePath);
  const contentType = MIME_MAP[extname(filePath)] ?? "application/octet-stream";
  const rangeHeader = req.headers.range;

  if (rangeHeader) {
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    if (match?.[1]) {
      const start = Number(match[1]);
      const end = match[2]
        ? Math.min(Number(match[2]), stat.size - 1)
        : stat.size - 1;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": contentType,
      });
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Content-Type": contentType,
  });
  createReadStream(filePath).pipe(res);
}

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>Video Sniffer 本地验收测试页</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 820px; margin: 32px auto; padding: 0 20px; line-height: 1.6; color: #0f172a; }
    h1 { font-size: 22px; }
    .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 16px; margin-bottom: 16px; background: #f8fafc; }
    video { width: 100%; max-width: 480px; border-radius: 8px; background: #000; display: block; margin-top: 8px; }
    button { padding: 7px 14px; border-radius: 6px; border: none; background: #2563eb; color: #fff; cursor: pointer; margin-right: 8px; }
    button:hover { background: #1d4ed8; }
    pre { background: #e2e8f0; padding: 8px 10px; border-radius: 6px; font-size: 12px; overflow-x: auto; }
  </style>
</head>
<body>
  <h1>Video Sniffer 本地验收测试页</h1>
  <p>点击浏览器工具栏的 <strong>Video Sniffer</strong> 图标打开侧边栏，再点击下方测试按钮触发不同类型视频请求进行验收。</p>

  <div class="card">
    <h2>1. 直链 MP4（支持 206 Range）</h2>
    <video controls preload="metadata" src="/media/sample.mp4"></video>
  </div>

  <div class="card">
    <h2>2. Referer 防盗链保护的直链 MP4</h2>
    <p>服务端校验 <code>Referer</code> 必须来自本页，否则返回 403。</p>
    <button id="btn-protected">触发加载防盗链 MP4</button>
    <span id="status-protected"></span>
  </div>

  <div class="card">
    <h2>3. 多清晰度 HLS (Master m3u8: 720p + 360p)</h2>
    <button id="btn-hls">加载多清晰度 HLS</button>
    <span id="status-hls"></span>
  </div>

  <div class="card">
    <h2>4. AES-128 加密 + Referer 校验 HLS</h2>
    <p>拉取 <code>enc.key</code> 与分片均要求本页 <code>Referer</code>，验证插件解密与 MP4 转封装。</p>
    <button id="btn-aes">加载 AES-128 HLS</button>
    <span id="status-aes"></span>
  </div>

  <div class="card">
    <h2>5. 直播流模拟（无 #EXT-X-ENDLIST）</h2>
    <button id="btn-live">加载直播流 m3u8</button>
    <span id="status-live"></span>
  </div>

  <script>
    async function trigger(url, statusId) {
      const el = document.getElementById(statusId);
      el.textContent = "请求中...";
      try {
        const res = await fetch(url);
        el.textContent = res.ok ? "已触发 (HTTP " + res.status + ")，请查看侧边栏" : "HTTP " + res.status;
      } catch (e) {
        el.textContent = "请求失败: " + e.message;
      }
    }

    document.getElementById("btn-protected").onclick = () => trigger("/protected/guarded.mp4", "status-protected");
    document.getElementById("btn-hls").onclick = () => trigger("/hls/master.m3u8", "status-hls");
    document.getElementById("btn-aes").onclick = () => trigger("/hls-aes/playlist.m3u8", "status-aes");
    document.getElementById("btn-live").onclick = () => trigger("/hls-live/live.m3u8", "status-live");
  </script>
</body>
</html>`;

ensureFixtures();

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", ORIGIN);
  const pathname = url.pathname;

  if (pathname === "/" || pathname === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(INDEX_HTML);
    return;
  }

  // Referer-protected direct MP4
  if (pathname === "/protected/guarded.mp4") {
    const referer = req.headers.referer ?? "";
    if (!referer.startsWith(`${ORIGIN}/`)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("403 Forbidden: Missing valid Referer");
      return;
    }
    serveFileWithRange(req, res, join(CACHE_DIR, "media", "sample.mp4"));
    return;
  }

  // Simulated live stream (no #EXT-X-ENDLIST)
  if (pathname === "/hls-live/live.m3u8") {
    res.writeHead(200, {
      "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
    });
    res.end(
      [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-TARGETDURATION:2",
        "#EXT-X-MEDIA-SEQUENCE:100",
        "#EXTINF:2.0,",
        "/hls/360p/seg_000.ts",
        "#EXTINF:2.0,",
        "/hls/360p/seg_001.ts",
        "",
      ].join("\n"),
    );
    return;
  }

  // Referer check on AES key and segments
  if (pathname.startsWith("/hls-aes/")) {
    const referer = req.headers.referer ?? "";
    if (!referer.startsWith(`${ORIGIN}/`)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("403 Forbidden: Missing valid Referer for AES HLS");
      return;
    }
  }

  // Static fixture files under CACHE_DIR
  const safePath = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  const fullPath = join(CACHE_DIR, safePath);
  if (!fullPath.startsWith(CACHE_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  serveFileWithRange(req, res, fullPath);
});

server.listen(PORT, HOST, () => {
  console.log(`\n[Video Sniffer 测试页已启动] ${ORIGIN}/\n`);
  console.log("按 Ctrl+C 停止服务。");
});
