import { expect, it } from "vitest";
import { isExpectedAssetFileName, resolveLibreAssetTarget } from "../src/main/libreUpdate/releaseAssets.js";

it("Windows x64 命中实测存在的资产名与直链", () => {
  const target = resolveLibreAssetTarget({
    version: "4.0.0",
    tagName: "v4.0.0",
    platform: "win32",
    arch: "x64",
  });
  expect(target).toEqual({
    fileName: "ZCode-Libre-4.0.0-win-x64.exe",
    downloadUrl:
      "https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v4.0.0/ZCode-Libre-4.0.0-win-x64.exe",
  });
});

it("macOS 取 zip 而非 dmg：Squirrel.Mac 只认 zip", () => {
  expect(
    resolveLibreAssetTarget({ version: "4.0.0", tagName: "v4.0.0", platform: "darwin", arch: "arm64" })?.fileName,
  ).toBe("ZCode-Libre-4.0.0-mac-arm64.zip");
});

it.each([
  ["deb", "ZCode-Libre-4.0.0-linux-amd64.deb"],
  ["rpm", "ZCode-Libre-4.0.0-linux-x86_64.rpm"],
] as const)("Linux x64 按当前 updater 的包格式取名：%s", (linuxFormat, fileName) => {
  expect(
    resolveLibreAssetTarget({ version: "4.0.0", tagName: "v4.0.0", platform: "linux", arch: "x64", linuxFormat })
      ?.fileName,
  ).toBe(fileName);
});

it("Linux arm64 用 arm64 / aarch64", () => {
  expect(
    resolveLibreAssetTarget({
      version: "4.0.0",
      tagName: "v4.0.0",
      platform: "linux",
      arch: "arm64",
      linuxFormat: "deb",
    })?.fileName,
  ).toBe("ZCode-Libre-4.0.0-linux-arm64.deb");
  expect(
    resolveLibreAssetTarget({
      version: "4.0.0",
      tagName: "v4.0.0",
      platform: "linux",
      arch: "arm64",
      linuxFormat: "rpm",
    })?.fileName,
  ).toBe("ZCode-Libre-4.0.0-linux-aarch64.rpm");
});

it("Linux 未指明包格式时返回 null，避免跨安装格式更新", () => {
  expect(
    resolveLibreAssetTarget({ version: "4.0.0", tagName: "v4.0.0", platform: "linux", arch: "x64" }),
  ).toBeNull();
});

it.each([
  ["win32", "ia32"],
  ["linux", "arm"],
  ["freebsd", "x64"],
] as const)("不支持的平台/架构回落只检测：%s-%s", (platform, arch) => {
  expect(
    resolveLibreAssetTarget({ version: "4.0.0", tagName: "v4.0.0", platform: platform as NodeJS.Platform, arch }),
  ).toBeNull();
});

it("版本或 tag 为空时不构造下载入口", () => {
  expect(resolveLibreAssetTarget({ version: "", tagName: "v4.0.0", platform: "win32", arch: "x64" })).toBeNull();
  expect(resolveLibreAssetTarget({ version: "4.0.0", tagName: "", platform: "win32", arch: "x64" })).toBeNull();
});

it("官方 ZCode 的同形状文件名不会通过校验", () => {
  expect(isExpectedAssetFileName("ZCode-4.0.0-win-x64.exe", "4.0.0")).toBe(false);
  expect(isExpectedAssetFileName("ZCode-Libre-4.0.0-win-x64.exe", "4.0.0")).toBe(true);
});

it("四段版本不会冒充三段版本：4.0.0.1 不等于 4.0.0", () => {
  // UPSTREAM.md 记录过四段版本被 semver.coerce 截断导致「永远已最新」的事故。
  expect(isExpectedAssetFileName("ZCode-Libre-4.0.0.1-win-x64.exe", "4.0.0")).toBe(false);
  expect(isExpectedAssetFileName("ZCode-Libre-4.0.0-win-x64.exe", "4.0.0.1")).toBe(false);
});

it("跨平台/跨版本的文件名都不通过", () => {
  expect(isExpectedAssetFileName("ZCode-Libre-3.18.4-win-x64.exe", "4.0.0")).toBe(false);
  expect(isExpectedAssetFileName("ZCode-Libre-4.0.0-mac-arm64.zip", "4.0.0")).toBe(true);
  expect(isExpectedAssetFileName("ZCode-Libre-4.0.0-win-x64.exe/../../evil", "4.0.0")).toBe(false);
});
