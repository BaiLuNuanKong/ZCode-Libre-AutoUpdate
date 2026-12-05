/**
 * 让 electron-updater 的「跨重启缓存复用」认 sha256。
 *
 * 为什么需要这个文件：本分支的 Release 只发布 checksums.txt（sha256），没有
 * latest.yml，也就没有 sha512。下载期的逐字节校验可以走 files[].sha2
 * （httpExecutor 在 sha512 为空时回落到 sha256/hex），这条路是通的。
 *
 * 但缓存复用那条路不通：DownloadedUpdateHelper.getValidCachedUpdateFile() 只比
 * sha512 —— 先比 update-info.json 里记的值，再对文件重算 sha512。我们两边都是
 * undefined，第一次比较 `undefined !== undefined` 为 false 侥幸通过，第二次
 * `undefined !== <真实 sha512>` 必然不等，于是每次启动都判定缓存失效、清目录、
 * 重下整包。对 216MB 的 Windows 安装包来说，等于「每次重启都重下一遍」。
 *
 * 这里只覆写缓存校验，不碰下载、不碰安装：下载仍由 electron-updater 的
 * executeDownload 完成，安装仍走原生 quitAndInstall。
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { UpdateInfo } from "builder-util-runtime";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";
import type { Logger, ResolvedUpdateFileInfo } from "electron-updater";
import { readSha256 } from "./sha256FileInfo.js";

/** 缓存元数据。沿用上游文件名 update-info.json，但校验字段换成 sha2。 */
interface Sha256CachedUpdateInfo {
  fileName: string;
  sha2: string;
  isAdminRightsRequired: boolean;
}

/** 流式算 sha256（hex）。1MiB 块，和上游 hashFile 的取法一致，避免大包读爆内存。 */
export function hashFileSha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    hash.on("error", reject).setEncoding("hex");
    createReadStream(file, { highWaterMark: 1024 * 1024 })
      .on("error", reject)
      .on("end", () => {
        hash.end();
        resolve(hash.read() as string);
      })
      .pipe(hash, { end: false });
  });
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export class Sha256DownloadCache extends DownloadedUpdateHelper {
  constructor(cacheDir: string) {
    super(cacheDir);
  }

  private get updateInfoFile(): string {
    return join(this.cacheDirForPendingUpdate, "update-info.json");
  }

  private async cleanPending(): Promise<void> {
    // 和上游一样：清理失败不能影响主流程，最坏结果是下次重下。
    await rm(this.cacheDirForPendingUpdate, { recursive: true, force: true }).catch(() => {});
  }

  override async validateDownloadedPath(
    updateFile: string,
    updateInfo: UpdateInfo,
    fileInfo: ResolvedUpdateFileInfo,
    logger: Logger,
  ): Promise<string | null> {
    const expectedSha2 = readSha256(fileInfo.info);
    if (!isSha256Hex(expectedSha2)) {
      // 没有可比对的校验和就不复用缓存。宁可重下，也不要把来源不明的包当成本次更新。
      logger.warn("libre update cache: no sha256 in update info, skip cache reuse");
      return null;
    }

    // 本次进程内已经下载并校验过：只确认文件还在，不重算 216MB 的哈希，也不读磁盘元数据。
    if (this.file === updateFile && this.downloadedFileInfo != null) {
      return (await fileExists(updateFile)) ? updateFile : null;
    }

    const cached = await this.readCachedInfo(logger);
    if (cached == null) {
      return null;
    }
    if (cached.sha2 !== expectedSha2) {
      logger.info(
        `libre update cache: sha256 differs from the latest release, re-download required (cached=${cached.sha2}, expected=${expectedSha2})`,
      );
      await this.cleanPending();
      return null;
    }
    const cachedFile = join(this.cacheDirForPendingUpdate, cached.fileName);
    if (!(await fileExists(cachedFile))) {
      logger.info("libre update cache: cached installer is missing");
      return null;
    }
    const actual = await hashFileSha256(cachedFile).catch((error: unknown) => {
      logger.warn(`libre update cache: cannot hash cached installer: ${String(error)}`);
      return null;
    });
    if (actual !== expectedSha2) {
      logger.warn(
        `libre update cache: cached installer sha256 mismatch, re-download required (actual=${String(actual)}, expected=${expectedSha2})`,
      );
      await this.cleanPending();
      return null;
    }
    // 复用上游的内存态装配（file / packageFile / versionInfo / downloadedFileInfo），
    // isSaveCache=false：磁盘上的元数据已经是我们的格式，不要被上游覆写回 sha512。
    await super.setDownloadedFile(cachedFile, null, updateInfo, fileInfo, cached.fileName, false);
    logger.info(`libre update cache: reusing ${cachedFile}`);
    return cachedFile;
  }

  override async setDownloadedFile(
    downloadedFile: string,
    packageFile: string | null,
    versionInfo: UpdateInfo,
    fileInfo: ResolvedUpdateFileInfo,
    updateFileName: string,
    isSaveCache: boolean,
  ): Promise<void> {
    // 先让上游把内存态装好（install() 要读 downloadedFileInfo.isAdminRightsRequired）。
    await super.setDownloadedFile(
      downloadedFile,
      packageFile,
      versionInfo,
      fileInfo,
      updateFileName,
      false,
    );
    if (!isSaveCache) {
      return;
    }
    const sha2 = readSha256(fileInfo.info);
    if (!isSha256Hex(sha2)) {
      return;
    }
    const payload: Sha256CachedUpdateInfo = {
      fileName: updateFileName,
      sha2,
      isAdminRightsRequired: fileInfo.info.isAdminRightsRequired === true,
    };
    await mkdir(this.cacheDirForPendingUpdate, { recursive: true });
    await writeFile(this.updateInfoFile, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
  }

  private async readCachedInfo(logger: Logger): Promise<Sha256CachedUpdateInfo | null> {
    let raw: string;
    try {
      raw = await readFile(this.updateInfoFile, "utf-8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        logger.info(`libre update cache: cannot read update-info.json (${code ?? "unknown"})`);
        await this.cleanPending();
      }
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      logger.warn("libre update cache: update-info.json is corrupted, cleaning cache");
      await this.cleanPending();
      return null;
    }
    const record = parsed as Partial<Sha256CachedUpdateInfo> | null;
    if (
      record == null ||
      typeof record.fileName !== "string" ||
      record.fileName.length === 0 ||
      !isSha256Hex(record.sha2)
    ) {
      logger.warn("libre update cache: update-info.json has no usable fileName/sha2, cleaning cache");
      await this.cleanPending();
      return null;
    }
    return {
      fileName: record.fileName,
      sha2: record.sha2,
      isAdminRightsRequired: record.isAdminRightsRequired === true,
    };
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    const stats = await stat(file);
    return stats.isFile();
  } catch {
    return false;
  }
}
