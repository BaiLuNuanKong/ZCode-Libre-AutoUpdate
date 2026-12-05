// 自有更新链路的 URL 准入策略。
//
// 这条链路把 electron-updater 的 provider 换成了自有 Release provider，下载与安装
// 复用上游传输层。风险因此从「要不要走厂商」变成「provider 会不会被指到别处」：
// 一旦 URL 可控（重定向、被篡改的清单、配置注入），安装的就可能是官方 ZCode 或任意二进制。
// 所以这里做白名单 + 协议 + 内网拒绝，并且**每一跳重定向都要重新过一遍**。
//
// 允许的 host 只有 GitHub 自有更新会用到的三类：
//   github.com                        —— releases/latest 探测、releases/download 资产入口
//   objects.githubusercontent.com     —— 资产实际存储（历史域名）
//   release-assets.githubusercontent.com —— 资产实际存储（当前域名，带时效签名）
// codeload / api 不在下载白名单里：前者是源码打包，后者是元数据接口，都不该被当成安装包来源。

const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

/** 判定结果：通过时给出规范化后的 URL，拒绝时给出可写日志的原因。 */
export type UrlDecision = { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string };

/** 回环 / 链路本地 / 私有网段 / 保留地址：一律拒绝，避免把更新下载指向本机或内网服务。 */
function isForbiddenAddress(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::" || host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }
  // IPv4 字面量：白名单本身已经排除了所有 IP，这里再兜一层，防止未来放宽 host 时漏判。
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4 !== null) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 127 || a === 10) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
  }
  return false;
}

/**
 * 校验一个更新相关的 URL 是否允许访问。只接受 https + 白名单 host + 非内网地址。
 * 注意：这里不校验路径，路径语义（必须是本仓库、必须是预期资产名）由调用方负责，
 * 因为「哪个仓库、哪个资产」属于业务约束，和传输准入是两件事。
 */
export function checkUpdateUrl(rawUrl: string): UrlDecision {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid-url" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: `forbidden-protocol:${url.protocol}` };
  }
  const hostname = url.hostname.toLowerCase();
  if (isForbiddenAddress(hostname)) {
    return { ok: false, reason: `forbidden-address:${hostname}` };
  }
  if (!ALLOWED_HOSTS.has(hostname)) {
    return { ok: false, reason: `forbidden-host:${hostname}` };
  }
  return { ok: true, url };
}

/** 本仓库 Release 的固定前缀。仓库名写死，不从任何远端清单里读，避免被改指到别的仓库。 */
export const LIBRE_RELEASE_BASE = "https://github.com/wenyinos/ZCode-Libre/releases";

/**
 * 校验资产下载 URL 确实指向本仓库的 releases/download/<tag>/<fileName>。
 * 文件名双向匹配（版本 ↔ 文件名）由 releaseAssets 负责，这里只锁仓库与路径形状。
 */
export function checkLibreAssetUrl(rawUrl: string, tagName: string, fileName: string): UrlDecision {
  const decision = checkUpdateUrl(rawUrl);
  if (!decision.ok) return decision;
  const expectedPath = `/wenyinos/ZCode-Libre/releases/download/${tagName}/${fileName}`;
  if (decision.url.pathname !== expectedPath) {
    return { ok: false, reason: "unexpected-asset-path" };
  }
  return decision;
}
