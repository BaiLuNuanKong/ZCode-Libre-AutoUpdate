import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// ~/.zcode 与官方 ZCode 共用，测试必须打到临时目录，绝不能碰真实用户数据。
const homeDirMock = vi.hoisted(() => ({ value: "" }));
vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => homeDirMock.value };
});

const { getSharedDataDir, isOfficialZCodeRunning, snapshotSharedData } = await import(
  "../src/main/libreUpdate/sharedDataSafety.js"
);

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-libre-shared-"));
  homeDirMock.value = root;
  await mkdir(join(root, ".zcode"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** 造一个头部合法的假 SQLite 文件，user_version 写在偏移 96（大端 4 字节）。 */
async function writeFakeSqlite(userVersion: number): Promise<void> {
  const header = Buffer.alloc(100);
  header.write("SQLite format 3\0", 0, "ascii");
  header.writeUInt32BE(userVersion, 96);
  await writeFile(join(root, ".zcode", "tasks-index.sqlite"), header);
}

it("快照目录带来源与目标版本，便于人工判断该回滚到哪一版", async () => {
  await writeFile(join(root, ".zcode", "config.json"), '{"a":1}');
  const backupRoot = join(root, "cache", "shared-data-backup");

  const snapshot = await snapshotSharedData(backupRoot, "4.0.0", "4.1.0");

  expect(snapshot.backupDir).toBe(join(backupRoot, "4.0.0__to_4.1.0"));
  expect(snapshot.backedUp).toContain("config.json");
});

it("备份内容与原文件逐字节一致 —— 配置与凭据不可再生，不能只记文件名", async () => {
  const config = '{"modelProvider":"custom","apiKey":"keep-me"}';
  const credentials = '{"token":"secret"}';
  await writeFile(join(root, ".zcode", "config.json"), config);
  await writeFile(join(root, ".zcode", "credentials.json"), credentials);

  const snapshot = await snapshotSharedData(join(root, "cache"), "4.0.0", "4.1.0");

  expect(snapshot.backupDir).not.toBeNull();
  const backupDir = snapshot.backupDir as string;
  expect(await readFile(join(backupDir, "config.json"), "utf-8")).toBe(config);
  expect(await readFile(join(backupDir, "credentials.json"), "utf-8")).toBe(credentials);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  expect(hash(await readFile(join(backupDir, "credentials.json"), "utf-8"))).toBe(hash(credentials));
});

it("缺失的文件记进 skipped 而不是抛错：备份失败不该把一键更新卡死", async () => {
  const snapshot = await snapshotSharedData(join(root, "cache"), "4.0.0", "4.1.0");

  expect(snapshot.backupDir).not.toBeNull();
  expect(snapshot.backedUp).toEqual([]);
  expect(snapshot.skipped.map((item) => item.file)).toEqual(["config.json", "credentials.json"]);
  for (const item of snapshot.skipped) {
    expect(item.reason.length).toBeGreaterThan(0);
  }
});

it("manifest 记录 tasks-index 的 user_version：跨版本迁移后官方版读不了库时靠它判断", async () => {
  await writeFile(join(root, ".zcode", "config.json"), "{}");
  await writeFakeSqlite(42);

  const snapshot = await snapshotSharedData(join(root, "cache"), "4.0.0", "4.1.0");

  const manifest = JSON.parse(await readFile(join(snapshot.backupDir as string, "manifest.json"), "utf-8"));
  expect(manifest.tasksIndexUserVersion).toBe(42);
  expect(manifest.fromVersion).toBe("4.0.0");
  expect(manifest.toVersion).toBe("4.1.0");
  expect(manifest.sharedDataDir).toBe(join(root, ".zcode"));
});

it("库不存在时 user_version 记 null，不影响配置备份", async () => {
  await writeFile(join(root, ".zcode", "config.json"), "{}");

  const snapshot = await snapshotSharedData(join(root, "cache"), "4.0.0", "4.1.0");

  const manifest = JSON.parse(await readFile(join(snapshot.backupDir as string, "manifest.json"), "utf-8"));
  expect(manifest.tasksIndexUserVersion).toBeNull();
  expect(snapshot.backedUp).toContain("config.json");
});

it("头部不足 100 字节的残库按 null 处理，不读越界", async () => {
  await writeFile(join(root, ".zcode", "tasks-index.sqlite"), Buffer.alloc(16));

  const snapshot = await snapshotSharedData(join(root, "cache"), "4.0.0", "4.1.0");

  const manifest = JSON.parse(await readFile(join(snapshot.backupDir as string, "manifest.json"), "utf-8"));
  expect(manifest.tasksIndexUserVersion).toBeNull();
});

it("快照落在传入的备份根目录，绝不写回共用的 ~/.zcode", async () => {
  await writeFile(join(root, ".zcode", "config.json"), "{}");
  const backupRoot = join(root, "elsewhere");

  const snapshot = await snapshotSharedData(backupRoot, "4.0.0", "4.1.0");

  expect((snapshot.backupDir as string).startsWith(backupRoot)).toBe(true);
  expect((snapshot.backupDir as string).startsWith(getSharedDataDir())).toBe(false);
});

it("认出正在运行的官方 ZCode.exe", async () => {
  const csv = '"ZCode.exe","1234","Console","1","200,000 K"\n"explorer.exe","999","Console","1","10 K"';

  expect(await isOfficialZCodeRunning(async () => csv)).toBe(true);
});

it("不能把本分支的 ZCode-Libre.exe 误判成官方版", async () => {
  const csv = '"ZCode-Libre.exe","1234","Console","1","200,000 K"';

  expect(await isOfficialZCodeRunning(async () => csv)).toBe(false);
});

it("进程探测失败按「没在跑」处理：这是提示，不是安装准入条件", async () => {
  expect(
    await isOfficialZCodeRunning(async () => {
      throw new Error("tasklist unavailable");
    })
  ).toBe(false);
});
