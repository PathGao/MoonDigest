const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const page = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "workbench-core.js"), "utf8"), page);
const { wbLocalPlan, wbTest } = page;
const plan = text => structuredClone(wbLocalPlan(text));

const first = plan("找出收藏超过180天、时长不足15分钟的视频，按收藏时间从旧到新排序");
assert.deepEqual(first.filters, { minDays: 181, maxSeconds: 899 });
assert.equal(first.sort, "old");
const day = 86400;
const context = { now: 200 * day * 1000, duplicate: true, text: () => "直播" };
const match = (age, duration) => wbTest({ favTime: (200 - age) * day, duration }, first.filters, context);
assert.ok(match(181, 899));
assert.ok(!match(180, 899));
assert.ok(!match(181, 900));

const second = plan("在这些里面只看重复收藏的，排除标题含直播的，短的在前");
assert.deepEqual(second.filters, { multiFolder: true, excludeTitle: ["直播"] });
assert.equal(second.sort, "short");
assert.ok(wbTest({ title: "回放" }, second.filters, context));
assert.ok(!wbTest({ title: "直播回放" }, second.filters, context));
assert.ok(!wbTest({ title: "回放" }, second.filters, { duplicate: false, saved: true }));
assert.deepEqual(plan("筛选出同时在多个收藏夹里的视频，按时长从短到长").filters, { multiFolder: true });
assert.deepEqual(plan("只看已保留且看完的视频").filters, { markedKeep: true, watch: "done" });
assert.deepEqual(plan("收藏满 30 天，时长至少 1 小时，时长不超过 90 分钟").filters,
  { minDays: 30, minSeconds: 3600, maxSeconds: 5400 });
const cached = plan("已有摘要、没有字幕、标题含「Python 3」").filters;
assert.deepEqual(cached, { hasSummary: true, noSubtitle: true, titleTerms: ["Python 3"] });
const row = { title: "python 3 教程" };
assert.ok(wbTest(row, cached, { hasSummary: true, noSubtitle: true }));
assert.ok(!wbTest(row, cached, { hasSummary: true }));
assert.ok(!wbTest(row, cached, { noSubtitle: true }));
assert.ok(!wbTest({ title: "Python" }, cached, { hasSummary: true, noSubtitle: true }));

for (const text of ["", "只看", "只看重复收藏的，挑出最好的", "重复收藏或已保留", "不要重复收藏",
  "取消收藏重复收藏的视频", "排除标题含直播的再删除", "重复收藏，", "短的在前，长的在前",
  "收藏超过半年且未看完的摄影教程", "时长至少10分钟，时长不到600秒", "收藏少于0天", "时长超过1天"]) {
  assert.equal(plan(text), null, text);
}
console.log("local-rules selftest ok");
