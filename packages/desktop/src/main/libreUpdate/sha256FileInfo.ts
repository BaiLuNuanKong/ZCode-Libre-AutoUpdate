import type { UpdateFileInfo } from "builder-util-runtime";

/**
 * 本仓库的资产元数据只带 sha256。
 *
 * `builder-util-runtime` 把 `UpdateFileInfo.sha512` 声明成必填，且没有声明 `sha2`，
 * 但运行期 `httpExecutor.configurePipes()` 的真实判断是
 * `sha512 != null ? sha512校验 : sha2 != null ? sha256/hex校验`
 * （`builder-util-runtime/out/httpExecutor.js:461-472`）。也就是说类型比运行期契约更窄。
 *
 * 这里用一个显式类型把「只有 sha256」这件事表达出来，避免在每个调用点散落
 * `as unknown as`：sha512 必须缺席（不能是空串，空串会被当成期望值导致必然校验失败）。
 */
export type Sha256UpdateFileInfo = Omit<UpdateFileInfo, "sha512"> & {
  readonly sha2: string;
};

/** 读取 sha256；类型窄化集中在这里，运行期仍按字符串校验。 */
export function readSha256(info: UpdateFileInfo): string | undefined {
  return (info as Partial<Sha256UpdateFileInfo>).sha2;
}
