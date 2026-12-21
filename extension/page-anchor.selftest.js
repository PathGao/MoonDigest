// node extension/page-anchor.selftest.js
const assert = require("node:assert/strict");
require("./page-anchor.js");
const { locate, watch, unwatch } = MdgPageAnchor;
const url = "https://example.org/article";
global.location = { href: url + "#section" };
global.NodeFilter = { SHOW_TEXT: 4 };
global.Node = { ELEMENT_NODE: 1 };
global.CSS = { highlights: new Map() };
global.CSSStyleSheet = class { replaceSync() {} };
global.Highlight = class { constructor(range) { this.range = range; } };
const timers = [];
global.setTimeout = (fn) => timers.push(fn);
global.innerHeight = 800;
let jumps = 0;
const parent = {
  scrollIntoView() { jumps++; },
  closest() { return null; },
  querySelectorAll() { return []; }
};
const nodes = [" 总则\n可申", " 请退款。", "例外\t不退款。"].map((data) => ({ data, parentElement: parent }));
const events = new Map();
global.document = {
  body: { contains: () => true },
  adoptedStyleSheets: [],
  createTreeWalker(root) {
    let i = 0;
    if (root !== this.body) return { nextNode: () => i++ ? null : { data: root.innerText, parentElement: parent } };
    return { nextNode: () => nodes[i++] };
  },
  createRange() {
    return {
      setStart(n, i) { this.startContainer = n; this.start = i; },
      setEnd(n, i) { this.endContainer = n; this.end = i; },
      toString() {
        if (this.startContainer === this.endContainer) return this.startContainer.data.slice(this.start, this.end);
        const start = nodes.indexOf(this.startContainer);
        const end = nodes.indexOf(this.endContainer);
        return nodes.slice(start, end + 1).map(({ data }, i) =>
          data.slice(i ? 0 : this.start, i + start === end ? this.end : undefined)
        ).join("");
      },
      getBoundingClientRect: () => ({ width: 100, height: 20 }),
      getClientRects: () => [{ top: 10 }]
    };
  },
  addEventListener(type, fn, { signal }) {
    events.set(type, fn);
    signal.addEventListener("abort", () => events.delete(type));
  }
};
assert.equal(locate(url, "退款。"), false);
assert.equal(locate(url, "旧内容"), false);
assert.equal(locate(url + "/other", "总则"), false);
assert.equal(jumps, 0);
assert.equal(locate(url, "可申请退款。"), true);
assert.equal([...CSS.highlights.values()][0].range.toString(), "可申 请退款。");
assert.equal(locate(url, "例外 不退款"), true);
timers.shift()();
assert.equal([...CSS.highlights.values()][0].range.toString(), "例外\t不退款");
timers.shift()();
assert.equal(CSS.highlights.size, 0);
assert.equal(document.adoptedStyleSheets.length, 0);
assert.equal(jumps, 2);

document.body.querySelectorAll = () => [];
assert.equal(locate(url, "总则", true), false, "a deleted heading must not jump to the same words in a paragraph");
document.body.querySelectorAll = () => [{ innerText: "退款。" }];
assert.equal(locate(url, "退款。", true), true);
document.body.querySelectorAll = () => [{ innerText: "退款。" }, { innerText: "退款。" }];
assert.equal(locate(url, "退款。", true), false);
timers.shift()();

const sent = [];
global.chrome = { runtime: { id: "test", sendMessage: async (m) => sent.push(m) } };
let text = " 可申请退款。 ";
global.getSelection = () => ({
  rangeCount: 1,
  getRangeAt: () => ({ commonAncestorContainer: nodes[0], intersectsNode: () => true }),
  toString: () => text
});
assert.equal(watch(url, "a"), true);
assert.equal(watch(url, "b"), true);
unwatch("a");
const select = (type, extra) => events.get(type)?.({ type, isTrusted: true, target: parent, ...extra });
select("pointerup", { isTrusted: false });
select("keyup", { key: "j" });
document.activeElement = { closest: () => true };
select("pointerup");
document.activeElement = null;
parent.isContentEditable = true;
select("pointerup");
parent.isContentEditable = false;
parent.querySelectorAll = () => [{}];
select("pointerup");
parent.querySelectorAll = () => [];
location.href = url + "/other";
select("pointerup");
location.href = url;
assert.equal(sent.length, 0);
assert.equal(events.size, 0);
watch(url, "b");
select("pointerup");
assert.deepEqual(sent, [{ type: "page-selection", text: text.trim(), token: "b" }]);
text = "句".repeat(4100);
select("keyup", { shiftKey: true });
assert.equal(sent[1].text.length, 4000);
unwatch("b");
assert.equal(events.size, 0);
console.log("page-anchor selftest ok");
