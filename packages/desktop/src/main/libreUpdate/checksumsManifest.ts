// 解析本仓库 GitHub Release 的 checksums.txt，作为自有更新的唯一完整性来源。
//
// 为什么不用 electron-updater 默认的 latest.yml：本分支 Release 只发布既有资产
// （安装包 + checksums.txt + sha256.txt + CLI 清单），没有 latest.yml / *.blockmap。
// 厂商 manifest 会把官方 ZCode 装回本分支，必须全程关闭。于是完整性校验改由
// 「同一个 Release 的 checksums.txt」承担：它是 sha256(hex)，正好对应 electron-updater
// 下载期 DigestTransform 的 sha2 字段（httpExecutor.js 用 sha256/hex 逐字节校验）。
//
// 实测格式（v4.0.0，1022 字节，11 行）：
//   <64 位小写 hex>  <文件名>
// 两个空格分隔，文件名可含空格；GNU coreutils 二进制模式会写成 `<hash> *<文件名>`。
// 这里对 CRLF、前后空白、`*` 标记都容错，但只按「文件名精确匹配」取值，绝不模糊匹配，
// 避免把别的平台包的校验和用到当前包上。

/** 单个资产的 sha256（64 位小写 hex）。 */
export interface ChecksumEntry {
  readonly fileName: string;
  readonly sha256: string;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * 把 checksums.txt 文本解析成「文件名 → sha256」映射。
 * 无法识别的行直接跳过（宁可少一条，也不要把脏数据当成校验和）；
 * 同名文件出现多次时以最后一条为准（与 sha256sum 追加写入的直觉一致）。
 */
export function parseChecksumsManifest(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    // hash 与文件名之间至少一个空白；文件名内部允许空格，所以只切第一段。
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match === null) continue;
    const [, rawHash, rawName] = match;
    if (rawHash === undefined || rawName === undefined) continue;
    const fileName = rawName.trim();
    if (fileName.length === 0) continue;
    result.set(fileName, rawHash.toLowerCase());
  }
  return result;
}

/**
 * 取某个资产文件名的 sha256；缺失或格式非法返回 null（调用方据此拒绝安装，
 * 而不是回落到「无校验」）。文件名必须精确相等。
 */
export function lookupSha256(manifest: Map<string, string>, fileName: string): string | null {
  const value = manifest.get(fileName);
  if (value === undefined) return null;
  return SHA256_HEX.test(value) ? value : null;
}
