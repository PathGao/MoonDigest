const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const first = { bvid: "B1", title: "<first>" };
const second = { bvid: "B2", title: "second" };
const S = {
  itemMap: new Map([first, second].map((it) => [it.bvid, it])),
  mediaId: "folder", analyzing: new Set(),
  analyses: { B1: { status: "done", oneLiner: "1 < 2", points: ["<img>"] } }
};
const actions = [];
let kept = "", waiting = "", dialog;
const page = vm.createContext({
  S, KIND_NAME: { invalid: "已失效" }, WB_VERDICTS: { keep: "建议保留" }, KEEP_TIP: "", TOVIEW: "toview", ACTION_LABEL: { keep: "已保留" },
  isUnfaved: () => false, isKept: (it) => it.bvid === kept, waitingWhy: (b) => b === waiting ? "正在移动" : "",
  verdictOf: () => ({ verdict: "keep" }), workbenchPeers: () => [second],
  videoUrl: () => "", coverHtml: () => "", noSubBadge: () => "", basisText: () => "", seenText: () => "", zoneOf: () => "",
  cardAction: (...args) => actions.push(args), toast() {},
  document: {
    createElement: () => ({ setAttribute() {}, addEventListener(k, f) { this[k + "Handler"] = f; }, showModal() {}, close() {} }),
    body: { append: (node) => { dialog = node; } }
  }
});
for (const file of ["../errors.js", "cards4.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), "utf8"), page);
}
page.UI = { reasonAttrs: () => "" };
page.esc = page.MdgErrors.escapeHtml;
const props = { cls: ["card"], v: page.verdictOf(), chips: "", noteHtml: "", failed: "" };
const html = page.card4Html(first, props);
assert.match(html, /&lt;first&gt;/);
assert.match(html, /1 &lt; 2/);
assert.match(html, /<ol class="points" hidden><li>&lt;img&gt;/);
assert.match(html, /对比相似视频/);
assert.match(page.card4Html({ ...second, intro: "<intro>" }, props), /简介 · &lt;intro&gt;/);
assert.doesNotMatch(page.card4Html({ ...second, intro: second.title + "。" }, props), /简介 ·/);
const hidden = page.card4Html({ ...second, hidden: true }, { ...props, inBasket: true });
assert.match(hidden, /移出待播/);
assert.doesNotMatch(hidden, /对比相似视频|问 AI|移回待分拣/);
const points = { hidden: true };
const button = { setAttribute() {}, querySelector: () => ({}) };
page.CSS = { escape: String };
page.el = { list: { querySelector: () => ({ querySelector: (q) => q === ".points" ? points : button }) } };
page.toggleCardPoints(first.bvid);
assert.equal(points.hidden, false);
assert.match(page.card4Html(first, props), /aria-expanded="true"/);
page.toggleCardPoints(first.bvid);
assert.equal(points.hidden, true);
const click = () => dialog.clickHandler({
  target: { closest: (s) => s === "a" ? null : { dataset: { act: "keep", bvid: "B1" } } }, preventDefault() {}
});
page.openComparison([first, first]);
assert.equal(dialog, undefined);
page.openComparison([first, second]);
assert.match(dialog.innerHTML, /&lt;first&gt;/);
click();
assert.deepEqual(actions, [["keep", "B1"]]);
// Another tab kept the video, a move started, the list changed or the folder switched while comparing.
for (const mutate of [
  () => { kept = "B1"; },
  () => { waiting = "B1"; },
  () => S.itemMap.delete("B1"),
  () => { S.mediaId = "other"; }
]) {
  kept = waiting = "";
  S.itemMap.set("B1", first);
  page.openComparison([first, second]);
  mutate();
  click();
  assert.equal(actions.length, 1);
}
console.log("cards4 selftest ok");
