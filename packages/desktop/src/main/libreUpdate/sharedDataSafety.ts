/**
 * 安装前的共享数据保护。
 *
 * 为什么需要：`~/.zcode` 由本分支与官方 ZCode **共用**（实测 556MB，含 config.json /
 * tasks-index.sqlite / credentials.json）。上游 README 明确"谁先升级谁迁移共享存储"，
 * 所以本分支第一次应用内升级会改变共存官方版的可见状态。这条风险不能靠"提醒用户"了事。
 *
 * 这里只做两件不改变安装语义的事：
 *   1. 把关键配置与数据库 schema 版本快照到更新缓存目录，出问题时能人工回滚；
 *   2. 检测官方版进程是否在跑，让上层能提示用户先关掉。
 *
 * 刻意不做整目录 556MB 拷贝：那会让"一键更新"多花几分钟并吃掉一倍磁盘，
 * 而真正不可再生的是配置与凭据，不是缓存与会话历史。
 */
import { copyFile, mkdir, open, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface SharedDataSnapshot {
  /** 快照目录；失败时为 null。 */
  readonly backupDir: string | null;
  /** 已备份的文件名。 */
  readonly backedUp: readonly string[];
  /** 无法读取的文件及原因，不阻断安装但要让用户知情。 */
  readonly skipped: ReadonlyArray<{ file: string; reason: string }>;
}

/** 不可再生、且体积小到不会拖慢更新的文件。 */
const CRITICAL_FILES = ["config.json", "credentials.json"] as const;

/**
 * 读 SQLite 头部的 user_version（偏移 96 起 4 字节，大端）。
 * 库不存在或读失败返回 null —— 这是诊断信息，缺失不该阻断备份。
 */
async function readSqliteUserVersion(dbPath: string): Promise<number | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(dbPath, "r");
    const header = Buffer.alloc(100);
    const { bytesRead } = await handle.read(header, 0, 100, 0);
    return bytesRead >= 100 ? header.readUInt32BE(96) : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function getSharedDataDir(): string {
  return join(homedir(), ".zcode");
}

/**
 * 快照共享配置。任何失败都只记录、不抛出 —— 备份失败不应该把用户的更新卡死，
 * 但必须如实反映在返回值里，让上层决定是否提示。
 */
export async function snapshotSharedData(
  backupRoot: string,
  fromVersion: string,
  toVersion: string
): Promise<SharedDataSnapshot> {
  const backupDir = join(backupRoot, `${fromVersion}__to_${toVersion}`);
  const backedUp: string[] = [];
  const skipped: Array<{ file: string; reason: string }> = [];

  try {
    await mkdir(backupDir, { recursive: true });
  } catch (error) {
    return {
      backupDir: null,
      backedUp,
      skipped: [
        { file: "*", reason: error instanceof Error ? error.message : String(error) },
      ],
    };
  }

  const sharedDir = getSharedDataDir();
  for (const file of CRITICAL_FILES) {
    try {
      await copyFile(join(sharedDir, file), join(backupDir, file));
      backedUp.push(file);
    } catch (error) {
      skipped.push({
        file,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 记录 schema 版本：跨版本迁移后如果官方版读不了库，这个数字是判断依据。
  try {
    const dbPath = join(sharedDir, "tasks-index.sqlite");
    // 只读头部 100 字节。整库 readFile 会把几百 MB 读进内存，只为取 4 个字节。
    const userVersion = await readSqliteUserVersion(dbPath);
    await writeFile(
      join(backupDir, "manifest.json"),
      JSON.stringify(
        {
          fromVersion,
          toVersion,
          snapshotAt: new Date().toISOString(),
          sharedDataDir: sharedDir,
          backedUp,
          skipped,
          tasksIndexUserVersion: userVersion,
        },
        null,
        2
      ),
      "utf-8"
    );
  } catch (error) {
    skipped.push({
      file: "manifest.json",
      reason: error instanceof Error ? error.message : String(error),
    });
  }

  return { backupDir, backedUp, skipped };
}

/**
 * 官方版 ZCode 是否正在运行。
 *
 * 只在 Windows 上检测：两个客户端共存并共享 `~/.zcode` 的场景实测出现在 Windows。
 * 检测失败一律按"没在跑"处理 —— 这是个提示，不是准入条件，不能因为查不到进程就拒绝更新。
 */
export async function isOfficialZCodeRunning(
  probe: () => Promise<string>
): Promise<boolean> {
  try {
    const output = await probe();
    // 官方产品名是 ZCode.exe；本分支是 ZCode-Libre.exe，用边界避免误判自己。
    return /(^|[\s",])ZCode\.exe([\s",]|$)/im.test(output);
  } catch {
    return false;
  }
}
