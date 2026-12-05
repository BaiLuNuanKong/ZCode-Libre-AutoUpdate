import { expect, it } from "vitest";
import { lookupSha256, parseChecksumsManifest } from "../src/main/libreUpdate/checksumsManifest.js";

// 真实 v4.0.0 checksums.txt（1022 字节，11 行）的片段，格式为 `<64hex>  <文件名>`。
const REAL_MANIFEST = [
  "f097f657afc18633e600144fb6079098785c1e0f65fefde1892e4466ad94721b  ZCode-Libre-4.0.0-linux-aarch64.rpm",
  "2e7a6b600b4a2fcb9271b51278a478035b378afdc5494c84af207ba301ca5c57  ZCode-Libre-4.0.0-linux-amd64.deb",
  "9a91d188ac164560328219296fe6c5cd7ab28879f6a02b55debf384b12c89521  ZCode-Libre-4.0.0-win-x64.exe",
  "b91bd16722882a444b3d5c6f78b5d359acbf9493576013d76dec7a1cfdf1fa0e  ZCode-Libre-CLI-4.0.0.tar.gz",
  "935c0990899aa031ceda91eecc75286467a781ba3e7696474c9dfcb4b14740a1  install.sh",
].join("\n");

it("解析真实 Release 清单，按文件名精确取 sha256", () => {
  const manifest = parseChecksumsManifest(REAL_MANIFEST);
  expect(manifest.size).toBe(5);
  expect(lookupSha256(manifest, "ZCode-Libre-4.0.0-win-x64.exe")).toBe(
    "9a91d188ac164560328219296fe6c5cd7ab28879f6a02b55debf384b12c89521",
  );
});

it("CRLF、前后空白与 GNU 二进制模式的 * 标记都能解析", () => {
  const manifest = parseChecksumsManifest(
    `  ${"a".repeat(64)} *ZCode-Libre-4.0.0-win-x64.exe  \r\n\r\n${"b".repeat(64)}\tZCode-Libre-4.0.0-mac-arm64.zip\r\n`,
  );
  expect(lookupSha256(manifest, "ZCode-Libre-4.0.0-win-x64.exe")).toBe("a".repeat(64));
  expect(lookupSha256(manifest, "ZCode-Libre-4.0.0-mac-arm64.zip")).toBe("b".repeat(64));
});

it("文件名含空格时只按第一段切 hash，名字整体保留", () => {
  const manifest = parseChecksumsManifest(`${"c".repeat(64)}  ZCode Libre 4.0.0 win.exe`);
  expect(lookupSha256(manifest, "ZCode Libre 4.0.0 win.exe")).toBe("c".repeat(64));
});

it("大写 hex 归一化为小写，便于与 electron-updater 的 sha2 字段比对", () => {
  const manifest = parseChecksumsManifest(`${"AB".repeat(32)}  pkg.exe`);
  expect(lookupSha256(manifest, "pkg.exe")).toBe("ab".repeat(32));
});

it("脏行被跳过而不是当成校验和：长度不足、非 hex、缺文件名、注释行", () => {
  const manifest = parseChecksumsManifest(
    [
      "# comment",
      `${"a".repeat(63)}  short.exe`,
      `${"z".repeat(64)}  nonhex.exe`,
      "d".repeat(64),
      `${"e".repeat(64)}   `,
    ].join("\n"),
  );
  expect(manifest.size).toBe(0);
});

it("缺失或非法条目返回 null，调用方据此拒绝安装而非回落无校验", () => {
  const manifest = parseChecksumsManifest(REAL_MANIFEST);
  expect(lookupSha256(manifest, "ZCode-4.0.0-win-x64.exe")).toBeNull();
  expect(lookupSha256(manifest, "ZCode-Libre-4.0.0-win-x64.exe.bak")).toBeNull();
});

it("同名文件重复出现时以最后一条为准", () => {
  const manifest = parseChecksumsManifest(`${"1".repeat(64)}  pkg.exe\n${"2".repeat(64)}  pkg.exe`);
  expect(lookupSha256(manifest, "pkg.exe")).toBe("2".repeat(64));
});
