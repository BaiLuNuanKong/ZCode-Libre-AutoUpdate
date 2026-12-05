/**
 * 自有 Release 的 electron-updater Provider：只消费本仓库 GitHub Release 的既有资产。
 *
 * 为什么不自己写下载器：electron-updater 的下载/校验/缓存/NSIS 交接是踩过大量现场坑的
 * 代码（进程未退净、rename EBUSY 重试、取消后的迟到错误、半更新恢复）。重写这些的风险
 * 远高于换掉「更新信息从哪来」这一层。所以这里只替换 Provider，传输与安装仍走原链路。
 *
 * 三条硬约束：
 * 1. 版本发现走 releases.atom，不碰 api.github.com —— 匿名配额 60 次/小时/IP，
 *    且 304 条件请求同样扣配额，后台轮询很容易把整条链路饿死。
 * 2. 完整性来自同一个 Release 的 checksums.txt（sha256），填进 files[].sha2；
 *    electron-updater 在下载流里按 sha256/hex 逐字节校验（httpExecutor 的 DigestTransform）。
 * 3. 绝不设 sha512：本仓库不发布 sha512，编一个假值会让 DigestTransform 拿它当期望值，
 *    每次下载都以 ERR_CHECKSUM_MISMATCH 失败。留空即「按 sha2 校验」。
 */

import type { UpdateFileInfo, UpdateInfo } from "builder-util-runtime";
import { Provider } from "electron-updater";
import type { AppUpdater, Logger, ResolvedUpdateFileInfo } from "electron-updater";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider.js";

import { lookupSha256, parseChecksumsManifest } from "./checksumsManifest.js";
import { resolveLibreAssetTarget } from "./releaseAssets.js";
import { parseLatestReleaseAtom, releaseNotesHtmlToText } from "./releaseSource.js";
import { checkLibreAssetUrl, checkUpdateUrl, LIBRE_RELEASE_BASE } from "./urlPolicy.js";
import type { Sha256UpdateFileInfo } from "./sha256FileInfo.js";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const MAX_MANIFEST_BYTES = 64 * 1024;

export interface LibreReleaseProviderOptions {
  readonly provider: "custom";
  readonly updateProvider: unknown;
  /** 当前平台/架构，注入以便测试覆盖 */
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  /** Linux 上的实际包格式，由 updater 实例决定，避免跨安装格式更新 */
  readonly linuxFormat?: "deb" | "rpm" | "appimage";
  readonly fetchImpl?: typeof fetch;
}

export class LibreReleaseProvider extends Provider<UpdateInfo> {
  private readonly options: LibreReleaseProviderOptions;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(
    options: LibreReleaseProviderOptions,
    updater: AppUpdater,
    runtimeOptions: ProviderRuntimeOptions,
  ) {
    super(runtimeOptions);
    this.options = options;
    this.logger = updater.logger ?? console;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  // 本仓库资产直链会 302 到带签名的 CDN 地址，多段 Range 在那边不可靠。
  override get isUseMultipleRangeRequest(): boolean {
    return false;
  }

  override async getLatestVersion(): Promise<UpdateInfo> {
    const atom = await this.fetchText(`${LIBRE_RELEASE_BASE}.atom`);
    const entry = parseLatestReleaseAtom(atom);
    if (!entry) {
      throw new Error("Libre release feed contains no usable release entry");
    }

    const target = resolveLibreAssetTarget({
      version: entry.version,
      tagName: entry.tagName,
      platform: this.options.platform ?? process.platform,
      arch: this.options.arch ?? process.arch,
      ...(this.options.linuxFormat ? { linuxFormat: this.options.linuxFormat } : {}),
    });
    if (!target) {
      // 平台/架构没有对应产物：明确失败，让上层回落到「只检测 + 前往下载」。
      throw new Error(
        `Libre release ${entry.tagName} has no asset for ${this.options.platform ?? process.platform}-${this.options.arch ?? process.arch}`,
      );
    }

    const manifestText = await this.fetchText(
      `${LIBRE_RELEASE_BASE}/download/${entry.tagName}/checksums.txt`,
    );
    const manifest = parseChecksumsManifest(manifestText);
    const sha256 = lookupSha256(manifest, target.fileName);
    if (!sha256) {
      // 拿不到校验和就不下载。宁可这次不更新，也不装一个无法核验的包。
      throw new Error(
        `Libre release ${entry.tagName} checksums.txt has no entry for ${target.fileName}`,
      );
    }

    const assetUrl = checkLibreAssetUrl(target.downloadUrl, entry.tagName, target.fileName);
    if (!assetUrl.ok) {
      throw new Error(`Libre release asset URL rejected: ${assetUrl.reason}`);
    }

    this.logger.info(
      `[libre-update] release ${entry.tagName} asset=${target.fileName} sha256=${sha256.slice(0, 12)}…`,
    );

    const notesText = releaseNotesHtmlToText(entry.releaseNotesHtml);
    // sha512 必须缺席而不是空串：httpExecutor 用 `!= null` 判断是否启用 sha512 校验，
    // 空串会被当成「期望值为空」从而必然校验失败。
    const file: Sha256UpdateFileInfo = {
      url: target.downloadUrl,
      sha2: sha256,
    };

    return {
      version: entry.version,
      files: [file as unknown as UpdateFileInfo],
      releaseDate: entry.publishedAt ?? new Date().toISOString(),
      ...(notesText ? { releaseNotes: notesText } : {}),
    } as UpdateInfo;
  }

  /**
   * 资产 URL 已是绝对地址（GitHub 会 302 到带签名的 CDN），不需要再拼 baseUrl。
   * 这里只做一次 URL 策略复核：Provider 的产出会在下载与安装两处被复用，
   * 在解析边界再挡一次，避免下游拿到未经白名单校验的地址。
   */
  override resolveFiles(updateInfo: UpdateInfo): ResolvedUpdateFileInfo[] {
    return updateInfo.files.map((info) => {
      const decision = checkUpdateUrl(info.url);
      if (!decision.ok) {
        throw new Error(`Libre release asset URL rejected: ${decision.reason}`);
      }
      return { url: decision.url, info };
    });
  }

  /**
   * 逐跳校验重定向：fetch 默认自动跟随，会把白名单校验绕过。
   * 这里手动跟随并对每一跳重新跑 URL 策略，最多 MAX_REDIRECTS 跳。
   */
  private async fetchText(initialUrl: string): Promise<string> {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const decision = checkUpdateUrl(currentUrl);
      if (!decision.ok) {
        throw new Error(`Libre update request rejected: ${decision.reason}`);
      }
      const response = await this.fetchImpl(decision.url.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "User-Agent": "ZCode-Libre-Update-Check" },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Error(`Libre update redirect without location: ${response.status}`);
        }
        currentUrl = new URL(location, decision.url).toString();
        continue;
      }
      if (!response.ok) {
        throw new Error(`Libre update request failed: http-${response.status}`);
      }
      const text = await response.text();
      if (text.length > MAX_MANIFEST_BYTES && initialUrl.endsWith("checksums.txt")) {
        throw new Error("Libre checksums.txt is unexpectedly large");
      }
      return text;
    }
    throw new Error("Libre update request exceeded redirect limit");
  }
}
