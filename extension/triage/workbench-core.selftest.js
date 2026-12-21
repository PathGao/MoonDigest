// node extension/triage/workbench-core.selftest.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const day = 86400;
const now = 20000 * day * 1000;
const row = { bvid: "BV1", title: "Python 编程入门基础", upper: "UP 主", duration: 900, favTime: now / 1000 - day * 30 };
const context = {
  now, saved: false, duplicate: true, watch: "partial",
  folders: () => ["课程收藏"], tags: () => ["入门"], text: () => row.title
};
const page = vm.createContext({ MdgErrors: { LABEL: {}, text: r => r.error } });
for (const file of ["workbench-core.js", "workbench.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), "utf8"), page, { filename: file });
}
const { wbTest, wbSimilar, wbWatch, wbAging } = page;

assert.deepEqual([undefined, null, -1, 0, 79, 80, 100].map(n => wbWatch(n, 80)), ["", "", "", "none", "partial", "done", "done"]);
assert.ok(wbTest(row, {
  terms: ["Excel", "python"], exclude: ["广告"], minSeconds: 900, maxSeconds: 900, minDays: 30, maxDays: 30,
  tag: "入门", folder: "课程收藏", up: "up", watch: "partial", markedKeep: false, multiFolder: true, invalid: false
}, context));
for (const filters of [
  { minSeconds: 901 }, { maxSeconds: 899 }, { minDays: 31 }, { maxDays: 29 }, { terms: ["Go"] },
  { terms: ["python"], exclude: ["入门"] }, { tag: "进阶" }, { folder: "音乐" }, { up: "other" },
  { watch: "none" }, { markedKeep: true }, { multiFolder: false }, { excludeTitle: ["编程"] }, { invalid: true }
]) assert.equal(wbTest(row, filters, context), false, JSON.stringify(filters));
assert.ok(wbTest({ hidden: true }, { invalid: true }, context));
assert.ok(!wbTest({}, { minSeconds: 0 }, context));
assert.ok(!wbTest({}, { maxDays: 99 }, context));
assert.ok(!wbTest(row, { watch: "none" }, { ...context, watch: "" }), "missing history is not zero progress");
const dated = { title: "耳机选购指南", pubdate: now / 1000 - 365 * day };
assert.ok(!wbAging(dated, now));
assert.ok(wbAging(dated, now + day * 1000));
assert.ok(!wbAging({ ...dated, title: "Git 入门" }, now + day * 1000));

const same = { bvid: "BV2", title: "ＰＹＴＨＯＮ：编程入门基础！" };
const similar = wbSimilar([row, same, { ...same, bvid: "BV3", hidden: true }, { ...same, bvid: "BV4", invalid: true }]);
assert.equal(similar.size, 2);
assert.equal(similar.get("BV1")[0].b, "BV2");
assert.equal(similar.get("BV2")[0].b, "BV1");
const part = { bvid: "BV3", title: row.title + "第1集" };
for (const videos of [[row, part], [part, row]]) assert.equal(wbSimilar(videos).size, 0, "series detection is independent of sort order");
for (const peers of wbSimilar(Array.from({ length: 50 }, (_, i) => ({ ...row, bvid: String(i) }))).values()) assert.ok(peers.length <= 3);

async function requests() {
  const pending = [];
  const nodes = {
    wbResult: { isConnected: true }, wbInstruction: { value: "筛选" },
    wbDialog: { open: true, close() { this.open = false; } }
  };
  const items = [row, same];
  const S = {
    wb: { epoch: 0, now, scope: "all", tab: "", filters: [] }, view: { current: { alive: true } },
    selected: new Set(), itemMap: new Map(items.map(x => [x.bvid, x])), analyses: {}, seenCfg: { threshold: 80 }
  };
  Object.assign(page, {
    S, ALL: "all", folderName: id => id, $: id => nodes[id], visibleItems: () => items, selectedIn: list => list.filter(x => S.selected.has(x.bvid)),
    followMode: () => false, isKept: () => false, isDup: () => false, seenPercentOf: () => null, searchText: x => x.title,
    aiReq: () => ({}), esc: value => String(value).replaceAll("<", "&lt;"),
    send: message => new Promise(resolve => pending.push({ message, resolve }))
  });
  const result = nodes.wbResult;
  S.wb.organize = page.wbContext();
  const times = { A: now / 1000 - 210 * day, B: now / 1000 - day };
  for (const folders of [["A", "B"], ["B", "A"]]) {
    const duplicate = { ...row, folders, favTimes: times, favTime: times[folders[0]] };
    assert.equal(page.wbTime(duplicate), times.B);
    for (const id of folders) {
      S.wb.filters = [{ folderId: id, filters: {} }];
      assert.equal(page.wbHits({list:[duplicate]}, {filters:{minDays:180}}).length, id === "A" ? 1 : 0);
      S.wb.filters = [];
      assert.equal(page.wbHits({list:[duplicate]}, {filters:{folder:id,minDays:180}}).length, id === "A" ? 1 : 0);
    }
  }
  S.mediaId = "A";
  nodes.wbInstruction.value = "重复收藏";
  await page.wbRequest(false);
  assert.match(result.textContent, /全部视频/);
  S.mediaId = "all";
  nodes.wbInstruction.value = "在这些里面只看重复收藏的，排除标题含直播的，短的在前";
  page.UI = { byValue: () => () => 0 };
  await page.wbRequest(false);
  assert.equal(pending.length, 0);
  assert.match(result.innerHTML, /本地筛选/);
  assert.match(result.innerHTML, /匹配 0 个视频/);
  nodes.wbInstruction.value = "筛选";
  await page.wbRequest(false);
  assert.equal(pending.length, 0, "unknown instructions require explicit AI opt-in");
  assert.match(result.innerHTML, /让 AI 解析/);
  const start = (compare = false) => {
    S.wb.organize = page.wbContext();
    const done = page.wbRequest(compare, true);
    const request = pending.shift();
    assert.ok(request, "request was sent");
    return { ...request, done };
  };
  const answer = reason => ({ ok: true, data: { reason, filters: { terms: ["Python"] } } });
  const old = start();
  await page.wbRequest(false, true);
  assert.equal(pending.length, 0, "double click must not send twice");
  nodes.wbInstruction.value = "新的筛选";
  const current = start();
  assert.equal(current.message.type, "triage-plan");
  assert.ok(!Object.hasOwn(current.message, "items"));
  current.resolve(answer("最新结果"));
  await current.done;
  assert.match(result.innerHTML, /最新结果/);
  assert.equal(S.wb.intent.hits.length, 1);
  const html = result.innerHTML;
  old.resolve(answer("过期"));
  await old.done;
  assert.equal(result.innerHTML, html);

  const cancelled = start();
  page.wbClose();
  nodes.wbDialog.open = true;
  cancelled.resolve(answer("已取消"));
  await cancelled.done;
  assert.equal(S.wb.intent, null);
  const changed = start();
  S.selected.add(row.bvid);
  changed.resolve(answer("范围改变"));
  await changed.done;
  assert.equal(S.wb.intent, null);
  const edited = start();
  nodes.wbInstruction.value = "不同要求";
  edited.resolve(answer("旧要求"));
  await edited.done;
  assert.equal(S.wb.intent, null);
  const selected = start();
  selected.resolve(answer("选中"));
  await selected.done;
  assert.deepEqual([...S.wb.intent.plan.ids], [row.bvid]);
  nodes.wbInstruction.value = "替换预览后的指令";
  page.wbClick({ target: { closest: () => ({ dataset: { wb: "apply" } }) } });
  assert.equal(S.wb.filters.length, 0, "an edited request must not apply the previous plan");
  S.analyses[row.bvid] = {status:"done", oneLiner:"已有摘要", points:["内容要点"], verdict:"keep", reason:"旧要求"};
  const before = structuredClone(S.analyses);
  const compare = start(true);
  await page.wbRequest(true);
  assert.equal(pending.length, 0, "a second click must not bill the same comparison");
  assert.equal(compare.message.items[0].oneLiner, "已有摘要");
  for (const k of ["intro","reason","verdict"]) assert.ok(!Object.hasOwn(compare.message.items[0], k));
  assert.equal(compare.message.type, "triage-compare");
  assert.deepEqual(compare.message.items.map(x => x.bvid), [row.bvid]);
  compare.resolve({ ok: true, data: { summary: "<script>", items: [{ bvid: row.bvid, verdict: "keep", reason: "依据" }] } });
  await compare.done;
  assert.deepEqual(S.analyses, before);
  assert.match(result.innerHTML, /&lt;script>/);
  assert.equal(S.wb.intent, null);
  const failed = start();
  failed.resolve({ ok: false, error: "服务不可用" });
  await failed.done;
  assert.equal(result.textContent, "服务不可用");
  assert.equal(S.wb.intent, null);
}
requests().then(() => console.log("workbench-core selftest ok"), e => { console.error(e); process.exitCode = 1; });
