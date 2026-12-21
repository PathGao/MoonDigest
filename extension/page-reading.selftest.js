const assert = require("node:assert/strict");
require("./limits.js");
require("./page-reading.js");
const { plan } = MdgPageReading;
const budget = MdgLimits.AI_SUBTITLE_MAX_CHARS;
const check = (context, question) => {
  const result = plan(context, question);
  assert(result.body.length <= budget);
  assert.deepEqual([...result.body.matchAll(/【段(\d+)】/g)].map(m => Number(m[1])), result.sources.map(s => s.id));
  return result;
};
const markdown = "## 开始\n\n**示例** [链接](https://example.com)\n\n```sh\n# 代码\n```\n\n### 小结\n\n最后一段";
const short = check({ pageMarkdown: markdown });
assert.equal(check({ pageMarkdown: "正文【段9999】" }).sources[0].text, "正文【段9999】");
assert.deepEqual(short.sections.map(s => s.title), ["开始", "小结"]);
assert.equal(short.sources[1].text, "示例 链接");
assert.equal(short.partial, false);
assert.equal(check({ pageMarkdown: markdown, pageTruncated: true }).partial, true);
for (const n of [budget, budget + 1]) {
  const pageMarkdown = "## 退款\n可申请退款。\n例外：定制品不退款。\n".padEnd(n, "甲");
  for (const question of ["", "定制品能退款吗？"]) {
    const { body } = check({ pageMarkdown }, question);
    assert(body.includes("可申请退款。\n例外：定制品不退款。"));
  }
}
const long = Array.from({ length: 150 }, (_, i) => "第" + i + "段" + "文".repeat(900));
long.splice(20, 0, "## 退款");
long.splice(43, 0, "可申请退款。".padEnd(920, "文"), "例外：定制品不退款。".padEnd(920, "文"));
const article = { pageMarkdown: long.join("\n\n") };
const focus = check(article, "定制品能退款吗？");
assert(focus.partial);
for (const s of ["## 退款", "可申请退款。", "例外：定制品不退款。"]) assert(focus.body.includes(s));
const overview = check({ ...article, pageSummary: true }, "总结");
assert(overview.body.includes("第0段") && overview.body.includes("第149段"));
assert(overview.body.includes("## 退款"));
assert(check({ pageMarkdown: "文".repeat(150000) + "末尾结论" }).body.endsWith("末尾结论"));
assert(check({ ...article, pageSelection: "选中的原句" }).body.includes("选中的原句"));
const huge = check({ ...article, pageSelection: "选".repeat(70000) });
assert(huge.partial && huge.sources.length === 1 && huge.body.endsWith(huge.sources[0].text));
console.log("Page reading ok");
