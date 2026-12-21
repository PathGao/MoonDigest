// node extension/triage/follow.selftest.js
if (process.versions.bun) (console.error("This selftest needs Node: it fails or hangs under bun (see 自检 in CONTRIBUTING.md)."), process.exit(1));
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const PS = require("../page-sources.selftest.js");

const ctx = vm.createContext({ setTimeout, clearTimeout, AbortController });
// 关注's pure functions (follow-core.js) sort with shared.js (UI.byValue / UI.dirWords), as the page does.
for (const f of ["../errors.js", "../tag-core.js", "../settings.js", "shared.js", "follow-core.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, f), "utf8"), ctx);
const t = ctx.FollowCore;
// 关注's code (follow-core.js and follow.js), for the checks below that read it.
const source = PS.text(PS.follow);
const plain = (v) => JSON.parse(JSON.stringify(v));

const DAY = 86400;
const now = 1_800_000_000;
const ago = (d) => now - d * DAY;
const base = () => ({ list: null, last: null, content: {}, people: {}, tags: [], map: {}, gone: {} });

// A local review belongs to one follow, independent of B站 groups and special attention.
{
  const D = { ...base(), list: { list: ["a", "b"], followTime: { a: 20, b: 30 } }, retained: { b: 30 } };
  const rows = new Map([["a", {}], ["b", {}]]);
  assert.deepStrictEqual(plain(t.sideMids(D, rows, "pending")), ["a"]);
  assert.deepStrictEqual(plain(t.sideMids(D, rows, "kept")), ["b"]);
  assert.ok(t.feedMatch({ mid: "a" }, D, "pending"));
  assert.ok(!t.feedMatch({ mid: "a" }, D, "kept"));
  const saved = t.retainPatch(D, [["a", 20], ["b", 30], ["gone", 0]], true);
  assert.deepStrictEqual(plain(saved), { next: { a: 20, b: 30 }, changed: [["a", 20]] });
  D.retained = saved.next;
  D.list.followTime.a = 40;
  assert.deepStrictEqual(plain(t.sideMids(D, rows, "pending")), ["a"], "refollowing starts a new review");
  D.retained.a = 40;
  assert.deepStrictEqual(plain(t.retainPatch(D, saved.changed, false).next), { a: 40, b: 30 }, "an old undo cannot clear the new decision");
}

// ----- 更新状态, feed first -----
{
  const D = base();
  D.last = { since: ago(95), map: { a: ago(3), s: ago(100) }, v: { f: [{ t: "x", c: ago(10), bvid: "BV1" }] } };
  D.content = {
    // fetched long ago: its newest video is old, but the feed saw a newer one → 活跃
    a: { code: 0, v: [{ t: "old", c: ago(400) }] },
    d: { code: 0, v: [{ t: "old", c: ago(400) }] },
    n: { code: 0, count: 0, v: [] },
    x: { code: -404 },
    e: { code: -352 } // a temporary error is not a check
  };
  assert.strictEqual(t.followStatus("a", D, now), "active", "the feed's newer post wins over follow_content");
  assert.strictEqual(t.followStatus("f", D, now), "active", "feed videos (follow_last.v) date an UP too");
  assert.strictEqual(t.followStatus("s", D, now), "slow");
  assert.strictEqual(t.followStatus("d", D, now), "dead");
  assert.strictEqual(t.followStatus("n", D, now), "none");
  assert.strictEqual(t.followStatus("x", D, now), "none", "a gone account has nothing to wait for");
  assert.strictEqual(t.followStatus("e", D, now), "stale", "feed reached past slowDays without them, videos not read");
  assert.strictEqual(t.followStatus("q", D, now), "stale");
  // custom days
  assert.strictEqual(t.followStatus("s", D, now, 120, 365), "active");
{
  const last = { at: 1, since: 100, map: { a: 500, b: 900 }, v: { a: [{ t: "A1", c: 500, bvid: "BVa1" }], b: [{ t: "B1", c: 900, bvid: "BVb1" }] } };
  const wip = { at: 2, since: 800, map: { a: 950, c: 990 }, v: { a: [{ t: "A2", c: 950, bvid: "BVa2" }, { t: "A1", c: 500, bvid: "BVa1" }], c: [{ t: "C1", c: 990, bvid: "BVc1" }] } };
  const m = ctx.TriageUi.withFeedInProgress(last, wip);
  assert.deepStrictEqual({ ...m.map }, { a: 950, b: 900, c: 990 }, "the walk in progress adds newer posts");
  assert.strictEqual(m.since, 100, "since stays the finished walk's");
  assert.deepStrictEqual([...m.v.a.map((x) => x.t)], ["A2", "A1"], "titles merged once each, newest first");
  assert.strictEqual(ctx.TriageUi.withFeedInProgress(null, wip), wip, "a first walk is shown as it goes");
  assert.strictEqual(ctx.TriageUi.withFeedInProgress(last, undefined), last);
}
  assert.strictEqual(t.followStatus("d", D, now, 90, 500), "slow");
  // a feed that does not reach back slowDays cannot tell: 未查
  D.last.since = ago(20);
  assert.strictEqual(t.followStatus("q", D, now), "unchecked");
  D.last = null;
  assert.strictEqual(t.followStatus("q", D, now), "unchecked");
  // boundary: exactly slowDays is 慢更, just under is 活跃
  const B = base();
  B.last = { since: ago(95), map: { b: ago(90), c: now - 90 * DAY + 60 } };
  assert.strictEqual(t.followStatus("b", B, now), "slow");
  assert.strictEqual(t.followStatus("c", B, now), "active");
}

// ----- recent titles: both sources, newest first, no repeats, 3 at most -----
{
  const D = base();
  D.last = { v: { m: [{ t: "B", c: 5, bvid: "BVb" }, { t: "A", c: 9, bvid: "BVa" }] } };
  D.content = { m: { code: 0, v: [{ t: "A", c: 9 }, { t: "C", c: 7 }, { t: "D", c: 1 }] } };
  assert.deepStrictEqual(plain(t.recentTitles("m", D)).map((v) => v.t), ["A", "C", "B"]);
  assert.strictEqual(t.recentTitles("m", D)[0].bvid, "BVa", "the feed's copy (with bvid) is kept");
}

// ----- side, status, search, sort -----
{
  const D = base();
  D.list = { list: ["1", "2", "3", "4"], followTime: { 1: 10, 2: 40, 3: 30, 4: 20 }, special: { 3: 1 } };
  D.people = { 1: { name: "乙" }, 2: { name: "甲", sign: "讲原理" }, 3: { name: "丙" }, 4: { name: "丁" } };
  D.last = { since: ago(95), map: { 1: ago(1), 2: ago(200), 3: ago(5) } };
  D.tags = [{ id: "t1", name: "科普" }];
  D.map = { 2: ["t1", "deleted"], 3: ["t1"] };
  D.gone = { 9: { at: 5, tagIds: ["t1"], source: "bili" }, 8: { at: 7, tagIds: [], source: "app" } };
  const rows = new Map([...D.list.list, ...Object.keys(D.gone)].map((m) => [m, t.upRow(m, D, now, { slowDays: 90, deadDays: 365 })]));
  assert.deepStrictEqual(plain(rows.get("2").tagIds), ["t1"], "a deleted tag id is not shown");
  assert.deepStrictEqual(plain(rows.get("9").tagIds), ["t1"], "an unfollowed UP shows the tags it had");
  const v = (f) => plain(t.visibleUps(D, rows, { side: "all", status: "", q: "", sort: "last", recent: null, ...f }));
  assert.deepStrictEqual(v({}).list, ["1", "3", "2", "4"], "newest post first; never posted last");
  assert.deepStrictEqual(v({ sort: "follow" }).list, ["2", "3", "4", "1"]);
  assert.deepStrictEqual(v({ sort: "name" }).list, ["丙", "丁", "甲", "乙"].map((n) => Object.keys(D.people).find((m) => D.people[m].name === n)));
  assert.deepStrictEqual(v({ tagState: "untagged" }).list, ["1", "4"]);
  assert.deepStrictEqual(v({ side: "g:-10" }).list, ["3"], "特别关注 is the sidebar's group -10");
  assert.deepStrictEqual(v({ tags: new Set(["t1"]) }).list, ["3", "2"]);
  assert.deepStrictEqual(v({ side: "out" }).list, ["8", "9"], "已出分拣范围: the unfollowed newest first, list order kept");
  assert.deepStrictEqual(v({ side: "out", source: "bili" }).list, ["9"]);
  assert.deepStrictEqual(v({ q: "原理" }).list, ["2"], "search reads the sign too");
  const c = v({ status: "active" });
  assert.deepStrictEqual(c.list, ["1", "3"]);
  assert.deepStrictEqual(c.counts, { "": 4, tagAll: 2, active: 2, slow: 1, stale: 1, tagged: 1, untagged: 1, recent: 0, source: { bili: 0, app: 0 }, tags: { t1: 1 }, have: ["t1"] }, "status counts ignore the status pick; the other groups apply it");
  // 2026-11-10: 未打标签 / 已打标签 is row 4's. Row 3's 全部 ("") counts with row 4 applied; row 4's (tagAll) with row 3
  // applied and row 4 cleared.
  const r4 = v({ status: "active", tagState: "tagged", tags: new Set(["t1"]) }).counts;
  assert.deepStrictEqual([r4[""], r4.tagAll], [2, 2]);
  // 已出分拣范围: 在哪取消关注 is a row 3 group. 全部 counts with it cleared; its chips count with search and row 4 applied.
  const out = v({ side: "out", source: "app" });
  assert.deepStrictEqual([out.list, out.counts[""], out.counts.source], [["8"], 2, { bili: 1, app: 1 }]);
  assert.deepStrictEqual(v({ side: "out", tags: new Set(["t1"]) }).counts.source, { bili: 1, app: 0 }, "row 4 applies");
  assert.deepStrictEqual(v({ side: "out", tagState: "untagged" }).counts.source, { bili: 0, app: 1 }, "未打标签 applies");
  assert.deepStrictEqual(v({ recent: new Set(["4", "2"]) }).list, ["2", "4"], "「AI 刚打的」 narrows the list");
  // direction toggle; a missing value sinks in both directions (4 never posted)
  assert.deepStrictEqual(v({ sort: "last", dir: "asc" }).list, ["2", "3", "1", "4"], "很久没更新在前, never-posted still last");
  assert.deepStrictEqual(v({ sort: "follow", dir: "asc" }).list, ["1", "4", "3", "2"], "最早关注 first");
  const names = (list) => list.map((m) => D.people[m].name);
  assert.deepStrictEqual(names(v({ sort: "name", dir: "desc" }).list), names(v({ sort: "name", dir: "asc" }).list).reverse());
  D.stats = { 1: { follower: 500 }, 3: { follower: 123456 }, 4: { follower: 0 } };
  const rows2 = new Map([...D.list.list].map((m) => [m, t.upRow(m, D, now, { slowDays: 90, deadDays: 365 })]));
  const v2 = (f) => plain(t.visibleUps(D, rows2, { side: "all", status: "", q: "", recent: null, ...f })).list;
  assert.strictEqual(rows2.get("2").fans, null, "no count = 粉丝数未查");
  assert.strictEqual(rows2.get("4").fans, 0, "0 fans is a count");
  assert.deepStrictEqual(v2({ sort: "fans", dir: "desc" }), ["3", "1", "4", "2"], "多→少, 未查 last");
  assert.deepStrictEqual(v2({ sort: "fans", dir: "asc" }), ["4", "1", "3", "2"], "少→多, 未查 still last");
  delete D.stats;
}

// ----- feed: merge without repeats, newest first; tag match -----
{
  const a = t.mergeFeed([], [{ bvid: "x", at: 5 }, { bvid: "y", at: 9 }]);
  assert.deepStrictEqual(plain(a.items).map((i) => i.bvid), ["y", "x"]);
  const b = t.mergeFeed(a.items, [{ bvid: "y", at: 9 }, { bvid: "z", at: 7 }, { bvid: "z", at: 7 }]);
  assert.deepStrictEqual(plain(b.items).map((i) => i.bvid), ["y", "z", "x"]);
  assert.deepStrictEqual(plain(b.add).map((i) => i.bvid), ["z"]);
  const D = base();
  D.tags = [{ id: "t1" }];
  D.map = { 1: ["t1"], 2: ["gone-tag"] };
  D.list = { special: { 3: 1 } };
  const it = (mid) => ({ mid });
  const L = (f) => plain(t.feedList(["1", "2", "3"].map(it), D, { side: "all", ...f }, null)).map((x) => x.mid);
  assert.deepStrictEqual(L({ tags: new Set(["t1"]) }), ["1"], "row 4 goes by the video's UP");
  assert.deepStrictEqual(L({ tagState: "untagged" }), ["2", "3"], "only a deleted tag = untagged");
  assert.ok(t.feedMatch(it("3"), D, "g:-10") && !t.feedMatch(it("1"), D, "g:-10"));
  assert.ok(!t.feedMatch(it("1"), D, "out"));
}

// ----- 已出分拣范围: 已取消关注, 已注销 (a placeholder name or arc's -404) and 投稿已清空 (no video, but watched before) -----
{
  const D = base();
  D.list = { list: ["1", "2", "3", "4", "5"] };
  D.people = { 1: { name: "a" }, 2: { name: "b", gone: true }, 3: { name: "c" }, 4: { name: "d" }, 5: { name: "e" } };
  D.content = { 3: { code: 0, count: 0, views: 4200 }, 4: { code: 0, count: 0, views: 0 }, 5: { code: -404, count: 0 } };
  D.gone = { 9: { at: 5, tagIds: [], source: "app" } };
  const rows = new Map([...D.list.list, "9"].map((m) => [m, t.upRow(m, D, now, { slowDays: 90, deadDays: 365 })]));
  assert.deepStrictEqual(["1", "2", "3", "4", "5", "9"].map((m) => t.outKind(rows.get(m))), ["", "closed", "cleared", "", "closed", "gone"], "never posted (no views) stays in");
  const v = (f) => plain(t.visibleUps(D, rows, { side: "all", status: "", q: "", sort: "follow", ...f }).list);
  assert.deepStrictEqual(v({}), ["1", "4"], "全部 leaves 已出分拣范围 out");
  assert.deepStrictEqual(v({ side: "out" }), ["9", "2", "3", "5"], "the unfollowed, then the followed that left");
  assert.deepStrictEqual(v({ side: "out", kind: "closed" }), ["2", "5"]);
  assert.deepStrictEqual(v({ side: "out", kind: "cleared" }), ["3"]);
  D.gone[8] = { at: 9, tagIds: [], source: "bili" };
  rows.set("8", t.upRow("8", D, now, { slowDays: 90, deadDays: 365 }));
  assert.deepStrictEqual(v({ side: "out", sort: "left", dir: "desc" }), ["8", "9", "2", "3", "5"], "离开时间: newest left first, the still followed after");
  assert.strictEqual(t.viewRecord({ mode: "follow", tab: "ups", sort: "last", dir: "desc", side: "out" }).side, "all", "已出分拣范围 is not remembered");
  D.last = { map: { 3: now - 60 } };
  assert.strictEqual(t.outKind(t.upRow("3", D, now, { slowDays: 90, deadDays: 365 })), "", "a post seen again: back in the list");
}

// ----- 关注分组 (B站's): the sidebar's "g:<tagid>" items, 默认分组 (0) and 特别关注 (-10) first -----
{
  const D = base();
  D.list = { list: ["1", "2", "3", "4"], groups: { 1: [7], 2: [7, 8], 3: [0] }, special: { 4: 1, 2: 1 } };
  D.people = { 1: { name: "a" }, 2: { name: "b" }, 3: { name: "c" }, 4: { name: "d" } };
  D.tags = [{ id: "t1" }];
  assert.deepStrictEqual(plain(t.sideIds(D)), ["all", "g:0", "g:-10", "out"], "scope only: no tag items; B站's fixed groups always");
  D.groups = [{ id: 7, name: "数码" }, { id: 8, name: "音乐" }];
  assert.deepStrictEqual(plain(t.sideIds(D)), ["all", "g:0", "g:-10", "g:7", "g:8", "out"]);
  assert.deepStrictEqual([t.groupName(0, D), t.groupName(-10, D), t.groupName(8, D)], ["默认分组", "特别关注", "音乐"]);
  assert.deepStrictEqual(plain(t.groupsOf("2", D)), [-10, 7, 8], "an UP's groups: -10 from special, then its own");
  assert.deepStrictEqual(plain(t.groupsOf("3", D)), [], "0 is not a group of its own");
  const rows = new Map(D.list.list.map((m) => [m, t.upRow(m, D, now, {})]));
  const v = (side, status = "") => plain(t.visibleUps(D, rows, { side, status, q: "" }));
  assert.deepStrictEqual(v("g:7").list.sort(), ["1", "2"]);
  assert.deepStrictEqual(v("g:8").list, ["2"]);
  assert.deepStrictEqual(v("g:0").list.sort(), ["3", "4"], "默认分组 = in none of your own; 特别关注 alone is still 默认分组");
  assert.deepStrictEqual(v("g:-10").list.sort(), ["2", "4"]);
  assert.strictEqual(v("g:7").counts[""], 2, "counts are over the group's members");
  assert.deepStrictEqual(v("g:7", "active").list, [], "the 状态 filter applies on top");
  assert.ok(t.feedMatch({ mid: "2" }, D, "g:8") && !t.feedMatch({ mid: "1" }, D, "g:8") && !t.feedMatch({ mid: "9" }, D, "g:7"));
  // Targets: every group but the one the sidebar is on; 默认分组 only for a move (B站 has no copy into it).
  assert.deepStrictEqual(plain(t.groupTargets(D, 7, "move")), [[0, "默认分组"], [-10, "特别关注"], [8, "音乐"]]);
  assert.deepStrictEqual(plain(t.groupTargets(D, null, "copy")), [[-10, "特别关注"], [7, "数码"], [8, "音乐"]]);
  assert.deepStrictEqual(plain(t.groupTargets(D, -10, "copy")), [[7, "数码"], [8, "音乐"]]);
}

// ----- 关注分组 writes: the follow-group-move requests from where each UP is to where it should be -----
{
  // 加进 / 移到 / ★ as the wanted groups.
  assert.deepStrictEqual(plain(t.regrouped([7], 7, 8)), [8], "move");
  assert.deepStrictEqual(plain(t.regrouped([7], null, 8)), [7, 8], "copy");
  assert.deepStrictEqual(plain(t.regrouped([7, 8], null, 8)), [7, 8], "already there");
  assert.deepStrictEqual(plain(t.regrouped([-10, 7], -10, 0)), [7], "out of 特别关注 to 默认分组");
  assert.deepStrictEqual(plain(t.regrouped([], 0, 7)), [7], "from 默认分组");
  // B站's groups are tags on an UP: what is no move adds one more group, and the words say so.
  assert.strictEqual(t.groupMoveLabel(7, false, { groups: [{ id: 7, name: "数码" }] }), "加进「数码」");
  assert.strictEqual(t.groupMoveLabel(-10, true, { groups: [] }), "移到「特别关注」");
  assert.strictEqual(t.groupMoveLabel(-10, false, { groups: [] }), "加进「特别关注」");
  const cur = { a: [7], b: [7], c: [7, 8], d: [], e: [-10] };
  const calls = (want, mids = Object.keys(want), size) => plain(t.groupCalls(mids, (m) => cur[m], (m) => want[m], size));
  const mv = (mids, from, to) => ({ type: "follow-group-move", mids, from, to });
  // A copy is copyUsers (from []); UP 主 already there send nothing.
  assert.deepStrictEqual(calls({ a: [7, 9], b: [7, 9], c: [7, 8, 9], d: [9], e: [-10, 9] }), [mv(["a", "b", "c", "d", "e"], [], [9])], "one request per (from, to)");
  assert.deepStrictEqual(calls({ a: [7], c: [7, 8] }), [], "no change, no request");
  // A move: from what leaves to what joins.
  assert.deepStrictEqual(calls({ a: [9], b: [9], c: [8, 9] }), [mv(["a", "b", "c"], [7], [9])]);
  // Leaving with nothing joining: to what is left (B站's own way out of 特别关注), else 默认分组 (0).
  assert.deepStrictEqual(calls({ c: [8], a: [] }), [mv(["c"], [7], [8]), mv(["a"], [7], [0])]);
  assert.deepStrictEqual(calls({ e: [] }), [mv(["e"], [-10], [0])], "★ off");
  assert.deepStrictEqual(calls({ d: [-10] }), [mv(["d"], [], [-10])], "★ on");
  // At most size UP 主 per request.
  assert.deepStrictEqual(calls({ a: [9], b: [9] }, ["a", "b"], 1), [mv(["a"], [7], [9]), mv(["b"], [7], [9])]);
  // U: the same function from now back to before.
  const after = { a: [9], c: [8, 9] };
  assert.deepStrictEqual(plain(t.groupCalls(["a", "c"], (m) => after[m], (m) => cur[m])), [mv(["a", "c"], [9], [7])]);
}

// ----- 关注's own AI settings: first use copies 收藏夹's, then they are independent -----
{
  const triage = { triageAiBatchSize: 15, triageIntervalSec: 2, triageAiNewTagMax: 3, triageAiRemoveTags: true };
  const first = plain(t.followAiSettings(undefined, triage));
  assert.deepStrictEqual(first.value, { batchSize: 15, intervalSec: 2, newTagMax: 3, allowRemove: true }, "seeded from 收藏夹");
  assert.deepStrictEqual(first.seed, first.value, "the seed is stored");
  assert.strictEqual(t.followAiSettings(undefined, { ...triage, triageAiBatchSize: 7 }).value.batchSize, 7, "收藏夹's own AI 打标签 batch size, once it has one");
  assert.strictEqual(t.followAiSettings(undefined, { ...triage, triageAiBatchSize: null }).value.batchSize, 30, "else 关注's default: the removed 标题粗看 batch size is no fallback");
  assert.deepStrictEqual(plain(t.followAiSettings(undefined, null)).value, { batchSize: 30, intervalSec: 8, newTagMax: 5, allowRemove: false }, "global defaults without 收藏夹 settings");
  const own = { batchSize: 40, intervalSec: 0, newTagMax: 0, allowRemove: false };
  const later = plain(t.followAiSettings(own, { ...triage, triageAiNewTagMax: 9 }));
  assert.deepStrictEqual(later, { value: own, seed: null }, "a stored 关注 value wins; 收藏夹 changes do not leak in");
  assert.deepStrictEqual(plain(t.followAiSettings({ batchSize: 500, intervalSec: -3, newTagMax: "x" }, null)).value, { batchSize: 100, intervalSec: 8, newTagMax: 5, allowRemove: false }, "clamped");
  // The requests use 关注's values
  const { batches, intervalMs } = plain(t.aiRequests(["a", "b", "c", "d", "e"], { batchSize: 2, intervalSec: 3, newTagMax: 1, allowRemove: false }, "分", [], true, "filter"));
  assert.deepStrictEqual(batches.map((b) => b.mids), [["a", "b"], ["c", "d"], ["e"]]);
  assert.ok(batches.every((b) => b.type === "follow-ai-tag" && b.maxNewTags === 1 && b.allowRemove === true && b.instruction === "分" && b.scope === "filter"));
  assert.strictEqual(intervalMs, 3000);
  assert.deepStrictEqual(plain(t.normDays("", "")), { followSlowDays: 90, followDeadDays: 365 });
  assert.deepStrictEqual(plain(t.normDays("400", "100")), { followSlowDays: 400, followDeadDays: 401 });
  assert.deepStrictEqual(plain(t.normDays("1", "99999")), { followSlowDays: 90, followDeadDays: 3651 }, "below the minimum is the default, above the maximum the maximum");
  assert.deepStrictEqual(plain(t.normDays("-5", "x")), { followSlowDays: 90, followDeadDays: 365 }, "negative or not a number is the default");
  assert.deepStrictEqual(plain(t.normDays("90", "-5")), { followSlowDays: 90, followDeadDays: 365 }, "a negative 断更 is the default, not 慢更 + 1");
  assert.deepStrictEqual(plain(t.normDays("5000", "3")), { followSlowDays: 3650, followDeadDays: 3651 }, "断更 stays a day past 慢更");
  assert.strictEqual(t.settingsProblem("90", "90"), "断更的天数要比慢更的天数大");
  assert.strictEqual(t.settingsProblem("120", "60"), "断更的天数要比慢更的天数大");
  assert.strictEqual(t.settingsProblem("", ""), "");
  assert.strictEqual(t.settingsProblem("30", "200"), "");
  assert.deepStrictEqual([t.settingsProblem("abc", "200"), t.settingsProblem("400", "x")], ["", "断更的天数要比慢更的天数大"], "not a number: its default");
}

assert.deepStrictEqual([t.dirLabel("last", "desc"), t.dirLabel("follow", "asc"), t.dirLabel("fans", "desc"), t.dirLabel("fans", "asc")], ["新→旧", "旧→新", "从多到少", "从少到多"]);

// ----- tagging from 动态: deferred removal (the picker itself is tag-picker.selftest.js) -----
{
  const D = { ...base(), tags: [{ id: "g", name: "游戏" }, { id: "s", name: "生活" }], map: { b: ["g"] } };
  const U = { side: "all", tagState: "untagged" };

  // 未打标签: tagging 「a」 with the picker open keeps a's cards until it closes
  const items = [{ bvid: "1", mid: "a" }, { bvid: "2", mid: "a" }, { bvid: "3", mid: "c" }, { bvid: "4", mid: "b" }];
  const keep = new Set(t.feedList(items, D, U, null).filter((it) => it.mid === "a").map((it) => it.bvid));
  assert.deepStrictEqual([...keep], ["1", "2"]);
  const tagged = { ...D, map: { b: ["g"], a: ["s"] } };
  assert.deepStrictEqual(t.feedList(items, tagged, U, keep).map((it) => it.bvid), ["1", "2", "3"], "open: a's cards stay");
  assert.deepStrictEqual(t.feedList(items, tagged, U, null).map((it) => it.bvid), ["3"], "closed: they leave");
  assert.strictEqual(t.feedLeaving(items, tagged, U, keep).length, 2, "the toast counts the cards that left");
  assert.strictEqual(t.feedLeaving(items, D, U, keep).length, 0, "nothing ticked → nothing leaves");
  // keep never adds cards that were not showing (b is in 游戏, not 未打标签)
  assert.deepStrictEqual(t.feedList(items, D, U, new Set(["1"])).map((it) => it.bvid), ["1", "2", "3"]);
  // ticking a tag into the filtered one shows the UP's other cards at once
  assert.deepStrictEqual(t.feedList(items, tagged, { side: "all", tags: new Set(["s"]) }, new Set()).map((it) => it.bvid), ["1", "2"]);
}

// J / K over the cards on screen; U gives the touched UPs their tags back and leaves the rest
{
  assert.strictEqual(t.stepIn([], "", 1), "");
  assert.strictEqual(t.stepIn(["a", "b", "c"], "", 1), "a", "none current: J starts at the top");
  assert.strictEqual(t.stepIn(["a", "b", "c"], "a", 1), "b");
  assert.strictEqual(t.stepIn(["a", "b", "c"], "c", 1), "c", "stops at the end");
  assert.strictEqual(t.stepIn(["a", "b", "c"], "b", -1), "a");
  assert.strictEqual(t.stepIn(["a", "b", "c"], "a", -1), "a", "stops at the top");
  // T4: while a refresh runs the cards keep their order; newly listed ones go last, gone ones leave.
  assert.deepStrictEqual(plain(t.keptOrder(["c", "new", "a", "b"], ["a", "b", "c"])), ["a", "b", "c", "new"]);
  assert.deepStrictEqual(plain(t.keptOrder(["c", "a"], ["a", "b", "c"])), ["a", "c"]);
  assert.ok(/if \(syncing\(D\.jobs\) && F\.order\) list = keptOrder\(list, F\.order\);/.test(source) && /function fromTop\(\) \{[^}]*F\.order = null;/.test(source), "kept while syncing, sorted again on a new list or sort");
  assert.strictEqual(t.stepIn(["a", "b"], "gone", -1), "a", "a current card that left the list: back to the top");

}

// One keydown handler for the page (收藏夹's onKey, fav-*.js): follow.js hands it its keys, and 收藏夹 knows no 关注 ids.
{
  assert.ok(!/addEventListener\("keydown"/.test(source), "follow.js has no page-wide keydown listener");
  assert.ok(source.includes("T.setModeKeys("), "follow.js registers its keys");
  assert.ok(!/fw[A-Z]/.test(PS.text(PS.favorites)), "收藏夹 names no 关注 element");
}

// G5 / L2 / A5: 关注's B站 writes are a second writes.js adapter on 关注's own runs: one by one with a gap, on B站限流 the
// pill keeps its line and counts down 90 s, then the same request goes again; 停止 keeps what went through. Its lane is
// its own, so a 收藏夹 batch never blocks it.
(async () => {
  for (const f of ["runs.js", "writes.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, f), "utf8"), ctx);
  const code = source.slice(source.indexOf("const runs = MdgRuns.create("), source.indexOf("async function unfollow("));
  const env = { F: { sel: new Set(["1", "2", "3"]) }, toasts: [], sent: [], answers: [], clock: 0, waits: [], gaps: [] };
  // The real runs.js on a fake clock: a sleep moves it on at once, or stops once ok() turns false.
  const MdgRuns = {
    create: (o) => ctx.MdgRuns.create({
      ...o,
      now: () => env.clock,
      async sleep(ms, ok = () => true) {
        if (ms === 1000 && !env.waiting) env.gaps.push(ms);
        for (let left = ms; left > 0 && ok(); left -= 100) (env.clock += 100), await new Promise((r) => setImmediate(r));
      }
    })
  };
  const T = { hold: () => null };
  const run = new Function("env", "MdgRuns", "MdgWrites", "UI", "T", "MdgErrors", `const { F } = env; const D = {}; const AI = {}; const PHASE = {}; const nowSec = () => env.clock / 1000;
    const send = async (c) => (env.sent.push(c.mid), env.answers.shift() || { ok: true });
    const toast = (m) => env.toasts.push(m); const load = async () => {}; const rows = new Map(); const sideMids = () => []; const outKind = () => ""; const render = () => {}; const renderSel = () => {}; const renderFoot = () => {};
    let runs;
    const renderSync = () => { const w = runs?.get("follow-write")?.wait; env.waiting = Boolean(w); if (w) env.waits.push(runs.pill(["follow-write"]).text); if (env.sent.length >= env.stopAfter) (env.stopAfter = Infinity), W.stop(); };
    ${code.replace("const runs = ", "runs = ")}; return { relationRun, W, runs };`);
  const fns = run(env, MdgRuns, ctx.MdgWrites, ctx.TriageUi, T, ctx.MdgErrors);
  const calls = ["1", "2", "3"].map((mid) => ({ mid }));
  env.answers = [{ ok: true }, { ok: false, code: "THROTTLED" }, { ok: true }, { ok: true }];
  assert.strictEqual(await fns.relationRun(calls, "取消关注"), 3);
  assert.deepStrictEqual(env.sent, ["1", "2", "2", "3"], "the throttled request goes again, then the rest");
  assert.deepStrictEqual(env.gaps, [1000, 1000], "a gap between two UP 主, none after the limit's countdown");
  assert.strictEqual(env.waits[0], "取消关注中 1/3 · B站限流卡住，1:30 后重试", "the count is what went through");
  assert.ok(env.waits.length > 80 && env.waits.at(-1).endsWith("0:01 后重试"), "the pill counts down the wait");
  assert.deepStrictEqual([env.toasts, [...env.F.sel]], [["已取消关注 3 个"], []]);
  // 停止 during the wait: what went through stays, the run says how far it got.
  Object.assign(env, { sent: [], toasts: [], waits: [], stopAfter: 2, answers: [{ ok: true }, { ok: false, code: "THROTTLED" }] });
  assert.strictEqual(await fns.relationRun(calls, "取消关注", { quiet: true }), 1);
  assert.deepStrictEqual(env.sent, ["1", "2"]);
  assert.deepStrictEqual(env.toasts, ["已停止取消关注：完成 1 个，未完成 2 个"]);
  // A failure stops there and says which; the lane is free after it.
  Object.assign(env, { sent: [], toasts: [], stopAfter: Infinity, answers: [{ ok: true }, { ok: false, error: "-352" }] });
  assert.strictEqual(await fns.relationRun(calls, "重新关注"), 1);
  assert.deepStrictEqual([env.toasts, fns.W.busy()], [["重新关注第 2 个时出错：-352（前 1 个已完成）"], ""]);
  // A group request B站 took but for some UP 主 (data.skipped): they are not counted as done, also not for U.
  Object.assign(env, { sent: [], toasts: [], answers: [{ ok: true, data: { skipped: [{ mid: "b", error: "账号已注销" }] } }] });
  const skipped = [];
  assert.strictEqual(await fns.relationRun([{ mids: ["a", "b", "c"] }], "移到「X」", { skipped }), 2);
  assert.deepStrictEqual([env.toasts, skipped.map((x) => x.mid)], [["已移到「X」 2 个"], ["b"]]);
  assert.ok(!/过一会儿再试/.test(source), "no 「过一会儿再试」 without a countdown");
  assert.ok(!/F\.busy/.test(source), "the write running is W's, not page state");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

// The tag row's buttons open the shared dialogs (tag-dialogs.js) with 关注's adapters: 标签管理 → 标签管理, ✦ AI 打标签
// (and 查看 in the progress pill, data-fw="ai") → AI 打标签. 关注 draws no tag dialog of its own.
{
  assert.ok(source.includes('else if (act === "ai") openAi();') && source.includes('else if (act === "tags") openManage();'), "each button its own dialog");
  assert.ok(source.includes("const openManage = () => TagDialogs.manage.open(manageTags);") && /async function openAi\(\) \{[^}]*\}\s*TagDialogs\.ai\.open\(aiTags\);/.test(source));
  assert.ok(/const manageTags = tagStore\.manage\(/.test(source) && /who: WHO,/.test(source) && /const aiTags = \{\s*who: WHO[\s\S]*?manage: manageTags,/.test(source), "关注's adapters, linked");
  assert.ok(!/<dialog id="fwTagsDialog"|data-fwmode/.test(source), "no combined 「UP 主标签」 dialog");
}

// The refresh's phase (follow_jobs.state) moves only along SYNC_STEPS; every cell the table leaves empty is refused and
// writes nothing (syncTo gives null), so a late tick cannot wake a stopped job, nor a hold land on a finished one.
{
  const states = ["idle", "running", "holding", "stopped", "failed", "done"];
  const forbidden = [];
  for (const event of Object.keys(t.SYNC_STEPS)) for (const state of states) if (!t.SYNC_STEPS[event][state]) forbidden.push([event, state]);
  assert.deepStrictEqual(forbidden, [
    ["hold", "idle"], ["hold", "stopped"], ["hold", "failed"], ["hold", "done"],
    ["tick", "idle"], ["tick", "stopped"], ["tick", "failed"], ["tick", "done"],
    ["stop", "idle"], ["stop", "stopped"], ["stop", "failed"], ["stop", "done"],
    ["fail", "idle"], ["fail", "stopped"], ["fail", "failed"], ["fail", "done"],
    ["finish", "idle"], ["finish", "stopped"], ["finish", "failed"], ["finish", "done"]
  ], "the forbidden transitions, each tried below");
  const to = (job, event, fields) => plain(t.syncTo(job, event, fields));
  for (const [event, state] of forbidden) assert.strictEqual(to({ state, done: 3 }, event, { beat: 9 }), null, `${event} from ${state} is refused`);
  // A phase takes its own data with it: a hold does not outlive holding, an error does not outlive failed.
  const held = to({ state: "running", done: 3, cursor: { phase: "arc" } }, "hold", { hold: { until: 99, why: "throttled" } });
  assert.deepStrictEqual(held, { state: "holding", done: 3, cursor: { phase: "arc" }, hold: { until: 99, why: "throttled" } });
  assert.deepStrictEqual(to(held, "tick", { done: 4 }), { state: "running", done: 4, cursor: { phase: "arc" } }, "a tick ends the hold");
  const failed = to(held, "fail", { error: "风控", errorCode: "THROTTLED" });
  assert.deepStrictEqual(failed, { state: "failed", done: 3, cursor: { phase: "arc" }, error: "风控", errorCode: "THROTTLED" }, "failed keeps the cursor to continue from");
  assert.deepStrictEqual(to(failed, "start", { startedAt: 7 }), { state: "running", done: 3, cursor: { phase: "arc" }, startedAt: 7 }, "a start clears the error");
  assert.deepStrictEqual(to({ state: "done", finishedAt: 5 }, "start", {}), { state: "running" }, "and the finish");
  assert.deepStrictEqual(to({ state: "running" }, "stop"), { state: "stopped" });
  assert.strictEqual(to({ state: "holding", hold: { until: 1 } }, "start").hold, undefined, "a worker restart (start from a stored hold) drops the hold");
  assert.deepStrictEqual(to(undefined, "start", { startedAt: 1 }), { state: "running", startedAt: 1 }, "no job yet is idle");
}

// A follow_jobs stored by the release before state (running / hold / error / finishedAt side by side) reads as one phase.
{
  const old = (j) => plain(t.syncJob(j));
  assert.deepStrictEqual(old(undefined), { state: "idle" });
  assert.deepStrictEqual(old({ running: false }), { state: "idle" });
  assert.deepStrictEqual(old({ running: true, phase: "list", step: "", done: 1, total: 3, startedAt: 10, hold: null, error: null, errorCode: null, finishedAt: null }), { state: "running", phase: "list", step: "", done: 1, total: 3, startedAt: 10 });
  assert.deepStrictEqual(old({ running: true, phase: "arc", startedAt: 10, hold: { until: 99, why: "offline" } }), { state: "holding", phase: "arc", startedAt: 10, hold: { until: 99, why: "offline" } });
  assert.deepStrictEqual(old({ running: false, startedAt: 10, cursor: { phase: "arc" }, hold: null }), { state: "stopped", startedAt: 10, cursor: { phase: "arc" } }, "stopped: started, not finished, no error");
  assert.deepStrictEqual(old({ running: false, startedAt: 10, cursor: { phase: "feed" }, error: "风控", errorCode: "THROTTLED", hold: null }), { state: "failed", startedAt: 10, cursor: { phase: "feed" }, error: "风控", errorCode: "THROTTLED" });
  assert.deepStrictEqual(old({ running: false, startedAt: 10, finishedAt: 20, lastFinishedAt: 20, step: "", cursor: null, hold: null, slowUntil: 30 }), { state: "done", startedAt: 10, step: "", cursor: null, slowUntil: 30, finishedAt: 20 }, "lastFinishedAt (never read) is dropped");
  assert.deepStrictEqual(old({ running: false, error: "x" }), { state: "failed", error: "x", errorCode: null });
  const cur = { state: "done", finishedAt: 20 };
  assert.strictEqual(t.syncJob(cur), cur, "the current shape passes through");
  assert.ok(t.syncing({ state: "running" }) && t.syncing({ state: "holding" }) && !t.syncing({ state: "stopped" }) && !t.syncing(undefined));
}

// 刷新 then 动态: a finished sync drops the loaded feed, so the next look reads it again.
{
  assert.ok(t.syncFinished({ state: "running" }, { state: "done", finishedAt: 5 }));
  assert.ok(!t.syncFinished({ state: "done", finishedAt: 5 }, { state: "done", finishedAt: 5, slowUntil: 6 }), "a data patch of the same job is not a finish");
  assert.ok(!t.syncFinished({ state: "running" }, { state: "stopped" }), "stopped is not a finish");
  assert.ok(t.syncFinished({ running: true, finishedAt: null }, { running: false, finishedAt: 5 }), "the last release's shape too");
  // T7: it marks 视频投稿 stale, read anew on the next visit (feedOnEnter), not cleared under the pages being looked at.
  assert.ok(/if \(syncFinished\(fc\.jobs\?\.oldValue, fc\.jobs\?\.newValue\) && F\.feed\) F\.feed\.stale = true;/.test(source) && /F\.feed\.stale \|\|/.test(source), "the page marks F.feed stale on it");
}

// The deep link's hash is dropped once read: the same tag clicked again changes the hash again (the worker sets it), and a
// reload in 收藏夹 does not jump back to 关注.
assert.ok(/if \(!\/\^follow\(&\|\$\)\/\.test\(h\)\) return false;\s*history\.replaceState\(null, "", location\.pathname \+ location\.search\);/.test(source), "followHash drops the hash");

// #follow&up=<mid> (the B站 tag picker's button) clears what could hide the card, then makes it current.
assert.ok(/if \(up \|\| tag\) \{\s*const side = !tag && rows\.has\(up\) && outKind\(rows\.get\(up\)\) \? "out" : "all";[\s\S]*?F\.tab = "ups";\s*F\.side = side;[\s\S]*?F\.status = F\.tagState = F\.source = F\.kind = F\.q = "";[\s\S]*?F\.tags = new Set\(tag && /.test(source), "followHash clears the filters for up and tag");
assert.ok(/render\(\);\s*if \(up\) \{\s*setCur\(up, false\);\s*E\.list\.querySelector\("\.fw-up\.focused"\)\?\.scrollIntoView\(\{ block: "center" \}\);/.test(source), "followHash makes the UP current, centered");


// B站 writes and U (DESIGN 产品决策 · 改 B站 的操作和撤销): a single 重新关注 has no confirm and U unfollows again with its 已取消关注 record; batch
// 特别关注 is one step that asks before U; single 取消关注 keeps its confirm.
{
  const fn = (name) => source.slice(source.indexOf(`function ${name}(`), source.indexOf("\n}\n", source.indexOf(`function ${name}(`)));
  const re = fn("refollow");
  assert.ok(re.indexOf("mids.length === 1") < re.indexOf("askConfirm") && /act: 2, gone/.test(re) && re.includes("已在 B站重新关注「"), "single 重新关注: no confirm, U with the record");
  assert.ok(fn("pushWriteUndo").includes("ask: done.length > 1 ? ask : null"), "U asks for 2+ only");
  assert.ok(/async function unfollow[\s\S]*?askConfirm/.test(source), "取消关注 still asks");
}

// 关注分组 on B站 (DESIGN 产品决策 · 改 B站 的操作和撤销): move / copy / ★ go through regroup, one undo step of only what B站 confirmed; a batch's
// confirm is the 移动 / 复制 dialog titled 在 B站…; 删除 always asks, says where the members go, and drops the group steps.
{
  const fn = (name) => source.slice(source.indexOf(`function ${name}(`), source.indexOf("\n}\n", source.indexOf(`function ${name}(`)));
  const rg = fn("regroup");
  assert.ok(rg.includes("mids.filter((m) => !rows.get(m)?.closed)") && /relationRun\(calls, label, \{ quiet: true, skipped \}\)/.test(rg) && /if \(skipped\.length\) \{[\s\S]*?askConfirm\([^\n]*\{ alone: true \}\)/.test(rg), "closed accounts and the ones B站 left out are listed after, still selected");
  assert.ok(/back: \(\) => groupCalls\(done, \(m\) => groupsOf\(m, D\), \(m\) => before\[m\]\)/.test(rg) && /ask: \[`在 B站撤销/.test(rg) && rg.includes("groups: true"), "U puts back the groups they had, asked for 2+");
  assert.ok(/async function starOne\(mid\) \{[\s\S]*?await regroup\(\[mid\],[^\n]*SPECIAL/.test(source), "★ is a move of group -10");
  const mc = fn("moveOrCopy");
  assert.ok(/UI\.askTransfer\(\{\s*title: `在 B站把这 \$\{mids\.length\} 个 UP 主\$\{verb\}分组`,\s*n: mids\.length,\s*hows: \[how\],\s*verbs: \{ copy: "加进", move: "移到" \},/.test(mc), "the batch confirm: 在 B站…, the count on its one button, in 关注's words");
  assert.ok(mc.indexOf("createGroup(") < mc.indexOf("regroup("), "新建分组… first");
  assert.ok(mc.includes("const label = groupMoveLabel(to, move, D);"), "toast and U use the same words");
  const del = fn("deleteGroup");
  assert.ok(/askConfirm\([\s\S]*?\);\s*if \(!ok\) return;\s*if \(W\.busy\(\)\)[^\n]*\n\s*const r = await send\(\{ type: "follow-group-delete"/.test(del) && del.includes("默认分组") && del.includes("不能按 U 撤销") && del.includes("T.dropModeUndo((step) => step.groups)"), "删除: confirm first, members → 默认分组, no U");
  assert.ok(/T\.pushUndo\(\{\s*kind: "mode",\s*groups: true,\s*undo: async \(\) => \(\(await renameGroup\(\{ id: g\.id, name \}, old, true\)\)/.test(fn("renameGroup")), "改名: U renames back");
  assert.ok(!/follow-special|data-fw="special-|side-note|只读，在 B站 改/.test(source), "no 特别关注 toggle of its own, no read-only note");
}


// The player's T / Esc reach 关注 through 收藏夹's one message listener (modeKeys), as page keys do.
assert.ok(!/addEventListener\("message"/.test(source), "follow.js has no message listener of its own");

// 已取消关注 is a filter like the others: the selection stays, the ones not listed show as 「另有 N 个被筛选隐藏」.
assert.ok(source.includes("for (const m of [...F.sel]) if (!rows.has(m)) F.sel.delete(m);"), "renderUps drops only UP 主 that are gone from the data");

// Rows 3 and 4 (DESIGN 产品决策 · 分拣台): row 3's groups AND together, one pick each, and each group counts with its own pick left out;
// row 4's tags AND, counted with row 4's picks left out; 全部 counts row 3 cleared.
{
  const D = base();
  D.list = { list: ["1", "2", "3", "4", "5"] };
  D.people = Object.fromEntries(D.list.list.map((m) => [m, { name: m }]));
  D.last = { since: ago(95), map: { 1: ago(1), 2: ago(2), 3: ago(200), 4: ago(300) } }; // 5: 待查
  D.tags = [{ id: "a" }, { id: "b" }];
  D.map = { 1: ["a"], 2: ["a", "b"], 3: ["b"] };
  const rows = new Map(D.list.list.map((m) => [m, t.upRow(m, D, now, { slowDays: 90, deadDays: 365 })]));
  const v = (f) => plain(t.visibleUps(D, rows, { side: "all", q: "", ...f }));
  const all = new Set(["2", "3"]);
  let r = v({ status: "active", tagState: "tagged", recentAll: all });
  assert.deepStrictEqual(r.list.sort(), ["1", "2"], "活跃 AND 已打标签");
  assert.deepStrictEqual([r.counts.active, r.counts.slow, r.counts.stale || 0], [2, 1, 0], "更新状态 counts keep 已打标签, drop their own pick");
  assert.deepStrictEqual([r.counts.tagged, r.counts.untagged], [2, 0], "未打标签 / 已打标签 keep 活跃, drop their own pick");
  assert.deepStrictEqual([r.counts[""], r.counts.recent], [3, 1], "row 3's 全部 = row 3 cleared, row 4's 已打标签 applied; AI 刚打的 counted under the other picks");
  assert.strictEqual(r.counts.tagAll, 2, "row 4's 全部 = row 4 cleared, 活跃 applied");
  assert.deepStrictEqual(r.counts.tags, { a: 2, b: 1 }, "row 4 counts the listed UP 主");
  r = v({ tags: new Set(["a", "b"]), recentAll: all });
  assert.deepStrictEqual(r.list, ["2"], "row 4: AND");
  assert.deepStrictEqual(r.counts.tags, { a: 2, b: 2 }, "row 4's counts leave its own picks out");
  assert.strictEqual(r.counts[""], 1, "全部 keeps row 4");
  r = v({ recent: all, recentAll: all, status: "stale" });
  assert.deepStrictEqual(r.list, [], "AI 刚打的 AND 待查");
  assert.strictEqual(r.counts.recent, 0);
  assert.strictEqual(r.counts.stale || 0, 0, "待查 counted under AI 刚打的");
  // 待查 is always there (dimmed at 0), under its short name; the full name is its tooltip.
  assert.deepStrictEqual(plain(t.STATUS.find(([id]) => id === "stale")), ["stale", "待查"]);
  assert.ok(source.includes('UI.stateGroup("更新状态", STATUS.slice(1).map(') && source.includes("慢更或断更 · 待查："), "every 更新状态 pill is drawn; 待查 has the full name in its title");
  // 视频投稿: row 3 by the video's UP; counts as above.
  const items = [{ bvid: "x", mid: "1", title: "甲" }, { bvid: "y", mid: "2", title: "乙" }, { bvid: "z", mid: "4", title: "丙" }];
  const c = plain(t.feedCounts(items, D, { side: "all", q: "", tagState: "tagged", tags: new Set(["b"]) }));
  assert.deepStrictEqual(c, { tagAll: 3, tagged: 1, untagged: 0, tags: { a: 2, b: 1 }, have: ["a", "b"] }, "视频投稿 has no row 3: row 4's 全部 counts with row 4 cleared");
}

// B12: the sidebar item is remembered with the rest of the view and checked against the data on load.
assert.deepStrictEqual(plain(t.viewRecord({ mode: "follow", tab: "ups", sort: "last", dir: "desc", side: "g:7", q: "x" })), { mode: "follow", tab: "ups", sort: "last", dir: "desc", side: "g:7" });
assert.strictEqual(t.viewRecord({ mode: "follow", tab: "feed", sort: "last", dir: "desc", fsort: "random", side: "all" }).fsort, "random", "视频投稿's sort is remembered");

// 视频投稿's sort: 更新时间 is the loaded order; 随机 shuffles, then shuffles each new page in at the bottom.
{
  const v = (...ids) => ids.map((bvid) => ({ bvid }));
  const ids = (r) => r.items.map((it) => it.bvid).join("");
  const rev = () => 0; // Fisher–Yates with j = 0 every step
  assert.deepStrictEqual(plain(t.feedOrdered(v("a", "b"), "time", ["b", "a"])), { items: v("a", "b"), order: null }, "更新时间 ignores and drops 随机's order");
  const r = t.feedOrdered(v("a", "b", "c"), "random", null, rev);
  assert.strictEqual(ids(r), "bca");
  const r2 = t.feedOrdered(v("a", "b", "c", "d", "e"), "random", r.order, rev);
  assert.strictEqual(ids(r2), "bcaed", "shown cards stay put; the new page is shuffled on its own below");
  assert.strictEqual(ids(t.feedOrdered(v("a", "b"), "random", ["x", "b", "a"])), "ba", "videos no longer loaded drop out");
  const all = t.shuffled([1, 2, 3, 4, 5]);
  assert.deepStrictEqual([...all].sort(), [1, 2, 3, 4, 5], "a shuffle keeps every item");
}
assert.ok(source.includes('if (typeof view?.side === "string") F.side = view.side === "special" ? `g:${SPECIAL}` : view.side === "gone" ? "out" : view.side;') && /function pickSide\(id\) \{[^}]*saveView\(\);/.test(source), "restored on load, saved on every pick");
// B13: I = ✦ AI 打标签 (or why not), O / Enter plays the current UP's newest video that has a bvid.
assert.strictEqual(t.latestBvid({ titles: [{ t: "a" }, { t: "b", bvid: "BV2" }, { t: "c", bvid: "BV3" }] }), "BV2");
assert.strictEqual(t.latestBvid({ titles: [{ t: "a" }] }), "");
assert.strictEqual(t.aiBlocked("ups", "all"), "");
assert.ok(t.aiBlocked("feed", "all") && t.aiBlocked("ups", "out"), "视频投稿 and 已出分拣范围 say why");
{
  const key = source.slice(source.indexOf("function followKey("), source.indexOf("T.setModeKeys"));
  assert.ok(key.includes('key === "i") aiReason() ? toast(aiReason()) : openAi()') && /key === "o" \|\| key === "Enter"\) && shown\.includes\(F\.cur\)\) \{\s*const bvid = latestBvid\(rows\.get\(F\.cur\)\);\s*bvid \? play\(bvid\)/.test(key), "followKey has I and O / Enter");
}
// B15: 「允许 AI 去掉已有标签」 is kept in follow_ai_settings, as 收藏夹 keeps its own.
assert.deepStrictEqual(plain(t.withAllowRemove({ batchSize: 10, intervalSec: 2, newTagMax: 1, allowRemove: false }, true)), { batchSize: 10, intervalSec: 2, newTagMax: 1, allowRemove: true });

// The 关注 tab is 视频投稿 (we read only B站's video posts, which B站 itself calls 视频投稿): no page text says 动态.
// Comments may; B站 page scripts outside triage/ talk about B站's own 动态 page.
for (const f of ["triage/triage.html", ...PS.triage, "triage/follow-bg.js", "triage/shared.js"]) {
  const text = PS.read(f).replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.ok(!text.includes("动态"), `${f} still says 动态 to the user`);
}

console.log("follow selftest: all passed");

// ----- wording written once (H3, H6, H7) -----
{
  // The sync pill's button says what row 3's says: 暂停刷新, as 收藏夹's pill says 暂停粗看.
  assert.ok(source.includes('sync: { attrs: "data-fw-stop", label: STOP_SYNC }') && source.includes('const STOP_SYNC = "暂停刷新";'), "pill says 暂停刷新");
  // The CSV hint and the group-name cap each have one constant.
  for (const s of ["名字、标签、更新状态、最后投稿、粉丝数", "最多 16 个字", "> 16", '"16"', "newMax: 16"]) assert.strictEqual(source.split(s).length - 1, s === "名字、标签、更新状态、最后投稿、粉丝数" ? 1 : 0, s);
}

// ----- the 收藏夹 player's UP 标签 line finds its UP -----
{
  const rows = new Map([["7", { mid: "7", name: "新名字" }], ["8", { mid: "8", name: "乙" }]]);
  assert.strictEqual(t.favUpMid({ mid: "7", name: "旧名字" }, rows), "7", "the mid wins over a renamed UP");
  assert.strictEqual(t.favUpMid({ mid: "9", name: "乙" }, rows), "", "a mid not followed is not matched by name");
  assert.strictEqual(t.favUpMid({ mid: "", name: "乙" }, rows), "8", "an item saved before mids falls back to the name");
  assert.strictEqual(t.favUpMid({ mid: "", name: "" }, rows), "");
  assert.strictEqual(t.favUpMid(null, rows), "");
}

// ----- 关注 through the page: fav-*.js, triage.js and follow.js (as triage.html loads them) on a stub DOM -----
// setup(ctx) runs before follow.js. FW is what follow.js keeps to itself and the tests read or drive.
async function followPage({ store = {}, sync = {}, handlers = {}, setup = () => {} } = {}) {
  const els = new Map();
  // An element: what the code sets is kept, listeners per type (fire); anything else is a no-op.
  function elem(id = "") {
    const L = {};
    const cls = new Set();
    const o = {
      id, L, hidden: false, disabled: false, dataset: {}, style: { setProperty() {} }, innerHTML: "", textContent: "", value: "", scrollTop: 0, title: "",
      classList: { toggle: (c, on = !cls.has(c)) => (on ? cls.add(c) : cls.delete(c), on), add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
      addEventListener: (type, f) => (L[type] ||= []).push(f),
      querySelector: () => elem(),
      querySelectorAll: () => [],
      closest: () => null,
      contentWindow: {}
    };
    return new Proxy(o, {
      get: (x, k) => (k in x ? x[k] : typeof k === "symbol" ? undefined : k === "lastChild" ? (x[k] = elem()) : () => {}),
      set: (x, k, v) => ((x[k] = v), true)
    });
  }
  const $ = (id) => els.get(id) || els.set(id, elem(id)).get(id);
  const winL = {};
  const sent = [];
  const toasts = [];
  const asked = [];
  const picks = [];
  class Observer { observe() {} disconnect() {} }
  const ctx = vm.createContext({
    console, structuredClone, TextEncoder, URLSearchParams, AbortController, clearTimeout,
    setTimeout: (f, ms) => setTimeout(f, Math.min(ms || 0, 5)),
    setInterval: () => 0,
    clearInterval() {},
    ResizeObserver: Observer, MutationObserver: Observer, IntersectionObserver: Observer,
    CSS: { escape: (x) => x },
    getSelection: () => ({ isCollapsed: true, removeAllRanges() {} }),
    location: { hash: "", pathname: "/triage.html", search: "" },
    history: { replaceState() {} },
    TagDialogs: { manage: { open() {}, isOpen: () => false }, ai: { open() {}, isOpen: () => false, render() {}, progress() {} } },
    document: { body: elem("body"), getElementById: (id) => (id === "tagPicker" ? null : $(id)), querySelector: () => null, querySelectorAll: () => [], createElement: () => elem(), addEventListener() {} },
    window: { addEventListener: (type, f) => (winL[type] ||= []).push(f), open() {} },
    chrome: {
      runtime: { id: "test", sendMessage: (msg, cb) => (sent.push(msg), Promise.resolve((handlers[msg.type] || (() => ({ ok: true })))(msg)).then(cb)) },
      tabs: { getCurrent: async () => ({}) },
      storage: {
        local: {
          get: async (k) => Object.fromEntries([].concat(k).filter((x) => x in store).map((x) => [x, structuredClone(store[x])])),
          set: async (o) => void Object.assign(store, structuredClone(o)),
          remove: async (keys) => [].concat(keys).forEach((k) => delete store[k])
        },
        sync: {
          get: async (d) => (Array.isArray(d) || typeof d === "string" ? Object.fromEntries([].concat(d).filter((k) => k in sync).map((k) => [k, structuredClone(sync[k])])) : { ...d, ...structuredClone(Object.fromEntries(Object.entries(sync).filter(([k]) => d && k in d))) }),
          set: async (o) => void Object.assign(sync, structuredClone(o))
        },
        onChanged: { addListener() {} }
      }
    }
  });
  const html = fs.readFileSync(path.join(__dirname, "triage.html"), "utf8");
  for (const [, attrs, src] of html.matchAll(/<script([^>]*) src="([^"]+)"/g)) {
    if (!/type="module"/.test(attrs) && !src.endsWith("/tag-dialogs.js")) vm.runInContext(fs.readFileSync(path.join(__dirname, src), "utf8"), ctx);
  }
  Object.assign(ctx.TagPicker, { open: (o) => picks.push(o), close() {}, isOpen: () => false });
  const triage = fs.readFileSync(path.join(__dirname, "triage.js"), "utf8").replace(/^if \(!globalThis\.chrome\?\.runtime\?\.id\) await import.*$/m, "").replace(/^init\(\);$/m, "");
  vm.runInContext(`${triage}\n;bindEvents(); globalThis.S = S; globalThis.el = el;`, ctx);
  // 收藏夹 draws only the player's lines here (and 关注's through its hook); its toast and confirm are recorded.
  const toast = (m) => toasts.push(m);
  const askConfirm = async (title) => (asked.push(title), true);
  Object.assign(ctx, { render: () => ctx.renderViewerTags(), renderStatus() {}, toast, askConfirm });
  Object.assign(ctx.MoonTriage, { toast, askConfirm });
  setup(ctx);
  const follow = fs.readFileSync(path.join(__dirname, "follow.js"), "utf8").replace(/^import "\.\/triage\.js";.*$/m, "");
  await vm.runInContext(`(async () => {\n${follow}\n;globalThis.FW = { F, E, W, D: () => D, relationRun, pushWriteUndo, render, refollow, regroup, pickSide, aiTags, AI, manageTags, manageGroups, moveOrCopy, openSettings };\n})()`, ctx);
  const settle = async (n = 30) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 1));
  };
  await settle();
  // Real time (runs' countdowns sleep), 3 s at most.
  const until = async (ok) => {
    for (const end = Date.now() + 3000; !ok() && Date.now() < end; ) await settle(1);
  };
  const key = (k) => ctx.onKey({ key: k, target: { closest: () => null }, preventDefault() {} });
  const click = (id, sel, dataset) => ($(id).L.click || []).forEach((f) => f({ button: 0, preventDefault() {}, target: { closest: (s) => (s === sel ? { dataset, closest: () => null } : null) } }));
  return { ctx, FW: ctx.FW, $, winL, sent, toasts, asked, picks, store, sync, settle, until, key, click };
}

const p0Throttled = () => vm.runInContext("MdgErrors.TEXT.biliThrottled", ctx);
(async () => {
  const sec = Math.floor(Date.now() / 1000);
  const page = (o = {}) => ({
    follow_view: { mode: "follow", tab: "ups" },
    follow_list: { list: ["u1", "u2"] },
    follow_people: { u1: { name: "甲" }, u2: { name: "乙" } },
    follow_last: { since: sec - 95 * DAY, map: { u1: sec - DAY }, v: { u1: [{ t: "A", c: sec - DAY, bvid: "BVa" }] } },
    ...o
  });
  const feed = { ok: true, data: { items: [{ bvid: "BVb", mid: "u2", name: "乙", title: "B", at: sec - 2 * DAY }, { bvid: "BVc", mid: "u1", name: "甲", title: "C", at: sec - 3 * DAY }], offset: "", hasMore: false } };
  const feedSends = (p) => p.sent.filter((m) => m.type === "follow-feed").length;

  {
    const p = await followPage({
      store: page({ seen_BVa: [47, sec] }),
      sync: { seenShow: "both" },
      setup: (ctx) => ctx.document.body.classList.add("workbench")
    });
    const { F, E } = p.FW;
    assert.strictEqual(F.side, "pending");
    assert.ok(E.list.innerHTML.includes("看到 47%"));
    F.sel.add("u1");
    p.click("followMain", "[data-fw]", { fw: "retain" });
    await p.settle();
    assert.deepStrictEqual(p.store.follow_retained, { u1: 0 });
    const area = p.ctx.chrome.storage.local;
    const get = area.get;
    area.get = (keys) => keys === null ? Promise.resolve(structuredClone(p.store)) : get(keys);
    assert.deepStrictEqual(plain((await p.ctx.buildBackup()).follow.retained), { u1: 0 });
    assert.strictEqual(F.sel.size, 0);
    assert.ok(!E.list.innerHTML.includes("甲"));
    p.FW.pickSide("kept");
    assert.ok(E.list.innerHTML.includes("甲") && !E.list.innerHTML.includes("乙"));
    p.key("u");
    await p.settle();
    assert.deepStrictEqual(p.store.follow_retained, {});
    assert.ok(!p.sent.some((m) => m.type === "follow-relation"));
  }

  {
    let release;
    const p = await followPage({
      store: page({ follow_view: { mode: "fav" }, seen_BVa: [47, sec] }),
      setup: (ctx) => {
        ctx.document.body.classList.add("workbench");
        const get = ctx.chrome.storage.local.get;
        ctx.chrome.storage.local.get = (keys) => Array.isArray(keys) && keys.includes("follow_list")
          ? new Promise((resolve) => { release = () => resolve(get(keys)); }) : get(keys);
      }
    });
    p.click("modeSwitch", "[data-mode]", { mode: "follow" });
    p.click("modeSwitch", "[data-mode]", { mode: "fav" });
    release();
    await p.settle();
    assert.strictEqual(feedSends(p), 0, "a delayed load after leaving 关注 must not start its feed");
    p.click("modeSwitch", "[data-mode]", { mode: "follow" });
    await p.settle();
    assert.ok(!p.FW.E.list.innerHTML.includes("看到 47%"), "watch history disabled");
  }

  // S3: UP 主 and 视频投稿 share #fwList and the selection belongs to its tab: switching starts the other at its top, none picked.
  {
    const p = await followPage({ store: page(), handlers: { "follow-feed": () => feed } });
    const { F, E } = p.FW;
    F.sel.add("u1");
    E.list.scrollTop = 500;
    p.click("followMain", "[data-fwtab]", { fwtab: "feed" });
    assert.deepStrictEqual([F.tab, F.sel.size, E.list.scrollTop], ["feed", 0, 0], "switching tabs clears the selection and scrolls to the top");
  }

  // P1 (DESIGN 分拣台): row 4 lists the tags the tab's UP 主 / videos carry, row 3 aside (0 when it leaves none of them),
  // as 收藏夹's; into or out of 已出分拣范围 clears 更新状态 and AI 刚打的 too; row 4's 全部 clears row 4 only and row 3's row 3 only; a
  // card click makes the card current.
  {
    const p = await followPage({ store: page({ follow_tags: [{ id: "t1", name: "科普", color: "#111" }], follow_tag_map: { u1: ["t1"] } }), handlers: { "follow-feed": () => feed } });
    const { F, E } = p.FW;
    const chip = 'aria-label="按标签筛选 科普 0"';
    F.tagState = "untagged";
    p.FW.render();
    assert.ok(E.tagRow.innerHTML.includes(chip), `UP 主: ${E.tagRow.innerHTML}`);
    p.click("followMain", ".fw-up", { mid: "u2" });
    assert.deepStrictEqual([F.cur, F.sel.has("u2")], ["u2", true], "a card click picks it and makes it current");
    F.status = "active";
    F.recentFilter = true;
    p.FW.pickSide("out");
    assert.deepStrictEqual([F.status, F.recentFilter, F.tagState], ["", false, ""], "into 已出分拣范围 clears row 3");
    p.FW.pickSide("all");
    p.click("followMain", "[data-fwtab]", { fwtab: "feed" });
    await p.settle();
    F.tagState = "untagged";
    p.FW.render();
    assert.ok(E.tagRow.innerHTML.includes(chip), `视频投稿: ${E.tagRow.innerHTML}`);
    assert.ok(E.bar.innerHTML === "" && /^<span class="row-label">标签<\/span><span class="seg" role="group" aria-label="全部"><button type="button" data-fw-tagall aria-pressed="false">全部[^<]*<\/button><\/span><span class="seg" role="group" aria-label="按有没有标签">.*UP 未打标签/.test(E.tagRow.innerHTML), `视频投稿: no row 3, row 4 leads with 全部 and UP 未打标签: ${E.bar.innerHTML} | ${E.tagRow.innerHTML}`);
    F.status = "active";
    F.tags.add("t1");
    p.click("followMain", "[data-fw-tagall]", {});
    assert.deepStrictEqual([F.tagState, F.tags.size, F.status], ["", 0, "active"], "row 4's 全部 clears row 4 only, not UP 主's 更新状态");
    // UP 主: row 3's 全部 leaves row 4.
    p.click("followMain", "[data-fwtab]", { fwtab: "ups" });
    F.tagState = "tagged";
    p.click("followMain", "[data-fw-all]", {});
    assert.deepStrictEqual([F.tagState, F.status], ["tagged", ""], "row 3's 全部 leaves row 4");
    F.tagState = "";
    p.click("followMain", "[data-fwtab]", { fwtab: "feed" });
    await p.settle();
    // Esc with the 导出 popover open closes only the popover (the browser's), as in 收藏夹.
    p.click("followMain", "[data-play]", { play: "BVb" });
    const q = p.ctx.document.querySelector;
    p.ctx.document.querySelector = (sel) => (sel === ":popover-open" ? {} : null);
    p.key("Escape");
    p.ctx.document.querySelector = q;
    assert.strictEqual(p.ctx.S.viewing, "BVb", "Esc on the popover leaves the player open");
    p.key("Escape");
    assert.ok(!p.ctx.S.viewing, "the next Esc closes it");
  }

  // K1: every mode switch (the view restored on load, the 收藏夹 | 关注 switch) syncs the header fold right after
  // toggling body.follow-mode, and again once the mode is drawn.
  {
    const calls = [];
    const p = await followPage({ store: page(), setup: (ctx) => (ctx.TriageUi.headFold = () => () => calls.push(ctx.document.body.classList.contains("follow-mode"))) });
    assert.deepStrictEqual(calls, [true, true], "restoring 关注 on load syncs the fold in 关注");
    p.click("modeSwitch", "[data-mode]", { mode: "fav" });
    await p.settle();
    assert.deepStrictEqual(calls, [true, true, false, false], "switching to 收藏夹 syncs it in 收藏夹");
  }

  // S4 / R2: the player. T tags the playing video's UP before the 视频投稿 card under the mouse; B站's autoplay moves the
  // playing mark and its UP on (a video in 视频投稿, or in an UP card's newest posts); an UP not known: T does nothing.
  {
    const p = await followPage({ store: page({ follow_view: { mode: "follow", tab: "feed" } }), handlers: { "follow-feed": () => feed } });
    const { F } = p.FW;
    p.click("followMain", "[data-play]", { play: "BVb" });
    assert.deepStrictEqual([F.viewing, F.viewingMid, p.ctx.S.viewing], ["BVb", "u2", "BVb"]);
    F.hover = "BVc";
    p.key("t");
    assert.deepStrictEqual([plain(p.picks.at(-1)?.targets), p.picks.at(-1)?.anchor], [["u2"], "#fwViewerUp .tag-plus"], "T in the player tags the playing UP, not the hovered card's");
    const autoplay = (bvid) => p.winL.message.forEach((f) => f({ source: p.ctx.el.viewerFrame.contentWindow, origin: "https://www.bilibili.com", data: { type: "mdg-viewer-video", bvid } }));
    autoplay("BVa");
    assert.deepStrictEqual([F.viewing, F.viewingMid], ["BVa", "u1"], "a video only in an UP card's posts");
    autoplay("BVc");
    assert.deepStrictEqual([F.viewing, F.viewingMid], ["BVc", "u1"], "a 视频投稿 video");
    autoplay("BVzz");
    const n = p.picks.length;
    p.key("t");
    assert.deepStrictEqual([F.viewing, F.viewingMid, p.picks.length], ["BVzz", "", n], "an unknown UP: no line, T does nothing");
  }

  // 视频投稿 on B站限流: the foot's amber pill counts down, nothing loads meanwhile, then the same page is asked again.
  {
    let calls = 0;
    const p = await followPage({
      store: page({ follow_view: { mode: "follow", tab: "feed" } }),
      handlers: { "follow-feed": () => (++calls === 2 ? { ok: false, code: "THROTTLED" } : feed) }, // 1: setMode's warm-up
      // A second still reads 0:01 (whole seconds, rounded up) and leaves a slow machine time to look: at 400ms the
      // countdown sometimes ran out before the assertion and the pill read no time at all.
      setup: (ctx) => (ctx.TriageUi.BILI_HOLD_MS = 1000)
    });
    const { F } = p.FW;
    const pill = p.$("fwFoot").lastChild;
    assert.ok(F.feed.wait && pill.title === "B站限流卡住，0:01 后重试" && pill.classList.contains("warn"), `the foot counts down: ${pill.title}`);
    p.click("followMain", "[data-fw]", { fw: "more" });
    assert.strictEqual(feedSends(p), 2, "加载更多 does nothing during the wait");
    await p.until(() => F.feed.items.length);
    assert.deepStrictEqual([feedSends(p), F.feed.wait, plain(F.feed.items.map((x) => x.bvid))], [3, false, ["BVb", "BVc"]], "then it loads again by itself");
  }

  // R29: a new search, 未打标签 / 已打标签 or 全部 lists other videos: the count of pages that brought none starts
  // again, so scrolling to the end loads by itself again.
  {
    const p = await followPage({ store: page({ follow_view: { mode: "follow", tab: "feed" } }), handlers: { "follow-feed": () => feed } });
    const { F, E } = p.FW;
    const dry = (go) => ((F.feed.dry = 9), go(), F.feed.dry);
    assert.strictEqual(dry(() => p.click("followMain", "[data-fw-tagstate]", { fwTagstate: "tagged" })), 0);
    assert.strictEqual(dry(() => p.click("followMain", "[data-fw-all]", {})), 0);
    F.feed.dry = 9;
    E.q.value = "x";
    for (const f of E.q.L.input || []) f({ target: E.q });
    await p.settle();
    assert.strictEqual(F.feed.dry, 0);
  }

  // F8 / F10 / F11 / F15: a card pick (X) redraws what counts the selection: 全选 and 清理 in row 3 (drawn in barR), ✦ AI
  // 打标签 in row 4, the bar; the bar has no AI 打标签, its group buttons say how many, a running write is named.
  {
    let release;
    const p = await followPage({
      store: page({ follow_unfollowed: { u3: { at: sec - DAY, source: "app", name: "丙" } } }),
      handlers: { "follow-relation": () => new Promise((r) => (release = r)) }
    });
    const { F, E } = p.FW;
    const found = {};
    E.barR.querySelector = (sel) => (found[sel] ||= { setAttribute(k, v) { this[k] = v; } });
    F.cur = "u1";
    p.key("x");
    assert.strictEqual(found["[data-fw=select-all]"]["aria-checked"], "mixed", "全选 turns mixed on X");
    assert.ok(p.$("fwAiSlot").innerHTML.includes(">AI 打标签选中的 1 个</button>"), p.$("fwAiSlot").innerHTML);
    // K2 / K3: AI 打标签 and the bar count the selected ones listed; filters hiding all of them: all of them, never 0.
    F.sel.add("u2");
    F.q = "甲";
    p.FW.render();
    assert.ok(p.$("fwAiSlot").innerHTML.includes(">AI 打标签选中的 1 个</button>") && E.sel.innerHTML.includes("已选中 1 个</strong><span class=\"muted\">另有 1 个被筛选隐藏</span>"), p.$("fwAiSlot").innerHTML + E.sel.innerHTML);
    F.q = "没有这个人";
    p.FW.render();
    assert.ok(p.$("fwAiSlot").innerHTML.includes(">AI 打标签选中的 2 个</button>") && E.sel.innerHTML.includes("已选中 2 个</strong><span class=\"muted\">都被筛选隐藏</span>"), p.$("fwAiSlot").innerHTML + E.sel.innerHTML);
    F.q = "";
    F.sel.delete("u2");
    p.FW.render();
    const bar = E.sel.innerHTML;
    assert.ok(!bar.includes("AI 打标签") && bar.includes(">加进分组…<") && bar.includes(">取消关注<"), bar);
    // 移到分组… is there only in a group one can leave: not in 全部 or 默认分组 (absent, not disabled).
    const groupBtns = (s) => ((F.side = s), p.FW.render(), [">加进分组…<", ">移到分组…<"].map((b) => E.sel.innerHTML.includes(b)));
    const at = F.side;
    assert.deepStrictEqual(["all", "g:0", "g:-10", "g:5"].map(groupBtns), [[true, false], [true, false], [true, true], [true, true]]);
    F.side = at;
    p.FW.render();
    const running = p.FW.relationRun([{ type: "follow-relation", mid: "u2", act: 2 }], "取消关注");
    await p.until(() => release);
    assert.ok(E.sel.innerHTML.includes('disabled title="取消关注还在跑，等它完成"'), E.sel.innerHTML);
    // G7 / G8: 标签… only changes tags, so the write does not hold it; the cards' B站 buttons (★) are disabled with why.
    assert.ok(E.sel.innerHTML.includes('aria-label="标签…">'), E.sel.innerHTML);
    const n = p.picks.length;
    p.click("followMain", "[data-fw]", { fw: "pick-sel" });
    assert.strictEqual(p.picks.length, n + 1, "标签… opens while a write runs");
    assert.ok(/data-star="u1"[^>]* disabled title="取消关注还在跑，等它完成"/.test(E.list.innerHTML), E.list.innerHTML);
    const side = F.side;
    F.side = "out";
    p.FW.render();
    for (const b of ["refollow", "clean"]) assert.ok(new RegExp(`data-${b}="u3"[^>]* disabled title="取消关注还在跑，等它完成"`).test(E.list.innerHTML), b);
    F.side = side;
    release({ ok: true });
    await running;
    F.sel.clear();
    F.side = "out";
    p.FW.render();
    assert.ok(p.$("fwBarR").innerHTML.includes(">清理这 1 个<"), p.$("fwBarR").innerHTML);
    F.cur = "u3";
    p.key("x");
    assert.ok(found["[data-fw=clean]"].outerHTML?.includes(">清理选中的 1 个<"), "清理 follows the pick");
    // J2: filters hide the whole selection: still 「清理选中的 1 个」, off with why, and a click cleans nothing.
    F.tagState = "tagged";
    p.FW.render();
    assert.ok(p.$("fwBarR").innerHTML.includes('aria-label="清理选中的 1 个" disabled title="选中的都被筛选隐藏了"'), p.$("fwBarR").innerHTML);
    // J14: the bar's buttons are off with why too.
    assert.ok(E.sel.innerHTML.includes('aria-label="重新关注" disabled title="选中的都被筛选隐藏了"'), E.sel.innerHTML);
    const asked = p.asked.length;
    p.click("followMain", "[data-fw]", { fw: "clean" });
    await p.settle();
    assert.strictEqual(p.asked.length, asked, "no 清理 confirm for a hidden selection");
    F.tagState = "";
    // K1: none of the selection can take it: off with why.
    p.FW.render();
    assert.ok(E.sel.innerHTML.includes('aria-label="取消关注" disabled title="选中的都已取消关注"'), E.sel.innerHTML);
  }

  // J11: ✦ AI 打标签 with no UP 主 here is off and says why, as 收藏夹's in an empty folder.
  {
    const p = await followPage({ store: page() });
    const { F } = p.FW;
    assert.ok(!/data-fw="ai"[^>]* disabled/.test(p.$("fwAiSlot").innerHTML), p.$("fwAiSlot").innerHTML);
    F.side = "g:-10";
    p.FW.render();
    assert.ok(/data-fw="ai"[^>]* disabled title="这个分组没有 UP 主"/.test(p.$("fwAiSlot").innerHTML), p.$("fwAiSlot").innerHTML);
  }

  // J10: 关注设置 writes only the fields changed in it, over what is stored: a value imported meanwhile stays.
  {
    const p = await followPage({ store: page(), sync: { follow_ai_settings: { batchSize: 10, intervalSec: 2, newTagMax: 3, allowRemove: false } } });
    await p.FW.openSettings();
    assert.strictEqual(p.$("fwNewMaxInput").value, 3);
    p.sync.follow_ai_settings = { ...p.sync.follow_ai_settings, intervalSec: 9 };
    p.$("fwNewMaxInput").value = "4";
    for (const f of p.$("fwSettingsDialog").L.close) await f();
    assert.deepStrictEqual(plain(p.sync), { follow_ai_settings: { batchSize: 10, intervalSec: 9, newTagMax: 4, allowRemove: false } }, "the imported 9 stays; the days are not written");
    // 完成 and Esc save, so an invalid 天数 stops both with the reason; closed anyway (a second Esc), nothing is written.
    await p.FW.openSettings();
    p.$("fwSlowInput").value = "30";
    p.$("fwDeadInput").value = "20";
    // Esc here; 完成 (submit) runs the same check.
    let stopped = false;
    for (const f of p.$("fwSettingsDialog").L.cancel) f({ preventDefault: () => (stopped = true) });
    assert.ok(stopped && !p.$("fwSettingsError").hidden, "Esc stopped with the reason");
    const before = JSON.stringify(p.sync);
    for (const f of p.$("fwSettingsDialog").L.close) await f();
    assert.strictEqual(JSON.stringify(p.sync), before, "invalid: nothing written");
    assert.ok(p.toasts.at(-1).startsWith(`${p.ctx.MdgErrors.TEXT.settingsSaveFailed}：`), p.toasts.at(-1));
  }

  // 关注设置, 「允许 AI 去掉已有标签」 and the AI settings they seed: a failed chrome.storage.sync.set says so in red, as
  // 收藏夹设置 does.
  {
    const p = await followPage({ store: page() });
    assert.strictEqual(await p.FW.aiTags.setAllowRemove(true), true);
    assert.strictEqual(p.sync.follow_ai_settings.allowRemove, true, "the AI dialog's switch saves");
    delete p.sync.follow_ai_settings;
    const failed = `${p.ctx.MdgErrors.TEXT.settingsSaveFailed}：QUOTA`;
    p.ctx.chrome.storage.sync.set = async () => { throw new Error("QUOTA"); };
    assert.strictEqual(await p.FW.aiTags.setAllowRemove(true), false);
    assert.deepStrictEqual(p.toasts.filter((t) => t === failed).length, 2, "the seed and the switch");
    await p.FW.openSettings();
    p.$("fwNewMaxInput").value = "4";
    for (const f of p.$("fwSettingsDialog").L.close) await f();
    assert.strictEqual(p.toasts.at(-1), failed);
  }

  // J14: UP 标签 stop at MdgLimits.UP_TAGS, as B站 pages' 「+ UP 标签」: 标签管理 and the picker say why.
  {
    const full = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, name: `n${i}`, color: "#111" }));
    const p = await followPage({ store: page({ follow_tags: full }) });
    const why = "已经有 50 个 UP 标签了，先在分拣台「关注」的「标签管理」里删掉不用的";
    assert.strictEqual(p.FW.manageTags.addReason("新"), why);
    assert.strictEqual(await p.FW.manageTags.add("新"), null);
    assert.deepStrictEqual([p.store.follow_tags.length, p.toasts.at(-1)], [50, why]);
    p.click("followMain", "[data-pick]", { pick: "u1" });
    assert.deepStrictEqual([p.picks.at(-1).canCreate, p.picks.at(-1).empty], [false, why]);
    assert.strictEqual((await p.picks.at(-1).create("n3")).id, "t3", "an existing name is still that tag");
  }

  // J15 / J18: an 已取消关注 UP 主's chips come off with a click, as 收藏夹's 已出分拣范围 videos'; U puts them back with
  // 收藏夹's wording.
  {
    const p = await followPage({ store: page({ follow_tags: [{ id: "t1", name: "科普", color: "#111" }], follow_unfollowed: { u3: { at: sec - DAY, source: "app", name: "丙", tagIds: ["t1"] } } }) });
    const { F, E } = p.FW;
    F.side = "out";
    p.FW.render();
    assert.ok(/data-untag="t1" aria-label="去掉标签 科普"/.test(E.list.innerHTML), E.list.innerHTML);
    const card = { dataset: { mid: "u3" } };
    const chip = { dataset: { untag: "t1" }, closest: (sel) => (sel === "[data-mid]" ? card : null) };
    for (const f of p.$("followMain").L.click) await f({ button: 0, preventDefault() {}, target: { closest: (sel) => (sel === "[data-untag]" ? chip : null) } });
    await p.settle();
    assert.deepStrictEqual([plain(p.store.follow_unfollowed.u3.tagIds), p.toasts.at(-1)], [[], "已去掉「科普」 · U 撤销"]);
    p.key("u");
    await p.settle();
    assert.deepStrictEqual(plain(p.store.follow_unfollowed.u3.tagIds), ["t1"], "U puts it back");
    assert.ok(p.toasts.includes("已撤销：去掉「科普」"), p.toasts.join("|"));
    // D4: tags changed on the record since (another tab) are left be, and U says so.
    for (const f of p.$("followMain").L.click) await f({ button: 0, preventDefault() {}, target: { closest: (sel) => (sel === "[data-untag]" ? chip : null) } });
    await p.settle();
    p.store.follow_unfollowed = { u3: { ...p.store.follow_unfollowed.u3, tagIds: ["t1"] } };
    p.key("u");
    await p.settle();
    assert.deepStrictEqual([plain(p.store.follow_unfollowed.u3.tagIds), p.toasts.at(-1)], [["t1"], "已撤销：去掉「科普」（你之后改过，没动）"]);
    // R23: a failed write is said in red and pushes no U step.
    const set = p.ctx.chrome.storage.local.set;
    p.ctx.chrome.storage.local.set = async () => { throw new Error("QUOTA_BYTES quota exceeded"); };
    const err = console.error;
    console.error = () => {};
    for (const f of p.$("followMain").L.click) await f({ button: 0, preventDefault() {}, target: { closest: (sel) => (sel === "[data-untag]" ? chip : null) } });
    await p.settle();
    p.ctx.chrome.storage.local.set = set;
    console.error = err;
    assert.deepStrictEqual([plain(p.store.follow_unfollowed.u3.tagIds), p.toasts.at(-1).startsWith("保存失败")], [["t1"], true], p.toasts.join("|"));
    p.key("u");
    await p.settle();
    assert.strictEqual(p.toasts.at(-1), p.ctx.MdgErrors.TEXT.noUndo, "no step");
    // R22: deleting the tag in 标签管理 takes it off the 已取消关注 UP 主's record too; a proposal naming it is dropped.
    p.FW.AI.proposal = { newTags: [], rows: [{ id: "u1", add: ["id:t1"], remove: [] }], notes: [], errors: [] };
    assert.ok(await p.FW.manageTags.remove(p.FW.D().tags[0]));
    assert.deepStrictEqual(plain([p.store.follow_tags, p.store.follow_unfollowed.u3.tagIds, p.FW.D().gone.u3.tagIds, p.FW.AI.proposal]), [[], [], [], null]);
  }

  // J8: an empty list says why: the search, else the filters, else the group is empty.
  {
    const p = await followPage({ store: page({ follow_unfollowed: { u3: { at: sec - DAY, source: "app", name: "丙" } }, follow_tags: [{ id: "t1", name: "科普", color: "#111" }], follow_tag_map: { u1: ["t1"] } }) });
    const { F, E } = p.FW;
    // J10: row 4's chip says what it lists.
    assert.ok(E.tagRow.innerHTML.includes('title="可多选：只显示同时带有所选标签的 UP 主"'), E.tagRow.innerHTML);
    // C443: a card's 「+ 标签」 is named as the B站 page's and the picker's title (MdgErrors.upTagTitle), with 「」.
    assert.ok(/data-pick="u1" aria-label="给「[^"」]+」打 UP 标签"/.test(E.list.innerHTML), E.list.innerHTML);
    F.side = "g:-10";
    p.FW.render();
    assert.ok(E.list.innerHTML.includes("这个分组没有 UP 主"), E.list.innerHTML);
    F.side = "all";
    F.tagState = "untagged";
    F.tags = new Set(["t1"]);
    p.FW.render();
    assert.ok(E.list.innerHTML.includes("没有符合筛选的 UP 主"), E.list.innerHTML);
    F.tagState = "";
    F.tags = new Set();
    // J9: #follow&up= into 已出分拣范围 (u3 unfollowed) and back clears the selection, as the sidebar does.
    const hash = async (up) => {
      p.ctx.location.hash = `#follow&up=${up}`;
      for (const f of p.winL.hashchange) await f();
    };
    F.sel.add("u1");
    await hash("u3");
    assert.deepStrictEqual([F.side, F.sel.size], ["out", 0], "into 已出分拣范围");
    F.sel.add("u3");
    await hash("u1");
    assert.deepStrictEqual([F.side, F.sel.size], ["all", 0], "out of it");
  }

  // G5: a tag made (here or in another tab) after an AI 打标签 run started is a known tag for the batches after it, as in
  // 收藏夹: the proposal refers to it by id, not as a new tag of the same name.
  {
    let batch = 0;
    const p = await followPage({
      store: page({ follow_tags: [{ id: "t1", name: "科普", color: "#111" }] }),
      handlers: {
        "follow-ai-tag": (m) => {
          if (++batch === 1) {
            p.FW.D().tags = [...p.FW.D().tags, { id: "t2", name: "新来", color: "#222" }];
            return { ok: true, data: { assignments: { [m.mids[0]]: { add: ["科普"] } } } };
          }
          return { ok: true, data: { assignments: { [m.mids[0]]: { add: ["新来"] } } } };
        }
      }
    });
    p.FW.AI.settings = { batchSize: 1, intervalSec: 0, newTagMax: 5, allowRemove: false };
    await p.FW.aiTags.run({ instruction: "分", scope: "filter", allowRemove: false });
    const got = p.FW.AI.proposal;
    assert.deepStrictEqual([batch, plain(got.newTags), plain(got.rows.map((r) => [r.id, r.add]))], [2, [], [["u1", ["id:t1"]], ["u2", ["id:t2"]]]], JSON.stringify(got));
  }

  // Closing the page while 关注's AI 打标签 runs asks first (its finished batches are only in memory); not after it ends.
  {
    let release;
    const p = await followPage({ store: page(), handlers: { "follow-ai-tag": () => new Promise((r) => (release = r)) } });
    const leave = () => {
      let asked = false;
      p.winL.beforeunload.forEach((f) => f({ preventDefault: () => (asked = true) }));
      return asked;
    };
    assert.strictEqual(leave(), false, "nothing running: no prompt");
    p.FW.AI.settings = { batchSize: 2, intervalSec: 0, newTagMax: 5, allowRemove: false };
    const running = p.FW.aiTags.run({ instruction: "分", scope: "filter", allowRemove: false });
    await p.until(() => release);
    assert.strictEqual(leave(), true, "AI 打标签 running");
    release({ ok: true, data: {} });
    await running;
    assert.strictEqual(leave(), false, "done: no prompt");
  }

  // U on a 关注 write while another runs: refused before its confirm, with 收藏夹's words; the step stays for later.
  {
    let release;
    const p = await followPage({ store: page(), handlers: { "follow-relation": (m) => (m.act === 2 ? new Promise((r) => (release = r)) : { ok: true }) } });
    const { FW } = p;
    const back = () => ["u1", "u2"].map((mid) => ({ type: "follow-relation", mid, act: 1 }));
    FW.pushWriteUndo(["u1", "u2"], { label: "取消关注", backLabel: "重新关注", back, ask: ["在 B站撤销取消关注？", "", "撤销 2 个"] });
    const running = FW.relationRun([{ type: "follow-relation", mid: "u3", act: 2 }], "取消关注");
    await p.until(() => release);
    p.key("u");
    await p.settle();
    assert.deepStrictEqual([p.toasts.at(-1), p.asked.length, p.ctx.S.modeUndo.length], ["取消关注还在跑，等它完成再撤销", 0, 1], "refused before the confirm; the step stays");
    release({ ok: true });
    await running;
    p.key("u");
    await p.until(() => p.toasts.at(-1) === "已撤销：取消关注 2 个");
    assert.deepStrictEqual([plain(p.asked), p.ctx.S.modeUndo.length, p.sent.filter((m) => m.act === 1).map((m) => m.mid).join()], [["在 B站撤销取消关注？"], 0, "u1,u2"], "once it is done, U asks and undoes");
  }

  // K4: a batch 重新关注 is one undo step; U asks first, unfollows them again and puts back their 已取消关注 records.
  {
    const gone = { u3: { at: sec - DAY, source: "app", name: "丙" }, u4: { at: sec - DAY, source: "bili", name: "丁" } };
    const p = await followPage({ store: page({ follow_unfollowed: gone }) });
    await p.FW.refollow(["u3", "u4"]);
    assert.deepStrictEqual([plain(p.asked), p.ctx.S.modeUndo.length, p.toasts.at(-1)], [["在 B站重新关注 2 个 UP 主？"], 1, "已在 B站重新关注 2 个 UP 主 · U 撤销"]);
    p.key("u");
    await p.until(() => p.toasts.at(-1) === "已撤销：重新关注 2 个");
    const back = p.sent.filter((m) => m.act === 2);
    assert.deepStrictEqual([plain(p.asked).at(-1), p.ctx.S.modeUndo.length, plain(back.map((m) => [m.mid, m.gone.source]))], ["在 B站撤销重新关注？", 0, [["u3", "app"], ["u4", "bili"]]]);
  }

  // Running a write keeps its UP 主 selected (DESIGN 筛选和计数): only one it took out of the list (取消关注 here) leaves
  // the selection; one still listed stays, as does one the batch did not reach.
  {
    let store;
    const p = await followPage({
      store: (store = page({ follow_list: { list: ["u1", "u2", "u4"] }, follow_people: { u1: { name: "甲" }, u2: { name: "乙" }, u4: { name: "丁" } } })),
      handlers: { "follow-relation": (m) => (m.act === 2 && ((store.follow_list = { list: store.follow_list.list.filter((x) => x !== m.mid) }), (store.follow_unfollowed = { [m.mid]: { at: sec, source: "app", name: "乙" } })), { ok: true }) }
    });
    const { F, relationRun } = p.FW;
    for (const m of ["u1", "u2", "u4"]) F.sel.add(m);
    await relationRun([{ type: "follow-relation", mid: "u1", act: 1 }, { type: "follow-relation", mid: "u2", act: 2 }], "取消关注");
    assert.deepStrictEqual(plain([...F.sel].sort()), ["u1", "u4"], "the unfollowed one leaves; the rest stay selected");
  }

  // The refresh held by the background (follow_jobs holding): its pill says why and counts down. The first is the last
  // release's shape, as a user's stored job may still be.
  for (const [why, words, jobs] of [["throttled", "B站限流卡住", { running: true, phase: "list" }], ["offline", "网络断了", { state: "holding", phase: "list" }]]) {
    const p = await followPage({ store: page({ follow_jobs: { ...jobs, hold: { until: Math.ceil(Date.now() / 1000) + 60, why } } }) });
    const pill = p.$("fwActivity");
    assert.ok(new RegExp(`^读取关注列表 · ${words}，[01]:\\d\\d 后重试$`).test(pill.title) && pill.classList.contains("warn"), pill.title);
  }

  // 暂停刷新 at row 3's right end stops the refresh, as the pill's 暂停 does: one request per click.
  {
    const p = await followPage({ store: page({ follow_jobs: { state: "running", phase: "list" } }) });
    assert.ok(p.$("fwBarR").innerHTML.includes("data-fw-stop"), p.$("fwBarR").innerHTML);
    p.click("followMain", "[data-fw-stop]", {});
    assert.strictEqual(p.sent.filter((m) => m.type === "follow-sync-stop").length, 1);
  }

  // Reloaded during the background's queue pause (follow_hold): the 视频投稿 page it waits for shows the countdown at once.
  {
    const p = await followPage({
      store: page({ follow_view: { mode: "follow", tab: "feed" }, follow_hold: { until: Math.ceil(Date.now() / 1000) + 60, why: "throttled" } }),
      handlers: { "follow-feed": () => new Promise(() => {}) }
    });
    const pill = p.$("fwFoot").lastChild;
    assert.ok(p.FW.F.feed.loading && /^B站限流卡住，[01]:\d\d 后重试$/.test(pill.title) && pill.classList.contains("warn"), `the foot counts down: ${pill.title}`);
  }

  // 停止 on a 关注 write's pill: 停止中 (disabled, with why) until the request in flight lands, as 收藏夹's.
  {
    let release;
    const p = await followPage({ store: page(), handlers: { "follow-relation": (m) => (m.mid === "u1" ? new Promise((r) => (release = r)) : { ok: true }) } });
    const running = p.FW.relationRun(["u1", "u2"].map((mid) => ({ type: "follow-relation", mid, act: 2 })), "取消关注");
    await p.until(() => release);
    p.click("followMain", "[data-fw-busystop]", {});
    const pill = p.$("fwActivity").innerHTML;
    assert.ok(pill.includes('aria-label="停止中" disabled title="当前这一批做完就停止"'), pill);
    release({ ok: true });
    await running;
    assert.deepStrictEqual([p.sent.filter((m) => m.type === "follow-relation").length, p.toasts.at(-1)], [1, "已停止取消关注：完成 1 个，未完成 1 个"]);
  }

  // 重新关注 whose groups did not go back (groupsError): said, not 「已在 B站重新关注」 alone; U still undoes it.
  {
    const gone = { u3: { at: sec - DAY, source: "app", name: "丙", groups: [5] }, u4: { at: sec - DAY, source: "app", name: "丁", groups: [5] } };
    const p = await followPage({ store: page({ follow_unfollowed: gone, follow_people: { u3: { name: "丙" }, u4: { name: "丁" } } }), handlers: { "follow-relation": () => ({ ok: true, data: { groups: [], groupsError: "B站返回 22104：分组不存在" } }) } });
    await p.FW.refollow(["u3"]);
    assert.strictEqual(p.toasts.at(-1), "已在 B站重新关注「丙」，没能放回原来的分组：B站返回 22104：分组不存在 · U 撤销");
    await p.FW.refollow(["u3", "u4"]);
    assert.deepStrictEqual([p.asked.at(-1), p.ctx.S.modeUndo.length], ["2 个 UP 主没能放回原来的分组", 2]);
  }

  // A group write stopped midway (未登录, 限流) after the background recorded some: U covers the ones follow_list shows moved.
  {
    let store;
    const p = await followPage({
      store: (store = page({ follow_groups: [{ id: 5, name: "五", count: 0 }] })),
      handlers: { "follow-group-move": () => ((store.follow_list = { ...store.follow_list, groups: { u1: [5] } }), { ok: false, error: "x", code: "NOT_LOGGED_IN" }) }
    });
    const { done } = await p.FW.regroup(["u1", "u2"], () => [5], "移到「五」");
    assert.deepStrictEqual([plain(done), p.ctx.S.modeUndo.length], [["u1"], 1]);
  }

  // 分组管理 heads its list with B站's two fixed groups, read-only: no data-id, field or 删除 for the dialog to act on.
  {
    const rowsOf = ({ manageGroups: m }) => m.tags().map((g) => m.row(g, m.count(g.id)));
    const p = await followPage({ store: page({ follow_groups: [{ id: 5, name: "五", count: 1 }], follow_list: { list: ["u1", "u2"], groups: { u1: [5] } } }) });
    const [def, star, own, ...more] = rowsOf(p.FW);
    assert.ok(def.includes("默认分组") && def.includes("1 个 UP 主") && def.includes("B站 固定") && star.includes("★ 特别关注") && star.includes("0 个 UP 主"), def + star);
    assert.ok(![def, star].some((r) => /data-id|<input|<button|还没有自己建的分组/.test(r)) && own.includes('data-id="5"') && own.includes("data-tag-del") && !more.length, own);
    assert.ok(rowsOf((await followPage({ store: page() })).FW).at(-1).endsWith('<p class="muted">还没有自己建的分组</p>'), "no group of your own: said under the fixed two");

    // 加进 / 移到分组: one line under the target. 默认分组 is being in none of your own groups, so the ones only there (u2)
    // leave it by joining one; 特别关注 takes nobody out of it; a move says the group it leaves.
    const asks = [];
    p.ctx.TriageUi.askTransfer = async (o) => (asks.push(o), null);
    const note = async (side, how, target, mids = ["u1", "u2"]) => ((p.FW.F.side = side), await p.FW.moveOrCopy(mids, how), asks.at(-1).note(target));
    assert.strictEqual(await note("g:0", "copy", "5", ["u2"]), "加进分组后，就不在默认分组里了。");
    assert.deepStrictEqual([asks.at(-1).title, asks.at(-1).verbs.copy], ["在 B站把这 1 个 UP 主加进分组", "加进"]);
    assert.strictEqual(await note("g:0", "copy", "-10", ["u2"]), "特别关注的 UP 主发视频，手机 B站会推送。");
    assert.strictEqual(await note("all", "copy", "5"), "其中 1 个只在默认分组，加进分组后，就不在默认分组里了。");
    assert.strictEqual(await note("g:5", "copy", "-10", ["u1"]), "特别关注的 UP 主发视频，手机 B站会推送。");
    assert.strictEqual(await note("g:5", "move", "0", ["u1"]), "从「五」移走。不在别的分组的会回到默认分组，还关注着。");
    assert.strictEqual(await note("g:5", "move", "-10", ["u1"]), "从「五」移走。特别关注的 UP 主发视频，手机 B站会推送。");
    assert.strictEqual(asks.at(-1).title, "在 B站把这 1 个 UP 主移到分组");
    const asked = asks.length;
    for (const side of ["all", "g:0"]) ((p.FW.F.side = side), await p.FW.moveOrCopy(["u2"], "move"));
    assert.strictEqual(asks.length, asked, "no move out of 全部 or 默认分组");
    assert.ok(asks.every((o) => !o.how), "nothing in the dialog's second hint line");
    // 加进 a group everyone picked is already in: nothing goes to B站 and a toast says so (it used to throw on the pill's line).
    p.ctx.TriageUi.askTransfer = async () => ({ target: { id: "5" } });
    const groupWrites = () => p.sent.filter((m) => /^follow-group/.test(m.type)).length;
    const wrote = groupWrites();
    p.FW.F.side = "all";
    await p.FW.moveOrCopy(["u1"], "copy");
    assert.deepStrictEqual([groupWrites() - wrote, p.toasts.at(-1)], [0, "选中的都已经在「五」里了"]);
  }

  // The head's refresh error, as 收藏夹's: 刷新失败：reason, B站限流 in MdgErrors' words.
  {
    const p = await followPage({ store: page({ follow_jobs: { state: "failed", error: p0Throttled(), errorCode: "THROTTLED" } }) });
    assert.ok(p.$("fwMeta").innerHTML.includes(`刷新失败：${p0Throttled()}`), p.$("fwMeta").innerHTML);
  }

  // AI 打标签 with every tag switched off: AI can only make new ones, or none (收藏夹's aiRoomHint).
  {
    const p = await followPage({ store: page({ follow_tags: [{ id: "t1", name: "科普" }] }) });
    const { AI, aiTags } = p.FW;
    AI.excluded.add("t1");
    AI.settings = { newTagMax: 0 };
    assert.ok(aiTags.roomHint().startsWith("已有标签都不给 AI 用，新建上限是 0，AI 打不了标签。"), aiTags.roomHint());
    AI.settings = { newTagMax: 3 };
    assert.ok(aiTags.roomHint().startsWith("已有标签都不给 AI 用，AI 只会新建标签（这次最多 3 个）"), aiTags.roomHint());
    AI.excluded.clear();
    assert.ok(aiTags.roomHint().startsWith("AI 这次最多新建 3 个标签"), aiTags.roomHint());
  }

  // Into 已出分拣范围 from 视频投稿: the box shows the UP 主 search it now filters by.
  {
    const p = await followPage({ store: page({ follow_view: { mode: "follow", tab: "feed" } }), handlers: { "follow-feed": () => feed } });
    const { F, E } = p.FW;
    F.q = "甲";
    F.fq = "视频";
    E.q.value = "视频";
    p.FW.pickSide("out");
    assert.deepStrictEqual([F.tab, E.q.value], ["ups", "甲"]);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

// ----- 2026-10-16 scan, c3 -----
// Search as 收藏夹's (C413, C415): each word between spaces somewhere, any order and case.
{
  const D = base();
  D.list = { list: ["1", "2"] };
  D.people = { 1: { name: "硬核科普", sign: "讲 Physics" }, 2: { name: "科普君" } };
  const rows = new Map(D.list.list.map((m) => [m, t.upRow(m, D, now, { slowDays: 90, deadDays: 365 })]));
  const v = (q) => plain(t.visibleUps(D, rows, { side: "all", q })).list;
  assert.deepStrictEqual([v("physics 硬核"), v("科普  "), v("科普 游戏")], [["1"], ["1", "2"], []]);
  const it = { mid: "1", title: "相对论入门", name: "硬核科普" };
  assert.deepStrictEqual([t.feedPass(it, D, { side: "all", q: "硬核 入门" }), t.feedPass(it, D, { side: "all", q: "硬核入门" })], [true, false], "视频投稿 the same");
}
// The card's 关注分组 (C436, C437): ★ only is also 默认分组; a deleted group is left out.
{
  const D = { groups: [{ id: 5, name: "数码" }] };
  assert.deepStrictEqual(plain([t.groupNames([-10], D), t.groupNames([], D), t.groupNames([-10, 5, 7], D)]), [["特别关注", "默认分组"], ["默认分组"], ["特别关注", "数码"]]);
  // 删除分组's count (C454): every followed member, the 已注销 too.
  const E = { list: { list: ["1", "2", "3"], groups: { 1: [5], 2: [5], 3: [6] } } };
  assert.strictEqual(t.groupMembers(E, 5), 2);
}
// 「N 个 UP 主还不知道最后投稿时间」 counts all of 关注 (C432); AI's 「还没查投稿」 leaves out the read ones (C459).
{
  const D = base();
  D.list = { list: ["a", "b", "c", "d"] };
  D.last = { since: ago(95), map: { a: ago(1) } };
  D.content = { c: { code: 0, count: 0, v: [] }, d: { code: -352 } };
  D.people = { b: {}, c: {}, d: {} };
  const rows = new Map(D.list.list.map((m) => [m, t.upRow(m, D, now, { slowDays: 90, deadDays: 365 })]));
  assert.deepStrictEqual(plain(t.unknownLast(D, rows)), { unchecked: 0, stale: 2 });
  assert.strictEqual(t.aiBare(["a", "b", "c", "d"], rows), 2, "没投过稿 (c) was read");
}
// The 「已刷新」 pill (C431): a partial read is amber 「已刷新（部分）+N」, with no 取消关注 count.
{
  const names = (mids) => mids;
  const full = t.syncView({ at: 1, added: ["a"], removed: ["b"] }, [], names);
  assert.ok(full.label === "已刷新 +1 −1" && !full.warn, full.label);
  const part = t.syncView({ at: 1, added: ["a"], removed: [], partial: { read: 40, total: 50 } }, [], names);
  assert.ok(part.label === "已刷新（部分） +1" && part.warn && part.text.startsWith("只读到 40/50 个关注") && !part.text.includes("取消关注 0"), JSON.stringify(part));
  assert.ok(t.syncView({ at: 1, added: [], removed: [], partial: { read: 1, total: 2 } }, [], names).warn, "partial with nothing new still shows");
  assert.strictEqual(t.syncView({ at: 1, added: [], removed: [] }, [], names), null);
}
// Page code run with stubs: the slice between two markers of follow.js.
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
(async () => {
  // C455 / C456: 删除分组 waits for a running 关注 batch, so no undo step is left for a group that is gone.
  {
    const code = slice("async function deleteGroup(", "\n}\n") + "\n}";
    const env = { sent: [], toasts: [], busy: "移到「数码」还在跑，等它完成", asked: 0 };
    const deleteGroup = new Function("env", `const W = { busy: () => env.busy }; const busyWhy = () => env.busy; const toast = (m) => env.toasts.push(m);
      const askConfirm = async () => (env.asked++, true); const send = async (m) => (env.sent.push(m.type), { ok: true }); const D = {}; const groupMembers = () => 0;
      const EMPTY_GROUP = ""; const T = { dropModeUndo() {} }; const load = async () => {}; const render = () => {};
      ${code}; return deleteGroup;`)(env);
    await deleteGroup({ id: 5, name: "数码" });
    assert.deepStrictEqual([env.sent, env.asked, env.toasts], [[], 0, [env.busy]]);
    env.busy = "";
    await deleteGroup({ id: 5, name: "数码" });
    assert.deepStrictEqual(env.sent, ["follow-group-delete"]);
  }
  // C425: leaving 关注 leaves the 去登录 banner, which 收藏夹 may show for the same B站 login.
  {
    const code = slice("let loginSeen", "\nfunction renderHead(");
    const env = { calls: [] };
    const F = { mode: "follow", feed: null };
    const renderLogin = new Function("env", "F", "MdgErrors", `const D = { jobs: { state: "failed", errorCode: "NOT_LOGGED_IN", error: "未登录" } }; const T = { loginBanner: (on) => env.calls.push(on) };
      ${code}; return renderLogin;`)(env, F, ctx.MdgErrors);
    renderLogin();
    F.mode = "fav";
    renderLogin();
    assert.deepStrictEqual(env.calls, [true], "not hidden on leaving 关注");
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
