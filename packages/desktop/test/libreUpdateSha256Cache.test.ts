import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ResolvedUpdateFileInfo, UpdateInfo } from "electron-updater";
import { afterEach, beforeEach, expect, it } from "vitest";

import { hashFileSha256, Sha256DownloadCache } from "../src/main/libreUpdate/sha256DownloadCache.js";

/**
 * 本仓库 Release 只发布 sha256，没有 sha512。上游 DownloadedUpdateHelper 的缓存
 * 复用只按 sha512 校验，直接用会让已下好的安装包每次启动都被判失效、整包重下。
 * 这里用真实临时文件覆盖跨重启复用、校验失败清理、以及 sha2 元数据落盘。
 */
const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

const PAYLOAD = Buffer.from("pretend this is a 216MB NSIS installer");
const SHA256 = createHash("sha256").update(PAYLOAD).digest("hex");
const VERSION = "4.0.0";
const FILE_NAME = "ZCode-Libre-4.0.0-win-x64.exe";

function updateInfo(): UpdateInfo {
  return {
    version: VERSION,
    files: [{ url: FILE_NAME, sha512: "" }],
    releaseDate: "2026-11-25T08:18:35Z",
  };
}

function fileInfo(sha2: string): ResolvedUpdateFileInfo {
  return {
    url: new URL(`https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/download/v4.0.0/${FILE_NAME}`),
    info: { url: FILE_NAME, sha2 } as unknown as ResolvedUpdateFileInfo["info"],
  };
}

let cacheRoot: string;

beforeEach(async () => {
  cacheRoot = await mkdtemp(join(tmpdir(), "zcode-libre-cache-"));
});

afterEach(async () => {
  await rm(cacheRoot, { recursive: true, force: true });
});

async function seedDownloadedInstaller(payload: Buffer = PAYLOAD): Promise<string> {
  const pending = join(cacheRoot, "pending");
  await mkdir(pending, { recursive: true });
  const file = join(pending, FILE_NAME);
  await writeFile(file, payload);
  return file;
}

async function readMeta(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(cacheRoot, "pending", "update-info.json"), "utf-8"));
}

it("流式 sha256 与直接计算一致（hex 小写）", async () => {
  const file = await seedDownloadedInstaller();
  expect(await hashFileSha256(file)).toBe(SHA256);
  expect(await hashFileSha256(file)).toMatch(/^[0-9a-f]{64}$/);
});

it("下载完成后按 sha2 落盘元数据，而不是上游的 sha512", async () => {
  const file = await seedDownloadedInstaller();
  const cache = new Sha256DownloadCache(cacheRoot);

  await cache.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);

  expect(await readMeta()).toEqual({
    fileName: FILE_NAME,
    sha2: SHA256,
    isAdminRightsRequired: false,
  });
});

it("跨重启复用：新实例只凭落盘 sha2 就能命中缓存，不重下整包", async () => {
  const file = await seedDownloadedInstaller();
  const writer = new Sha256DownloadCache(cacheRoot);
  await writer.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);

  // 新实例模拟应用重启：内存状态全空，只能读磁盘元数据。
  const reader = new Sha256DownloadCache(cacheRoot);
  const reuse = await reader.validateDownloadedPath(file, updateInfo(), fileInfo(SHA256), logger);

  expect(reuse).toBe(file);
});

it("同进程内重复下载请求直接复用，不再读盘重算 216MB 的 sha256", async () => {
  const file = await seedDownloadedInstaller();
  const cache = new Sha256DownloadCache(cacheRoot);
  await cache.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);

  expect(await cache.validateDownloadedPath(file, updateInfo(), fileInfo(SHA256), logger)).toBe(file);
});

it("缓存文件被改动后校验失败，清掉 pending 目录而不是拿去安装", async () => {
  const file = await seedDownloadedInstaller(Buffer.concat([PAYLOAD, Buffer.from("tampered")]));
  const writer = new Sha256DownloadCache(cacheRoot);
  await writer.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);

  const reader = new Sha256DownloadCache(cacheRoot);
  const reuse = await reader.validateDownloadedPath(file, updateInfo(), fileInfo(SHA256), logger);

  expect(reuse).toBeNull();
  await expect(readFile(file)).rejects.toThrow();
});

it("Release 换了新包（sha2 不同）时不复用旧缓存", async () => {
  const file = await seedDownloadedInstaller();
  const writer = new Sha256DownloadCache(cacheRoot);
  await writer.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);

  const reader = new Sha256DownloadCache(cacheRoot);
  const otherSha2 = createHash("sha256").update("a different release").digest("hex");
  const reuse = await reader.validateDownloadedPath(file, updateInfo(), fileInfo(otherSha2), logger);

  expect(reuse).toBeNull();
});

it("更新信息里没有 sha256 时拒绝复用，绝不放行未经校验的安装包", async () => {
  const file = await seedDownloadedInstaller();
  const cache = new Sha256DownloadCache(cacheRoot);
  await cache.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);

  const reader = new Sha256DownloadCache(cacheRoot);
  expect(await reader.validateDownloadedPath(file, updateInfo(), fileInfo(""), logger)).toBeNull();
});

it("元数据损坏时清缓存返回 null，而不是抛异常打断检查更新", async () => {
  const file = await seedDownloadedInstaller();
  await writeFile(join(cacheRoot, "pending", "update-info.json"), "{ not json");

  const cache = new Sha256DownloadCache(cacheRoot);
  expect(await cache.validateDownloadedPath(file, updateInfo(), fileInfo(SHA256), logger)).toBeNull();
});

it("没有元数据文件时静默返回 null（首次下载的正常路径）", async () => {
  const file = await seedDownloadedInstaller();
  const cache = new Sha256DownloadCache(cacheRoot);
  expect(await cache.validateDownloadedPath(file, updateInfo(), fileInfo(SHA256), logger)).toBeNull();
});

it("isSaveCache=false（缓存命中回写）不覆盖已落盘的 sha2 元数据", async () => {
  const file = await seedDownloadedInstaller();
  const writer = new Sha256DownloadCache(cacheRoot);
  await writer.setDownloadedFile(file, null, updateInfo(), fileInfo(SHA256), FILE_NAME, true);
  const before = await readMeta();

  const reader = new Sha256DownloadCache(cacheRoot);
  await reader.validateDownloadedPath(file, updateInfo(), fileInfo(SHA256), logger);

  expect(await readMeta()).toEqual(before);
});
