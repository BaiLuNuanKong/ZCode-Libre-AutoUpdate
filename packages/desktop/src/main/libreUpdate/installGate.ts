// 自有 Release 更新的安装前闸门：用「同一 Release 的 checksums.txt sha256 + 文件名/版本双向匹配」
// 取代厂商的 Windows Authenticode 签名校验。
//
// 为什么必须替换而不是叠加：本分支的桌面产物没有代码签名（实测 Get-AuthenticodeSignature
// 返回 NotSigned，4.0.0 安装包的 PE 证书表 offset/size 均为 0）。上游那道
// verifyWindowsAuthenticodeSignature 闸在本分支上永远不可能通过，留着它等于一键更新永远装不上。
//
// 为什么 sha256 足够承担这个位置：Authenticode 证明的是「谁签的」，而这里要证明的是
// 「这个文件确实来自本仓库这次 Release，且没被中途换掉」。校验和取自同一 tag 的
// checksums.txt（GitHub 服务端生成），配合文件名精确匹配，能挡住把官方 ZCode 装回本分支
// 这一类最要紧的攻击面；它挡不住「仓库本身被攻破」，那需要签名，属于本分支尚未具备的能力，
// 已在设计文档的威胁模型里明确记为剩余风险。
//
// 失败路径的硬约束：闸门失败必须回到「可重试」状态，绝不能走 recoverFromFailedUpdateInstall()。
// 那条路径会 app.relaunch()，而签名闸在本分支上是确定性失败 —— 两者相加就是无限重启循环。

import { stat } from "node:fs/promises";
import { basename } from "node:path";

import { hashFileSha256 } from "./sha256DownloadCache.js";
import { isExpectedAssetFileName } from "./releaseAssets.js";

export interface LibreInstallerExpectation {
  /** 本次更新目标版本，例如 4.0.0。 */
  readonly version: string;
  /** 期望的资产文件名，例如 ZCode-Libre-4.0.0-win-x64.exe。 */
  readonly fileName: string;
  /** 同一 Release checksums.txt 里该文件的 sha256（64 位小写 hex）。 */
  readonly sha256: string;
  /** 期望字节数；GitHub 资产元数据缺失时可为 undefined。 */
  readonly size?: number;
}

/**
 * 校验待安装的安装包。返回 null 表示通过，返回字符串表示失败原因（供 UI 展示与日志）。
 *
 * 刻意不抛异常：调用方要把失败当成「这次装不了，但更新入口还在」，而不是致命错误。
 */
export async function verifyLibreUpdateInstaller(
  installerPath: string,
  expectation: LibreInstallerExpectation,
): Promise<string | null> {
  if (!isSha256Hex(expectation.sha256)) {
    return "libre-install-gate: missing or malformed expected sha256";
  }

  // 文件名双向绑定：既要求等于本次 Release 的资产名，也要求名字里的版本与目标版本一致。
  // 只校验后缀 .exe 或模糊包含都会放过官方 ZCode 的同形状资产。
  if (!isExpectedAssetFileName(expectation.fileName, expectation.version)) {
    return `libre-install-gate: asset name does not match target version: ${expectation.fileName}`;
  }
  // 磁盘上的实际文件名也要对得上。electron-updater 命中缓存时会把包名重写成
  // temp-<name>，所以只在名字确实是资产名（而非临时名）时才做这层比对；
  // 真正的防换包保证来自下面的 sha256。
  const onDiskName = basename(installerPath);
  if (!onDiskName.startsWith("temp-") && onDiskName !== expectation.fileName) {
    return `libre-install-gate: on-disk installer name mismatch (expected=${expectation.fileName}, actual=${onDiskName})`;
  }

  let stats;
  try {
    stats = await stat(installerPath);
  } catch {
    return "libre-install-gate: installer file is missing";
  }
  if (!stats.isFile()) {
    return "libre-install-gate: installer path is not a regular file";
  }
  if (stats.size === 0) {
    return "libre-install-gate: installer file is empty";
  }
  if (expectation.size !== undefined && stats.size !== expectation.size) {
    return `libre-install-gate: installer size mismatch (expected=${expectation.size}, actual=${stats.size})`;
  }

  let actual: string;
  try {
    actual = await hashFileSha256(installerPath);
  } catch (error) {
    return `libre-install-gate: cannot hash installer: ${describeError(error)}`;
  }
  if (actual !== expectation.sha256.toLowerCase()) {
    return `libre-install-gate: sha256 mismatch (expected=${expectation.sha256}, actual=${actual})`;
  }

  return null;
}

function isSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
