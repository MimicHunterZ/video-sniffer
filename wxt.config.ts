import { defineConfig } from "wxt";

export default defineConfig({
  srcDir: "src",
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "Video Sniffer",
    description:
      "嗅探当前网页直链视频与 HLS (m3u8) 流媒体，支持多清晰度选择、AES-128 解密与无损转封装 MP4 一键下载。",
    permissions: [
      "webRequest",
      "declarativeNetRequest",
      "downloads",
      "sidePanel",
      "tabs",
      "webNavigation",
      "storage",
      "scripting",
    ],
    host_permissions: ["<all_urls>"],
    icons: {
      16: "icons/icon16.png",
      48: "icons/icon48.png",
      128: "icons/icon128.png",
    },
    action: {
      default_title: "Video Sniffer - 打开视频嗅探侧边栏",
      default_icon: {
        16: "icons/icon16.png",
        48: "icons/icon48.png",
        128: "icons/icon128.png",
      },
    },
  },
});
