// 把「本仓库某个 Release tag」映射到当前平台应当安装的那一个资产。
//
// 文件名模板来自 packages/desktop/electron-builder.config.js 的 buildDesktopArtifactName：
//   ${productName}-${version}-${platformName}-${arch}.${ext}
// 平台段是 win / mac / linux（不是 process.platform 的 win32 / darwin），
// 架构段直接用 electron-builder 的 arch（x64 / arm64），Linux 的 deb/rpm 另有命名（见下）。
//
// 这里做「文件名 ↔ 版本」双向匹配：只接受精确等于预期文件名的资产。
// 这是防止装回官方 ZCode 的关键一环——官方包叫 ZCode-<version>-win-x64.exe，
// 与本分支的 ZCode-Libre-<version>-win-x64.exe 不可能相等。
// 只按后缀（.exe）或模糊包含匹配都会被官方包命中，所以必须全名相等。

import { libreAssetDownloadUrl } from "./releaseRepository.js";

/** 本分支桌面产物名，与 scripts/desktop-product-identity.mjs 的 production 身份一致。 */
const LIBRE_PRODUCT_NAME = "ZCode-Libre";

export interface LibreAssetTarget {
  /** 预期资产文件名（全名，用于与 Release 资产、checksums 行精确比对）。 */
  readonly fileName: string;
  /** 资产下载入口（稳定直链，访问时由 GitHub 302 到带时效签名的实际地址）。 */
  readonly downloadUrl: string;
}

/** 平台 + 架构 → electron-builder 产物命名里的平台段与架构段。 */
function resolveArtifactSegments(platform: NodeJS.Platform, arch: string): { platformName: string; archName: string } | null {
  if (arch !== "x64" && arch !== "arm64") return null;
  if (platform === "win32") return { platformName: "win", archName: arch };
  if (platform === "darwin") return { platformName: "mac", archName: arch };
  if (platform === "linux") return { platformName: "linux", archName: arch };
  return null;
}

/**
 * 计算当前平台在指定版本下应当下载的资产。
 *
 * 支持范围（v1）：Windows x64 的 NSIS 安装包、macOS 的 zip（Squirrel.Mac 需要 zip 而非 dmg）、
 * Linux x64/arm64 的 deb 与 rpm。Linux 用哪种包由调用方按当前 updater 实例决定，
 * 因为 electron-updater 在 Linux 上按实例类型选扩展名，猜错会触发跨安装格式更新。
 * 不支持的平台返回 null，调用方回落到「只检测 + 前往下载」。
 */
export function resolveLibreAssetTarget(options: {
  readonly version: string;
  readonly tagName: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  /** Linux 专用：当前 updater 对应的包格式。非 Linux 忽略。 */
  readonly linuxFormat?: "deb" | "rpm" | "appimage";
}): LibreAssetTarget | null {
  const segments = resolveArtifactSegments(options.platform, options.arch);
  if (segments === null) return null;
  const { version, tagName } = options;
  if (version.length === 0 || tagName.length === 0) return null;

  let fileName: string;
  if (options.platform === "win32") {
    fileName = `${LIBRE_PRODUCT_NAME}-${version}-win-${segments.archName}.exe`;
  } else if (options.platform === "darwin") {
    // Squirrel.Mac 只吃 zip；dmg 是给人手动装的。
    fileName = `${LIBRE_PRODUCT_NAME}-${version}-mac-${segments.archName}.zip`;
  } else {
    const format = options.linuxFormat;
    if (format === undefined) return null;
    if (format === "deb") {
      // electron-builder 的 deb 用 Debian 架构名：x64 → amd64，arm64 → arm64。
      const debArch = segments.archName === "x64" ? "amd64" : "arm64";
      fileName = `${LIBRE_PRODUCT_NAME}-${version}-linux-${debArch}.deb`;
    } else if (format === "rpm") {
      // rpm 用 RPM 架构名：x64 → x86_64，arm64 → aarch64。
      const rpmArch = segments.archName === "x64" ? "x86_64" : "aarch64";
      fileName = `${LIBRE_PRODUCT_NAME}-${version}-linux-${rpmArch}.rpm`;
    } else {
      fileName = `${LIBRE_PRODUCT_NAME}-${version}-linux-${segments.archName}.AppImage`;
    }
  }

  return {
    fileName,
    downloadUrl: libreAssetDownloadUrl(tagName, fileName),
  };
}

/**
 * 校验资产文件名与版本双向一致：文件名必须正好是「产品名-版本-平台-架构.扩展名」。
 * 用于安装前二次确认——下载完成后文件名可能被缓存层改写过（temp- 前缀等），
 * 所以这里比对的是「我们期望的名字」，而不是磁盘上的临时名。
 */
export function isExpectedAssetFileName(fileName: string, version: string): boolean {
  if (!fileName.startsWith(`${LIBRE_PRODUCT_NAME}-${version}-`)) return false;
  // 版本段之后必须紧跟平台段，避免 4.0.0 匹配上 4.0.0.1 之类的四段版本。
  const rest = fileName.slice(`${LIBRE_PRODUCT_NAME}-${version}-`.length);
  return /^(win|mac|linux)-[^/\\]+$/.test(rest);
}
