/**
 * 最新 Release 发现：走 releases.atom，不碰 GitHub REST API。
 *
 * 为什么不用 api.github.com/repos/.../releases/latest：未认证配额只有 60 次/小时/IP，
 * 且条件请求（If-None-Match 命中 304）仍然扣配额。后台每 6 小时检查一次、多台机器共用
 * 出口 IP 时很容易撞上限，一旦 403 整条更新链路就静默失效。
 * atom 与 releases/latest 都是普通网页端点，不计入 API 配额。
 *
 * atom 的 entry 按发布时间倒序，第一条即最新 Release（实测 v4.0.0 → v3.18.4 → …）。
 */

export interface LatestReleaseEntry {
  readonly tagName: string;
  /** tag 去掉前导 v 后的版本号，交给 semver 比较 */
  readonly version: string;
  /** atom content 里的 HTML 正文，转纯文本后作为更新说明 */
  readonly releaseNotesHtml: string;
  readonly publishedAt?: string;
}

const TAG_LINK = /<link[^>]+href="[^"]*\/releases\/tag\/([^"/]+)"[^>]*\/?>/i;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * 只取第一条 entry。整份 feed 有 50KB+，逐条解析既无必要也会把历史版本混进来。
 */
export function parseLatestReleaseAtom(xml: string): LatestReleaseEntry | null {
  const entryStart = xml.indexOf("<entry");
  if (entryStart < 0) {
    return null;
  }
  const entryEnd = xml.indexOf("</entry>", entryStart);
  const entry = entryEnd < 0 ? xml.slice(entryStart) : xml.slice(entryStart, entryEnd);

  const tagMatch = TAG_LINK.exec(entry);
  const tagName = tagMatch?.[1]?.trim();
  if (!tagName) {
    return null;
  }
  const version = tagName.replace(/^v/i, "").trim();
  if (version.length === 0) {
    return null;
  }

  // content 可能是 <content type="html">…</content>，实体编码后的 HTML。
  const contentMatch = /<content[^>]*>([\s\S]*?)<\/content>/i.exec(entry);
  const releaseNotesHtml = contentMatch?.[1] ? decodeXmlEntities(contentMatch[1]) : "";

  const updatedMatch = /<updated>([^<]+)<\/updated>/i.exec(entry);
  const publishedAt = updatedMatch?.[1]?.trim();

  return {
    tagName,
    version,
    releaseNotesHtml,
    ...(publishedAt ? { publishedAt } : {}),
  };
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/**
 * GitHub 把 Release 正文渲染成 HTML 放进 atom，而更新弹窗要的是纯文本/markdown。
 * 这里只做够用的降级：保留段落与列表换行、去掉标签与脚本，不追求还原完整 markdown。
 * 宁可少一点排版，也不要把 <script> 或一堆标签原样塞进弹窗。
 */
export function releaseNotesHtmlToText(html: string): string {
  const withoutBlocks = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(withoutBlocks)
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
