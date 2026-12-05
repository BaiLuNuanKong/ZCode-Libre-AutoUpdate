// 自有更新链路的仓库身份：整条链路只认这一个 slug。
//
// 为什么单独一个文件、且不带任何 import：
//   仓库名此前散落在 githubReleaseUpdates、urlPolicy、releaseAssets 三处字面量里。
//   换发布仓库时只要漏改一处，就会出现「从 A 仓库读版本、却按 B 仓库校验资产路径」
//   的裂缝——白名单校验会把合法资产判成非法，或者反过来放行别的仓库的包。
//   这里做成唯一来源，其余模块一律 import，不再各自写死。
//
// 刻意不从远端清单、环境变量或用户设置里读这个值：更新源一旦可被外部改写，
// 就等于把「装哪个二进制」的决定权交了出去。要换仓库只能改代码并重新发版。

/** 本分支发布 Release 的仓库。桌面产物的自动更新只消费它的 Release。 */
export const LIBRE_RELEASE_REPOSITORY = "BaiLuNuanKong/ZCode-Libre-AutoUpdate";

/** Release 页面与资产直链的固定前缀（不含尾部斜杠）。 */
export const LIBRE_RELEASE_BASE = `https://github.com/${LIBRE_RELEASE_REPOSITORY}/releases`;

/** 某个 tag 下某个资产的稳定直链；GitHub 会 302 到带时效签名的实际地址。 */
export function libreAssetDownloadUrl(tagName: string, fileName: string): string {
  return `${LIBRE_RELEASE_BASE}/download/${tagName}/${fileName}`;
}

/**
 * 资产直链的 pathname 期望值。
 * 与 libreAssetDownloadUrl 共用同一份拼接规则，避免「生成」与「校验」两套模板漂移。
 */
export function libreAssetPathname(tagName: string, fileName: string): string {
  return `/${LIBRE_RELEASE_REPOSITORY}/releases/download/${tagName}/${fileName}`;
}
