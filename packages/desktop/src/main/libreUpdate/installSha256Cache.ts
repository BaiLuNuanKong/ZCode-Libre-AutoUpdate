import type { AppUpdater } from "electron-updater";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";

import { logger } from "../logger.js";
import { Sha256DownloadCache } from "./sha256DownloadCache.js";

/**
 * 把 live updater 的下载缓存换成 sha256 版本。
 *
 * 为什么需要这一步：本仓库 Release 只有 sha256（`checksums.txt`），没有 sha512。
 * 上游 `DownloadedUpdateHelper.getValidCachedUpdateFile()` 只按 sha512 校验缓存，
 * 于是每次应用启动都会判定已下好的安装包失效、清掉 pending 目录并重新下载整包
 * （Windows x64 实测 216,809,713 字节）。换成 `Sha256DownloadCache` 后跨重启可复用。
 *
 * 实现上刻意「先让上游建好、再原地换类」：缓存目录的解析规则
 * （`app-update.yml` 的 `updaterCacheDirName`，缺失时回落 app.name）留在上游，
 * 这里只接管校验逻辑，避免把目录规则复制一份、日后与上游走偏。
 *
 * `getOrCreateDownloadHelper` / `downloadedUpdateHelper` 在 .d.ts 里是 private/protected，
 * 但都是运行期真实存在的成员（`AppUpdater.js:542`、`AppUpdater.d.ts:100`），
 * 因此这里用一处窄 cast 访问，而不是 fork 整个 electron-updater。
 */
interface UpdaterCacheSeam {
  getOrCreateDownloadHelper(): Promise<DownloadedUpdateHelper>;
  downloadedUpdateHelper: DownloadedUpdateHelper | null;
}

export async function installSha256DownloadCache(updater: AppUpdater): Promise<boolean> {
  const seam = updater as unknown as UpdaterCacheSeam;

  let helper: DownloadedUpdateHelper;
  try {
    helper = await seam.getOrCreateDownloadHelper();
  } catch (error) {
    // 开发态没有 app-update.yml，读配置会失败。此时本就不会走应用内下载，
    // 记一条日志即可，不能让它打断 initAutoUpdater。
    logger.info("[libre-update] sha256 download cache not installed:", error);
    return false;
  }

  if (helper instanceof Sha256DownloadCache) {
    return true;
  }

  seam.downloadedUpdateHelper = new Sha256DownloadCache(helper.cacheDir);
  logger.info(`[libre-update] sha256 download cache installed: ${helper.cacheDir}`);
  return true;
}

/**
 * 取本分支的更新缓存目录，供安装前的共享数据快照落盘。
 *
 * 刻意放在更新缓存目录而不是 `~/.zcode`：后者与官方 ZCode 共用，
 * 往里写备份等于用本分支的升级动作去改官方版能看到的状态，正是要避免的事。
 * 开发态读不到 app-update.yml 时返回 null，由调用方跳过快照。
 */
export async function resolveLibreUpdateCacheDir(updater: AppUpdater): Promise<string | null> {
  const seam = updater as unknown as UpdaterCacheSeam;
  try {
    const helper = await seam.getOrCreateDownloadHelper();
    return helper.cacheDir;
  } catch {
    return null;
  }
}
