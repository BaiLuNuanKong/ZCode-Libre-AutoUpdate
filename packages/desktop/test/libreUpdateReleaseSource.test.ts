import { expect, it } from "vitest";

import {
  parseLatestReleaseAtom,
  releaseNotesHtmlToText,
} from "../src/main/libreUpdate/releaseSource.js";

// 取自本仓库真实 releases.atom 的第一条 entry（v4.0.0），后面跟一条历史版本，
// 用来验证「只取最新一条」而不是把整份 feed 的版本混在一起。
const ATOM_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>tag:github.com,2008:Repository/1384468088</id>
  <updated>2026-11-25T08:18:35Z</updated>
  <title>Release notes from ZCode-Libre</title>
  <entry>
    <id>tag:github.com,2008:Repository/1384468088/v4.0.0</id>
    <updated>2026-11-25T08:45:33Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/tag/v4.0.0"/>
    <title>v4.0.0</title>
    <content type="html">&lt;h2&gt;下载 / Downloads&lt;/h2&gt;
&lt;p&gt;未签名构建，用下方 &lt;code&gt;checksums.txt&lt;/code&gt; 核对 SHA256。&lt;/p&gt;
&lt;ul&gt;&lt;li&gt;同步上游 v4.0.0&lt;/li&gt;&lt;li&gt;修复更新检测&lt;/li&gt;&lt;/ul&gt;</content>
    <author><name>github-actions[bot]</name></author>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1384468088/v3.18.4</id>
    <updated>2026-11-16T02:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/tag/v3.18.4"/>
    <title>v3.18.4</title>
    <content type="html">&lt;p&gt;旧版本&lt;/p&gt;</content>
  </entry>
</feed>`;

it("从 atom 取最新一条 Release，而不是历史版本", () => {
  const entry = parseLatestReleaseAtom(ATOM_FIXTURE);
  expect(entry).not.toBeNull();
  expect(entry?.tagName).toBe("v4.0.0");
  expect(entry?.version).toBe("4.0.0");
  expect(entry?.publishedAt).toBe("2026-11-25T08:45:33Z");
});

it("content 里的 HTML 实体被还原，供更新说明使用", () => {
  const entry = parseLatestReleaseAtom(ATOM_FIXTURE);
  expect(entry?.releaseNotesHtml).toContain("<h2>下载 / Downloads</h2>");
  expect(entry?.releaseNotesHtml).toContain("<code>checksums.txt</code>");
});

it("没有 entry / 没有 tag 链接时返回 null，不臆造版本", () => {
  expect(parseLatestReleaseAtom("<feed></feed>")).toBeNull();
  expect(parseLatestReleaseAtom("<entry><title>v9</title></entry>")).toBeNull();
  expect(parseLatestReleaseAtom("")).toBeNull();
});

it("tag 前导 v 大小写都能剥掉", () => {
  const xml = ATOM_FIXTURE.replace("/releases/tag/v4.0.0", "/releases/tag/V4.1.0");
  expect(parseLatestReleaseAtom(xml)?.version).toBe("4.1.0");
});

it("缺少 content 时更新说明为空串，而不是抛错", () => {
  const xml = `<entry><link href="https://github.com/BaiLuNuanKong/ZCode-Libre-AutoUpdate/releases/tag/v4.0.0"/></entry>`;
  const entry = parseLatestReleaseAtom(xml);
  expect(entry?.version).toBe("4.0.0");
  expect(entry?.releaseNotesHtml).toBe("");
});

it("HTML 转纯文本：保留段落与列表，去掉标签", () => {
  const text = releaseNotesHtmlToText(
    "<h2>下载</h2><p>未签名构建<br>请核对 SHA256。</p><ul><li>同步上游</li><li>修复检测</li></ul>",
  );
  expect(text).toContain("下载");
  expect(text).toContain("未签名构建\n请核对 SHA256。");
  expect(text).toContain("- 同步上游");
  expect(text).toContain("- 修复检测");
  expect(text).not.toContain("<");
});

it("脚本与样式整段剔除，不把可执行内容塞进弹窗", () => {
  const text = releaseNotesHtmlToText(
    '<p>正常说明</p><script>alert("x")</script><style>a{color:red}</style>',
  );
  expect(text).toBe("正常说明");
});

it("数字实体与命名实体都能还原", () => {
  expect(releaseNotesHtmlToText("<p>a &amp; b &#39;c&#39; &#x4e2d;</p>")).toBe("a & b 'c' 中");
});
