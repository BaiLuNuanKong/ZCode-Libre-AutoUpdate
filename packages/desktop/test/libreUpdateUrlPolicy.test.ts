import { expect, it } from "vitest";
import { checkLibreAssetUrl, checkUpdateUrl } from "../src/main/libreUpdate/urlPolicy.js";

it.each([
  "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/latest",
  "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v4.0.0/checksums.txt",
  // 实测资产直链 302 到这个 host（带时效签名），必须放行否则下载整条断掉。
  "https://release-assets.githubusercontent.com/github-production-release-asset/1384468088/abc?sig=x",
  "https://objects.githubusercontent.com/github-production-release-asset/1384468088/abc",
])("放行 GitHub 自有更新用到的 host：%s", (url) => {
  expect(checkUpdateUrl(url).ok).toBe(true);
});

it.each([
  ["http://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/latest", "forbidden-protocol"],
  ["https://zcode.z.ai/api/v1/releases/electron/manifest", "forbidden-host"],
  ["https://api.github.com/repos/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/latest", "forbidden-host"],
  ["https://codeload.github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/tar.gz/refs/heads/main", "forbidden-host"],
  ["https://evil.com/pkg.exe", "forbidden-host"],
  ["https://github.com.evil.com/pkg.exe", "forbidden-host"],
  ["http://localhost:8081/latest.yml", "forbidden-protocol"],
  ["https://localhost/latest.yml", "forbidden-address"],
  ["https://127.0.0.1/latest.yml", "forbidden-address"],
  ["https://10.0.0.5/latest.yml", "forbidden-address"],
  ["https://192.168.1.5/latest.yml", "forbidden-address"],
  ["https://169.254.169.254/latest.yml", "forbidden-address"],
  ["https://[::1]/latest.yml", "forbidden-address"],
  ["not a url", "invalid-url"],
])("拒绝厂商/占位/内网/非法入口：%s", (url, reasonPrefix) => {
  const decision = checkUpdateUrl(url);
  expect(decision.ok).toBe(false);
  if (!decision.ok) expect(decision.reason.startsWith(reasonPrefix)).toBe(true);
});

it("资产 URL 必须正好落在本仓库 releases/download/<tag>/<文件名>", () => {
  const ok = checkLibreAssetUrl(
    "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v4.0.0/ZCode-Libre-4.0.0-win-x64.exe",
    "v4.0.0",
    "ZCode-Libre-4.0.0-win-x64.exe",
  );
  expect(ok.ok).toBe(true);
});

it.each([
  // 官方仓库的同名形状：装回去就会覆盖本分支品牌与默认关闭设置。
  "https://github.com/zai-org/ZCode/releases/download/v4.0.0/ZCode-4.0.0-win-x64.exe",
  // 上游 Libre 仓库：本分支已改为只消费自己 fork 的 Release，装上游包会把自动更新功能本身覆盖掉。
  "https://github.com/wenyinos/ZCode-Libre/releases/download/v4.0.0/ZCode-Libre-4.0.0-win-x64.exe",
  // 本仓库但别的 tag：校验和来自另一个 Release，不能混用。
  "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v3.18.4/ZCode-Libre-4.0.0-win-x64.exe",
  // 本仓库本 tag 但别的文件名（官方产品名）。
  "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v4.0.0/ZCode-4.0.0-win-x64.exe",
  // 路径穿越 / 非 download 路径。
  "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/latest/download/pkg.exe",
])("资产路径不符一律拒绝：%s", (url) => {
  const decision = checkLibreAssetUrl(url, "v4.0.0", "ZCode-Libre-4.0.0-win-x64.exe");
  expect(decision.ok).toBe(false);
});
