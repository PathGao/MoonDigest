// node extension/sites.selftest.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const crypto = require("crypto");
const PS = require("./page-sources.selftest.js");

// In-memory chrome.storage.local for the subtitle cache.
const store = {};
const chrome = {
  storage: {
    local: {
      get: async (key) => (key === null ? { ...store } : key in store ? { [key]: store[key] } : {}),
      set: async (items) => Object.assign(store, items),
      remove: async (keys) => [].concat(keys).forEach((key) => delete store[key])
    }
  }
};
const ctx = vm.createContext({ URL, URLSearchParams, TextEncoder, console, chrome });
// Manifest order: limits.js and errors.js before sites.js.
for (const file of ["common.js", "limits.js", "errors.js", "sites.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, file), "utf8"), ctx);
const S = ctx.MdgSites;
// vm objects have a foreign Object prototype, so compare by value.
const eq = (actual, expected) => assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected);

// Bilibili URLs
eq(S.parseRef("https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333&p=3"), {
  site: "bilibili",
  id: "BV1GJ411x7h7",
  part: { index: 3, explicit: true, oid: "" },
  url: "https://www.bilibili.com/video/BV1GJ411x7h7/?p=3"
});
assert.strictEqual(S.cleanUrl("https://www.bilibili.com/video/BV1GJ411x7h7?p=1&t=12"), "https://www.bilibili.com/video/BV1GJ411x7h7/");
assert.strictEqual(S.parseRef("https://www.bilibili.com/list/watchlater?bvid=BV1GJ411x7h7&oid=123").part.oid, "123");
assert.strictEqual(S.matchSite("https://www.bilibili.com/list/watchlater/").id, "bilibili");
assert.strictEqual(S.matchSite("https://www.bilibili.com/"), null);
assert.strictEqual(S.parseRef("https://example.com/video/BV1GJ411x7h7"), null);
// av links stay on av in the address bar; av170001 → BV17x411w7KC was read off the real page.
assert.strictEqual(S.parseRef("https://www.bilibili.com/video/av170001/?vd_source=x").id, "BV17x411w7KC");
assert.strictEqual(S.parseRef("https://www.bilibili.com/video/av1").id, "BV1xx411c7mQ");
// A deleted or hidden video falls back to a conversation-only note; risk control and other failures do not.
for (const code of [-404, 62002, 62012]) assert.strictEqual(S.isBiliVideoGone(code), true, code);
for (const code of [62004, "THROTTLED", -352, -412, -101, -403, undefined]) assert.strictEqual(S.isBiliVideoGone(code), false, code);
assert.strictEqual(S.isAllowedFetchUrl("https://api.bilibili.com/x/web-interface/view?bvid=1"), true);
assert.strictEqual(S.isAllowedFetchUrl("https://i0.hdslb.com/bfs/x.jpg"), true);
assert.strictEqual(S.isAllowedFetchUrl("https://evil.com/?hdslb.com"), false);
assert.strictEqual(S.isAllowedFetchUrl("http://api.bilibili.com/x"), false);

// Track ranking: zh, then en; default and manual before auto within a language.
const ranked = S.rankTracks([
  { id: "1", lang: "en", label: "English", url: "u1", kind: "auto" },
  { id: "2", lang: "ai-zh", label: "中文（自动生成）", url: "u2", kind: "ai" },
  { id: "3", lang: "zh-CN", label: "中文（中国）", url: "u3", kind: "manual" },
  { id: "4", lang: "en", label: "English", url: "u4", kind: "manual" },
  { id: "5", lang: "ja", label: "日本語", url: "u5", kind: "manual", isDefault: true }
]);
eq(ranked.map((item) => item.id), ["3", "2", "4", "1", "5"]);
assert.strictEqual(S.pickPreferredTrack(ranked, { previousId: "5" }).id, "5");
assert.strictEqual(S.pickPreferredTrack(ranked, { previousUrl: "https://a.com/u4?auth=1" }).id, "3");
assert.strictEqual(S.pickPreferredTrack(ranked, { previousLang: "english" }).id, "4");

// YouTube default subtitle language: native tracks in the target first,
// then a machine translation of a translatable (manual-first) source.
const ytTracks = [
  { id: "a.en", lang: "en", label: "English", url: "https://y/t?v=1&lang=en", kind: "auto", translatable: true },
  { id: ".de", lang: "de-DE", label: "German", url: "https://y/t?v=1&lang=de", kind: "manual", isDefault: true, translatable: true },
  { id: ".en", lang: "en", label: "English", url: "https://y/t?v=1&lang=en&m=1", kind: "manual", translatable: true },
  { id: ".zh-TW", lang: "zh-TW", label: "中文（台灣）", url: "https://y/t?v=1&lang=zh-TW", kind: "manual", translatable: false }
];
const ytRef = { id: "dQw4w9WgXcQ" };
// A player response whose caption list is the given tracks.
function ytPlayer(tracks, extra = {}) {
  return {
    videoDetails: { videoId: ytRef.id, title: "T" },
    playabilityStatus: { status: "OK" },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: tracks.map((t) => ({ vssId: t.id, languageCode: t.lang, name: { simpleText: t.label }, baseUrl: t.url, kind: t.kind === "auto" ? "asr" : undefined, isTranslatable: t.translatable })),
        audioTracks: [{ defaultCaptionTrackIndex: tracks.findIndex((t) => t.isDefault) }]
      }
    },
    ...extra
  };
}
const ytIds = async (target, tracks = ytTracks) =>
  S.rankTracks((await S.SITES.youtube.fetchTracks(ytRef, {}, { subtitleLang: target, readPlayer: async () => ytPlayer(tracks) })).tracks, target).map((item) => item.id);
const ytTracksOf = async (target, tracks) => (await S.SITES.youtube.fetchTracks(ytRef, {}, { subtitleLang: target, readPlayer: async () => ytPlayer(tracks) })).tracks;
// The YouTube adapter keeps one video's player responses in memory, so its
// async test blocks run one after another.
async function ytLanguageTests() {
  eq(await ytIds("auto"), [".zh-TW", ".en", "a.en", ".de"]);
  eq(await ytIds("en"), [".en", "a.en", ".zh-TW", ".de"]);
  eq(await ytIds("zh-Hant"), [".zh-TW", ".en", "a.en", ".de"]);
  eq((await ytIds("zh-Hans"))[0], ".en>zh-Hans");
  const [translated] = S.rankTracks(await ytTracksOf("zh-Hans", ytTracks), "zh-Hans");
  eq(translated, { id: ".en>zh-Hans", lang: "zh-Hans", label: "简体中文（机器翻译，自English）", url: "https://y/t?v=1&lang=en&m=1&fmt=json3&tlang=zh-Hans", kind: "translated", isDefault: false });
  // A manual source beats an auto one in a higher-ranked language.
  eq((await ytTracksOf("ja", ytTracks.slice(0, 2)))[2].id, ".de>ja");
  // Only untranslatable tracks: nothing to add.
  eq((await ytTracksOf("ja", [ytTracks[3]])).length, 1);
  // An auto-only video translates its auto track.
  eq((await ytTracksOf("ja", [ytTracks[0]]))[1].url, "https://y/t?v=1&lang=en&fmt=json3&tlang=ja");
  // Under auto a video without Chinese offers zh-Hans, ranked after every native track.
  const noZh = ytTracks.slice(0, 3);
  const autoNoZh = S.rankTracks(await ytTracksOf("auto", noZh), "auto");
  eq(autoNoZh.map((item) => item.id), [".en", "a.en", ".de", ".en>zh-Hans"]);
  eq(autoNoZh[3].url, "https://y/t?v=1&lang=en&m=1&fmt=json3&tlang=zh-Hans");
  eq(S.pickPreferredTrack(autoNoZh).id, ".en");
  eq(S.rankTracks(await ytTracksOf(undefined, noZh)).at(-1).id, ".en>zh-Hans");
  // Any native Chinese track, Traditional included, means nothing is added under auto.
  eq((await ytTracksOf("auto", ytTracks)).length, ytTracks.length);
}
assert.strictEqual(S.pickPreferredTrack(ranked).id, "3");
assert.strictEqual(S.trackUrlKey("https://a.com/p/x.json?auth_key=1"), "a.com/p/x.json");
// R37: YouTube's tracks share /api/timedtext; the remembered one is found by its language, not the first track.
{
  const yt = (lang, kind = "") => ({ id: `.${lang}${kind}`, lang, url: `https://www.youtube.com/api/timedtext?v=x&expire=1&lang=${lang}${kind && `&kind=${kind}`}&fmt=json3` });
  const tracks = [yt("en"), yt("ja", "asr"), yt("ja")];
  assert.strictEqual(S.pickPreferredTrack(tracks, { previousId: "gone", previousUrl: tracks[2].url.replace("expire=1", "expire=2") }), tracks[2]);
  assert.strictEqual(S.trackUrlKey(tracks[1].url), "www.youtube.com/api/timedtext?lang=ja&kind=asr");
}

// Description chapters
eq(
  S.parseChaptersFromDescription("Intro\n00:00 Start\n01:30 - Setup & config\n[1:02:03] End\nnot 12:34 a chapter? 99:99"),
  [
    { title: "Start", from: 0, to: 0 },
    { title: "Setup & config", from: 90, to: 0 },
    { title: "End", from: 3723, to: 0 }
  ]
);
eq(S.parseChaptersFromDescription("01:00 Only one after zero"), []);
eq(S.parseChaptersFromDescription("00:30 a\n01:00 b"), []);
// A line that is only a time is no chapter titled with its last digits.
eq(S.parseChaptersFromDescription("00:00 开头\n1:02:03\n2:00 中段"), [{ title: "开头", from: 0, to: 0 }, { title: "中段", from: 120, to: 0 }]);
// Entities past Unicode's range stay as written instead of failing the whole caption.
assert.strictEqual(S.decodeXmlEntities("a&#99999999;b&#65;"), "a&#99999999;bA");
// No cid is the same key whoever calls, not the text "undefined".
assert.strictEqual(S.subtitleCache.key({ videoId: "v", subtitleId: "1" }), S.subtitleCache.key({ videoId: "v", cid: "", subtitleId: "1" }));
assert.strictEqual(S.buildContextKey({ site: "bilibili", videoId: "BV1", cid: "9" }), "video:bilibili:BV1|9");
assert.strictEqual(S.buildContextKey({ site: "youtube", videoId: "abc" }), "video:youtube:abc|");
assert.strictEqual(S.buildContextKey({}), "");
// A web page's key is its URL without the #fragment; a video keeps its own key even with a URL (stored keys never change).
assert.strictEqual(S.buildContextKey({ url: "https://example.com/a?x=1#part" }), "page:https://example.com/a?x=1");
assert.strictEqual(S.buildContextKey({ site: "bilibili", videoId: "BV1", cid: "9", url: "https://www.bilibili.com/video/BV1" }), "video:bilibili:BV1|9");
assert.strictEqual(S.buildContextKey(S.contextRef({ url: "https://example.com/a", isVideoContext: false })), "page:https://example.com/a");
// M1: "does this tab show this record" is one rule (sameContext) for the side panel, the background's tabNote and
// 摘读记录's 继续问: a video by site, id and part (?p=, or a watch-later oid placed by the ref's cid or the tab's loaded
// context), a web page by its URL without #.
{
  const bv = "https://www.bilibili.com/video/BV1GJ411x7h7/";
  const wl = (oid) => `https://www.bilibili.com/list/watchlater?bvid=BV1GJ411x7h7&oid=${oid}`;
  const p2 = { site: "bilibili", videoId: "BV1GJ411x7h7", cid: "c2", pageIndex: 2, url: `${bv}?p=2`, isVideoContext: true };
  const same = S.sameContext;
  assert.strictEqual(same(`${bv}?p=2&t=30`, p2), true, "time and list parameters do not count");
  assert.strictEqual(same(`${bv}?p=3`, p2), false, "another part is not this record (tabNote's 分 P)");
  assert.strictEqual(same(`${bv}?p=3`, p2, { anyPart: true }), true, "anyPart: any part of the video");
  assert.strictEqual(same(wl("c2"), p2), true, "a watch-later tab on this part (its oid is the part's cid)");
  assert.strictEqual(same(wl("c3"), p2), false, "a watch-later tab on another part");
  assert.strictEqual(same(wl("c2"), `${bv}?p=2`, { live: { site: "bilibili", videoId: "BV1GJ411x7h7", cid: "c2", pageIndex: 2, url: wl("c2") } }), true, "the tab's payload places a URL target");
  assert.strictEqual(same(wl("c2"), `${bv}?p=2`), false, "without it the watch-later URL reads as P1");
  assert.strictEqual(same("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1", { site: "youtube", videoId: "dQw4w9WgXcQ" }), true);
  assert.strictEqual(same("https://example.com/a#top", "https://example.com/a"), true, "a web page by its URL without # (the side panel compared it with #)");
  assert.strictEqual(same("https://example.com/a#top", { url: "https://example.com/a#x", isVideoContext: false }), true);
  assert.strictEqual(same("https://example.com/b", "https://example.com/a"), false);
  assert.strictEqual(same(bv, "https://example.com/a"), false, "a video page never shows a web page's record");
  assert.strictEqual(same(undefined, { site: "youtube", videoId: "dQw4w9WgXcQ" }), false);
}

// YouTube URLs
for (const url of [
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&index=2&t=30s&si=abc&pp=xyz",
  "https://youtu.be/dQw4w9WgXcQ?si=abc",
  "https://www.youtube.com/shorts/dQw4w9WgXcQ",
  "https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1",
  "https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ"
]) {
  eq(S.parseRef(url), { site: "youtube", id: "dQw4w9WgXcQ", part: null, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
}
assert.strictEqual(S.parseRef("https://www.youtube.com/"), null);
assert.strictEqual(S.parseRef("https://www.youtube.com/watch?v=short"), null);
assert.strictEqual(S.parseRef("https://www.youtube.com/@channel/videos"), null);
assert.strictEqual(S.isAllowedFetchUrl("https://www.youtube.com/youtubei/v1/player"), true);

// matchPage agrees with where the manifest runs content.js (and may reach): a page it calls a video page gets the
// content script on load, one it does not is read as a web page. Chrome matches a pattern's path against path + query,
// so /list/watchlater alone never matched /list/watchlater?bvid=… (#395).
{
  const manifest = JSON.parse(PS.read("manifest.json"));
  const glob = (p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  const matches = (pattern, url) => {
    const [, scheme, host, rest] = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern);
    const u = new URL(url);
    const hostOk = host.startsWith("*.") ? u.hostname === host.slice(2) || u.hostname.endsWith(host.slice(1)) : u.hostname === host;
    return (scheme === "*" ? /^https?:$/.test(u.protocol) : u.protocol === `${scheme}:`) && hostOk && glob(rest).test(u.pathname + u.search);
  };
  const reader = manifest.content_scripts.filter((c) => c.js.includes("content.js")).flatMap((c) => c.matches);
  const page = (url) => reader.some((p) => matches(p, url)) && manifest.host_permissions.some((p) => matches(p, url));
  for (const [url, isPage] of [
    ["https://www.bilibili.com/video/BV1GJ411x7h7/?p=2#reply", true],
    ["https://www.bilibili.com/list/watchlater?bvid=BV1GJ411x7h7&oid=1", true],
    ["https://www.bilibili.com/list/ml123456?bvid=BV1GJ411x7h7&oid=1", true],
    ["https://www.bilibili.com/list/7?sid=9&bvid=BV1GJ411x7h7", true],
    ["https://www.bilibili.com/bangumi/play/ep6913562", true],
    ["https://www.bilibili.com/bangumi/play/ss33378?spm_id_from=333", true],
    ["https://www.bilibili.com/festival/bnj2025", true],
    ["https://www.bilibili.com/bangumi/media/md1178", false],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s", true],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", true],
    ["https://m.youtube.com/watch?v=dQw4w9WgXcQ", false],
    ["https://music.youtube.com/watch?v=dQw4w9WgXcQ", false],
    ["https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", false],
    ["https://www.bilibili.com/", false],
    ["https://space.bilibili.com/7", false]
  ]) {
    assert.strictEqual(page(url), isPage, `the manifest ${isPage ? "misses" : "runs content.js on"} ${url}`);
    assert.strictEqual(Boolean(S.matchPage(url)), isPage, `matchPage ${url}`);
  }
  // Every host a content script runs on is a host permission too: after an update background.js finds the open tabs by
  // the entry's matches and injects again, and without the permission it sees neither their URL nor may inject.
  for (const p of manifest.content_scripts.flatMap((c) => c.matches)) {
    assert.ok(manifest.host_permissions.includes(`${new URL(p).origin}/*`), `host_permissions misses ${p}`);
  }
  // A link a note keeps still resolves: matchSite is the wider one.
  assert.strictEqual(S.matchSite("https://music.youtube.com/watch?v=dQw4w9WgXcQ")?.id, "youtube");
}

// 番剧 and 活动页 URLs name no BV id: the player's manifest does (playerRef). A 番剧 episode's aid makes its BV id; an ep URL
// the player has not switched to yet is no answer; a 活动页's ?bvid= is the video it opened with, not the one playing.
{
  const bili = S.SITES.bilibili;
  const ep = "https://www.bilibili.com/bangumi/play/ep6913562";
  const manifest = { p: 1, aid: 117455577942856, cid: 42817818257, bvid: null, episodeId: 6913562, seasonId: 33378 };
  assert.strictEqual(S.parseRef(ep), null);
  eq(bili.playerRef(ep, manifest), { site: "bilibili", id: "BV11NJq6AE6N", part: { index: 1, cid: "42817818257" }, url: "https://www.bilibili.com/video/BV11NJq6AE6N/" });
  assert.strictEqual(bili.playerRef("https://www.bilibili.com/bangumi/play/ep6694803", manifest), null);
  assert.strictEqual(bili.playerRef("https://www.bilibili.com/bangumi/play/ss33378", manifest)?.id, "BV11NJq6AE6N");
  assert.strictEqual(bili.playerRef(ep, null), null);
  assert.strictEqual(bili.playerRef(ep, { ...manifest, cid: 0 }), null);
  const festival = "https://www.bilibili.com/festival/bnj2025?bvid=BV1b1fZYeEdi";
  assert.strictEqual(S.parseRef(festival), null);
  assert.strictEqual(bili.playerRef(festival, { p: 1, aid: 113884295860962, cid: 28488830387, bvid: "BV1ZUfsYpEXy", episodeId: null })?.id, "BV1ZUfsYpEXy");
  // The side panel knows such a tab's video from its loaded context (live); 专注模式's retry finds the page by its path.
  const live = { site: "bilibili", videoId: "BV11NJq6AE6N", cid: "42817818257", url: "https://www.bilibili.com/video/BV11NJq6AE6N/" };
  assert.strictEqual(S.sameContext(ep, live.url, { live }), true);
  assert.strictEqual(S.sameContext(ep, live.url, { live: { ...live, pending: true } }), false);
  assert.strictEqual(S.sameContext(ep, live.url), false);
  assert.strictEqual(S.sameContext(ep, "https://www.bilibili.com/video/BV1GJ411x7h7/", { live }), false);
  assert.strictEqual(S.sameContext(ep, `${ep}?mdg_reader=1`, { anyPart: true }), true);
  assert.strictEqual(S.sameContext(ep, "https://www.bilibili.com/bangumi/play/ep6694803?mdg_reader=1", { anyPart: true }), false);
}

// srv3: attribute order, spaces inside <s>, entities decoded once, numeric entities
const srv3 = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>
<p d="1500" t="1000"><s>hello</s><s t="500"> world</s><s t="900"> &amp;lt;tag&amp;gt;</s></p>
<p t="3000" d="2000" w="1">it&#39;s &#x27;quoted&#x27; &amp; done<br/>next</p>
<p t="6000" d="100"></p>
<p t="7000" d="100" a="1"><s>Ça</s><s> va?</s></p>
</body></timedtext>`;
eq(S.parseSrv3(srv3), [
  { from: 1, to: 2.5, content: "hello world &lt;tag&gt;" },
  { from: 3, to: 5, content: "it's 'quoted' & done next" },
  { from: 7, to: 7.1, content: "Ça va?" }
]);
assert.strictEqual(S.decodeXmlEntities("&amp;amp;"), "&amp;");

// json3: aAppend word events skipped, newline segments collapsed
eq(S.parseJson3({ events: [
  { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "first" }, { utf8: "\n" }, { utf8: "line" }] },
  { tStartMs: 500, dDurationMs: 200, aAppend: 1, segs: [{ utf8: " line" }] },
  { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: "\n" }] },
  { tStartMs: 2000, segs: [{ utf8: "no duration" }] }
] }), [
  { from: 0, to: 1, content: "first line" },
  { from: 2, to: 2, content: "no duration" }
]);

// Line breaks: no space between CJK neighbours, a space when either side is Latin
eq(S.parseJson3({ events: [
  { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "♪ 你懂规则，我也" }, { utf8: "\n" }, { utf8: "懂 ♪" }] },
  { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: "日本語の\nテスト" }, { utf8: "\n" }, { utf8: "한국어" }] },
  { tStartMs: 2000, dDurationMs: 1000, segs: [{ utf8: "ABC" }, { utf8: "\n" }, { utf8: "你好" }, { utf8: "\n" }, { utf8: "DEF" }] }
] }), [
  { from: 0, to: 1, content: "♪ 你懂规则，我也懂 ♪" },
  { from: 1, to: 2, content: "日本語のテスト한국어" },
  { from: 2, to: 3, content: "ABC 你好 DEF" }
]);
eq(S.parseSrv3('<p t="0" d="1000">你懂规则，<br/>我也懂</p><p t="1000" d="1000">hello<br/>世界<br />world</p>'), [
  { from: 0, to: 1, content: "你懂规则，我也懂" },
  { from: 1, to: 2, content: "hello 世界 world" }
]);

// A cached raw body re-parsed with the current parser gets its fixes (CJK join).
eq(S.SITES.youtube.parseSegments('<p t="0" d="1000">你懂规则，<br/>我也懂</p>'), [{ from: 0, to: 1, content: "你懂规则，我也懂" }]);
eq(S.SITES.youtube.parseSegments(JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "日本語の" }, { utf8: "\n" }, { utf8: "テスト" }] }] })), [{ from: 0, to: 1, content: "日本語のテスト" }]);
eq(S.SITES.bilibili.parseSegments({ body: [{ from: 1, to: 2, content: " 你好 " }, { from: 3, to: 4, content: "" }] }), [{ from: 1, to: 2, content: "你好" }]);

// YouTube comments. Current shape: trimmed from a live /next response for
// dQw4w9WgXcQ (2026-10-02), mutations reversed so order must come from threads.
const ytCurrent = {
  "onResponseReceivedEndpoints": [
    {
      "reloadContinuationItemsCommand": {
        "continuationItems": [
          {
            "commentThreadRenderer": {
              "commentViewModel": {
                "commentViewModel": {
                  "commentKey": "EhpVZ3pnZTM0MGRCZ0I3NWhXQm01NEFhQUJBZyAoKAE%3D"
                }
              }
            }
          },
          {
            "commentThreadRenderer": {
              "commentViewModel": {
                "commentViewModel": {
                  "commentKey": "EhpVZ3lFblhmZEMtdW13dlR0OEpGNEFhQUJBZyAoKAE%3D"
                }
              }
            }
          }
        ]
      }
    }
  ],
  "frameworkUpdates": {
    "entityBatchUpdate": {
      "mutations": [
        {
          "entityKey": "EhpVZ3lFblhmZEMtdW13dlR0OEpGNEFhQUJBZyAoKAE%3D",
          "payload": {
            "commentEntityPayload": {
              "key": "EhpVZ3lFblhmZEMtdW13dlR0OEpGNEFhQUJBZyAoKAE%3D",
              "properties": {
                "content": {
                  "content": "Gonna flag this for nudity so I can rick roll the YouTube staff"
                }
              },
              "author": {
                "displayName": "@Oatman69"
              },
              "toolbar": {
                "likeCountNotliked": "567K",
                "likeCountA11y": "567K likes"
              }
            }
          }
        },
        {
          "entityKey": "EhpVZ3pnZTM0MGRCZ0I3NWhXQm01NEFhQUJBZyAoKAE%3D",
          "payload": {
            "commentEntityPayload": {
              "key": "EhpVZ3pnZTM0MGRCZ0I3NWhXQm01NEFhQUJBZyAoKAE%3D",
              "properties": {
                "content": {
                  "content": "can confirm: he never gave us up"
                }
              },
              "author": {
                "displayName": "@YouTube"
              },
              "toolbar": {
                "likeCountNotliked": "322K",
                "likeCountA11y": "322K likes"
              }
            }
          }
        }
      ]
    }
  }
};
// Older shape with the comment inlined, sorted by "Newest" to force the Top switch.
const ytLegacy = {
  onResponseReceivedEndpoints: [{ reloadContinuationItemsCommand: { continuationItems: [
    { commentsHeaderRenderer: { sortMenu: { sortFilterSubMenuRenderer: { subMenuItems: [
      { title: "Top", selected: false, serviceEndpoint: { continuationCommand: { token: "top" } } },
      { title: "Newest", selected: true, serviceEndpoint: { continuationCommand: { token: "new" } } }
    ] } } } },
    { commentThreadRenderer: { comment: { commentRenderer: { authorText: { simpleText: "@a" }, contentText: { runs: [{ text: "first " }, { text: "line" }] }, voteCount: { simpleText: "1.2万" } } } } },
    { commentThreadRenderer: { comment: { commentRenderer: { authorText: { simpleText: "@b" }, contentText: { runs: [{ text: "x" }] }, voteCount: { simpleText: "1,234" } } } } },
    { commentThreadRenderer: { comment: { commentRenderer: { authorText: { simpleText: "@c" }, contentText: { runs: [] } } } } },
    { continuationItemRenderer: {} }
  ] } }]
};
const watchNext = (token) => ({ contents: { itemSectionRenderer: { sectionIdentifier: "comment-item-section", contents: token ? [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } }] : [] } } });
// io whose postJson answers /next by videoId or continuation and get_transcript
// by params or continuation, recording every call as "endpoint:key".
function ytIo(routes, extra = {}) {
  const calls = [];
  const io = {
    doc: { querySelectorAll: () => [{ textContent: '"INNERTUBE_API_KEY":"k","INNERTUBE_CLIENT_VERSION":"2.1","VISITOR_DATA":"vd"' }] },
    subtitleLang: "auto",
    postJson: async (url, body, headers) => {
      const endpoint = url.match(/\/v1\/(\w+)\?/)[1];
      const client = body.context.client.clientName;
      const key = endpoint === "player" ? `${client}:${body.videoId}` : body.videoId || body.continuation || body.params;
      calls.push(`${endpoint}:${key}`);
      assert.strictEqual(headers["X-Goog-Visitor-Id"], "vd");
      assert.strictEqual(headers["X-Youtube-Client-Name"], { WEB: "1", ANDROID: "3", WEB_EMBEDDED_PLAYER: "56" }[client]);
      if (client === "WEB_EMBEDDED_PLAYER") assert.strictEqual(body.context.thirdParty.embedUrl, `https://www.youtube.com/embed/${body.videoId}`);
      if (client === "ANDROID") assert.strictEqual(body.context.client.clientVersion, "21.26.364");
      const answer = routes[`${endpoint}:${key}`];
      if (answer instanceof Error) throw answer;
      if (answer === undefined) throw new Error(`unexpected call ${endpoint}:${key}`);
      return answer;
    },
    ...extra
  };
  return { io, calls };
}
const yt = S.SITES.youtube;
const ref = ytRef;
const pagePlayer = { readPlayer: async () => ytPlayer([ytTracks[3]]) };
// A load fetches tracks first (fresh /next), then comments reuse that response.
async function ytComments(next, byContinuation) {
  const { io, calls } = ytIo({ "next:dQw4w9WgXcQ": next, ...Object.fromEntries(Object.entries(byContinuation).map(([k, v]) => [`next:${k}`, v])) }, pagePlayer);
  await yt.fetchTracks(ref, {}, io);
  return { comments: await yt.fetchComments(ref, {}, io, 20), calls };
}
(async () => {
  await ytLanguageTests();
  let r = await ytComments(watchNext("c0"), { c0: ytCurrent });
  eq(r.calls, ["next:dQw4w9WgXcQ", "next:c0"]);
  eq(r.comments, [
    { uname: "@YouTube", like: 322000, message: "can confirm: he never gave us up" },
    { uname: "@Oatman69", like: 567000, message: "Gonna flag this for nudity so I can rick roll the YouTube staff" }
  ]);
  r = await ytComments(watchNext("c0"), { c0: ytLegacy, top: ytLegacy });
  eq(r.calls, ["next:dQw4w9WgXcQ", "next:c0", "next:top"]);
  eq(r.comments, [{ uname: "@a", like: 12000, message: "first line" }, { uname: "@b", like: 1234, message: "x" }]);
  // Comments turned off: the section has no continuation.
  r = await ytComments(watchNext(""), {});
  eq(r, { comments: [], calls: ["next:dQw4w9WgXcQ"] });
  const metaIo = (playabilityStatus, videoDetails) => ({
    doc: { querySelectorAll: () => [{ textContent: '"INNERTUBE_API_KEY":"k"' }] },
    postJson: async () => ({ playabilityStatus, videoDetails })
  });
  const metaError = (status) =>
    yt.fetchMeta(ref, metaIo(status)).then(() => "", (error) => error.message);
  eq(await metaError({ status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" }), "未能读取网页播放数据（Sign in to confirm your age），请刷新网页后重试");
  eq(await metaError({ status: "AGE_CHECK_REQUIRED" }), "未能读取网页播放数据（AGE_CHECK_REQUIRED），请刷新网页后重试");
  eq(await metaError({ status: "ERROR", reason: "Video unavailable" }), "视频不可播放：Video unavailable");
  // A gate that still ships videoDetails yields usable meta without tracks; the gate text travels with it.
  // Without the page player every gate comes from this extension's own request.
  const gated = await yt.fetchMeta(ref, metaIo({ status: "LOGIN_REQUIRED", reason: "Sign in" }, { title: "T", lengthSeconds: "10" }));
  eq([gated.title, gated.duration, gated.gate], ["T", 10, "未能读取网页播放数据（Sign in），请刷新网页后重试"]);
  eq((await yt.fetchMeta(ref, metaIo({ status: "OK" }, { title: "T" }))).gate, "");

  // Chapters and transcript params from one /next; both chapter shapes.
  const chapterBar = (chapters) => ({ playerOverlays: { playerOverlayRenderer: { decoratedPlayerBarRenderer: { decoratedPlayerBarRenderer: { playerBar: { multiMarkersPlayerBarRenderer: { markersMap: [{ key: "DESCRIPTION_CHAPTERS", value: { chapters } }] } } } } } } });
  const macroPanel = (items) => ({ engagementPanels: [{ engagementPanelSectionListRenderer: { content: { macroMarkersListRenderer: { contents: items } } } }] });
  const bar = chapterBar([
    { chapterRenderer: { title: { simpleText: "Intro" }, timeRangeStartMillis: 0 } },
    { chapterRenderer: { title: { simpleText: "Setup" }, timeRangeStartMillis: 90000 } }
  ]);
  const macro = macroPanel([
    { macroMarkersListItemRenderer: { title: { simpleText: "Intro" }, timeDescription: { simpleText: "0:00" }, onTap: { watchEndpoint: { startTimeSeconds: 0 } } } },
    { macroMarkersListItemRenderer: { title: { runs: [{ text: "Setup" }] }, timeDescription: { simpleText: "1:30" } } },
    { macroMarkersListItemRenderer: { title: { simpleText: "" }, timeDescription: { simpleText: "2:00" } } }
  ]);
  const chapters = [{ title: "Intro", from: 0, to: 0 }, { title: "Setup", from: 90, to: 0 }];
  eq(S.ytChapters(bar), chapters);
  eq(S.ytChapters(macro), chapters);
  eq(S.ytChapters({ ...bar, ...macroPanel([{ macroMarkersListItemRenderer: { title: { simpleText: "Extra" }, timeDescription: { simpleText: "5:00" } } }]) }), chapters);
  eq(S.ytChapters(null), []);
  // A marker without any time is no chapter at 0:00.
  eq(S.ytChapters(macroPanel([...macro.engagementPanels[0].engagementPanelSectionListRenderer.content.macroMarkersListRenderer.contents, { macroMarkersListItemRenderer: { title: { simpleText: "无时间" }, timeDescription: { simpleText: "" } } }])), chapters);
  const transcriptPanel = (params) => ({ engagementPanels: [{ engagementPanelSectionListRenderer: { content: { continuationItemRenderer: { continuationEndpoint: { getTranscriptEndpoint: { params } } } } } }] });
  eq(S.ytTranscriptParams({ ...bar, ...transcriptPanel("P1") }), "P1");
  eq(S.ytTranscriptParams(bar), "");

  // Transcript responses: segment renderers with a continuation and a footer,
  // the view-model page, and the cue-group shape.
  const page1 = {
    actions: [{ updateEngagementPanelAction: { content: { transcriptRenderer: { content: { transcriptSearchPanelRenderer: {
      body: { transcriptSegmentListRenderer: { initialSegments: [
        { transcriptSegmentRenderer: { startMs: "0", endMs: "1500", snippet: { runs: [{ text: "hello " }, { text: "world" }] }, startTimeText: { simpleText: "0:00" } } },
        { transcriptSegmentRenderer: { startMs: "1500", endMs: "2000", snippet: { runs: [{ text: " " }] } } },
        { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "t2" } } } }
      ] } },
      footer: { transcriptFooterRenderer: { languageMenu: { sortFilterSubMenuRenderer: { subMenuItems: [
        { title: "English (auto-generated)", selected: true, continuation: { reloadContinuationData: { continuation: "lang-en" } } },
        { title: "Deutsch", selected: false, continuation: { reloadContinuationData: { continuation: "lang-de" } } }
      ] } } } }
    } } } } } }]
  };
  const page2 = { segments: [{ transcriptSegmentViewModel: { startTimeMs: 2000, endTimeMs: 3000, text: { content: "second page" } } }] };
  const cueGroups = { body: [{ transcriptCueGroupRenderer: { formattedStartOffset: { simpleText: "0:04" }, cues: [
    { transcriptCueRenderer: { cue: { simpleText: "cue one" }, startOffsetMs: "4000", durationMs: "500" } },
    { transcriptCueRenderer: { cue: { simpleText: "cue two" }, startOffsetMs: "4500", durationMs: "0" } }
  ] } }] };
  eq(S.ytParseTranscript(page1), [{ from: 0, to: 1.5, content: "hello world" }]);
  eq(S.ytParseTranscript(page2), [{ from: 2, to: 3, content: "second page" }]);
  eq(S.ytParseTranscript(cueGroups), [{ from: 4, to: 4.5, content: "cue one" }, { from: 4.5, to: 4.5, content: "cue two" }]);

  // Fallback flow: fetchTracks makes the one /next and no transcript call;
  // fetchTranscript reuses it, follows the continuation, labels the language.
  const next = { ...watchNext("c0"), ...bar, ...transcriptPanel("P1") };
  let t = ytIo({ "next:dQw4w9WgXcQ": next, "get_transcript:P1": page1, "get_transcript:t2": page2 }, pagePlayer);
  await yt.fetchMeta(ref, t.io);
  eq(await yt.fetchTracks(ref, {}, t.io), { tracks: [{ ...ytTracks[3], url: "https://y/t?v=1&lang=zh-TW&fmt=json3", isDefault: false, source: "WEB" }], chapters });
  eq(t.calls, ["next:dQw4w9WgXcQ"]);
  const fallback = await yt.fetchTranscript(ref, t.io);
  eq(t.calls, ["next:dQw4w9WgXcQ", "get_transcript:P1", "get_transcript:t2"]);
  eq(fallback, {
    track: { id: "transcript", lang: "", label: "English (auto-generated)（转写文稿）", url: "https://www.youtube.com/youtubei/v1/get_transcript?params=P1", kind: "transcript", isDefault: false },
    raw: [page1, page2]
  });
  eq(yt.parseSegments(fallback.raw), [{ from: 0, to: 1.5, content: "hello world" }, { from: 2, to: 3, content: "second page" }]);
  // Re-selecting the transcript track goes through fetchRaw.
  eq(yt.parseSegments(await yt.fetchRaw({ url: fallback.track.url }, t.io)), JSON.parse(JSON.stringify(yt.parseSegments(fallback.raw))));
  eq(t.calls.length, 5);
  // Unknown language, continuation loop capped at 5 pages.
  const looping = { ...page2, more: { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "t2" } } } } };
  t = ytIo({ "next:dQw4w9WgXcQ": next, "get_transcript:P1": looping, "get_transcript:t2": looping }, pagePlayer);
  await yt.fetchTracks(ref, {}, t.io);
  eq((await yt.fetchTranscript(ref, t.io)).track.label, "转写文稿（默认语言）");
  eq(t.calls.filter((call) => call.startsWith("get_transcript")).length, 5);
  // 429 on the transcript stops after one call and keeps its status.
  t = ytIo({ "next:dQw4w9WgXcQ": next, "get_transcript:P1": Object.assign(new Error("请求失败：429"), { status: 429 }) }, pagePlayer);
  await yt.fetchTracks(ref, {}, t.io);
  eq(await yt.fetchTranscript(ref, t.io).then(() => 0, (error) => error.status), 429);
  eq(t.calls, ["next:dQw4w9WgXcQ", "get_transcript:P1"]);
  // No transcript panel: nothing is fetched.
  t = ytIo({ "next:dQw4w9WgXcQ": watchNext("") }, pagePlayer);
  await yt.fetchTracks(ref, {}, t.io);
  eq(await yt.fetchTranscript(ref, t.io).then(() => "", (error) => error.message), "该视频没有转写文稿");
  eq(t.calls, ["next:dQw4w9WgXcQ"]);

  // Caption URLs are built as yt-dlp builds them.
  const base = "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&exp=xpe&xosf=1&lang=en&signature=s";
  eq(S.ytCaptionUrl(base, { pot: { pot: "P", client: "WEB" } }), "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&exp=xpe&lang=en&signature=s&fmt=json3&pot=P&potc=1&c=WEB");
  eq(S.ytCaptionUrl(base, { fmt: "srv3", tlang: "ja" }), "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&exp=xpe&lang=en&signature=s&fmt=srv3&tlang=ja");
  eq(S.ytCaptionUrl(base, { tlang: "en" }).includes("tlang"), false);
  // The token comes from the newest timedtext request of this video; other videos and tokenless URLs are ignored.
  const potUrls = [
    "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&pot=OLD&potc=1&c=WEB",
    "https://www.youtube.com/api/timedtext?v=other000000&lang=en&pot=X&c=WEB",
    "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&pot=NEW&potc=1&c=WEB",
    "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=de",
    "https://evil.example/api/timedtext?v=dQw4w9WgXcQ&pot=EVIL"
  ];
  eq(S.ytPotFromUrls(potUrls, "dQw4w9WgXcQ"), { pot: "NEW", client: "WEB" });
  eq(S.ytPotFromUrls(potUrls, "other000000"), { pot: "X", client: "WEB" });
  eq(S.ytPotFromUrls(potUrls.slice(3), "dQw4w9WgXcQ"), null);

  // Track sources: page player (token captured when its URLs demand one),
  // ANDROID when the page player has nothing, the embedded player for gates.
  const potTrack = { id: ".en", lang: "en", label: "English", url: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&exp=xpe&lang=en", kind: "manual" };
  const freeTrack = { id: ".de", lang: "de", label: "German", url: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=de", kind: "manual" };
  const signIn = { videoDetails: { videoId: ref.id, title: "T" }, playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in" } };
  const sourcesOf = async (routes, extra) => {
    const t = ytIo({ "next:dQw4w9WgXcQ": watchNext(""), ...routes }, extra);
    await yt.fetchMeta(ref, t.io);
    const tracks = (await yt.fetchTracks(ref, {}, t.io)).tracks;
    return { calls: t.calls.filter((call) => call.startsWith("player")), tracks: tracks.map((item) => `${item.source}:${item.id}:${new URL(item.url).searchParams.get("pot") || "-"}`) };
  };
  let captures = 0;
  const capture = async (videoId) => { captures += 1; eq(videoId, ref.id); return { pot: "TOK", client: "WEB" }; };
  // Page player with a token-free track: no capture, no other player call.
  eq(await sourcesOf({}, { readPlayer: async () => ytPlayer([freeTrack]), capturePot: capture }), { calls: [], tracks: ["WEB:.de:-"] });
  eq(captures, 0);
  // Page player with exp=xpe: the token is captured once and applied to every track.
  eq(await sourcesOf({}, { readPlayer: async () => ytPlayer([potTrack, freeTrack]), capturePot: capture }), { calls: [], tracks: ["WEB:.en:TOK", "WEB:.de:TOK"] });
  eq(captures, 1);
  // exp is a comma list (exp=xpo,xwmhp,xpe): xpe anywhere in it demands the token.
  const listTrack = { ...potTrack, url: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&exp=xpo%2Cxwmhp%2Cxpe&lang=en" };
  captures = 0;
  eq(await sourcesOf({}, { readPlayer: async () => ytPlayer([listTrack]), capturePot: capture }), { calls: [], tracks: ["WEB:.en:TOK"] });
  eq(captures, 1);
  // A second fetchTracks for the same video (expired URLs) reuses the token and re-reads the player.
  const again = ytIo({ "next:dQw4w9WgXcQ": watchNext("") }, { readPlayer: async () => ytPlayer([potTrack]), capturePot: capture });
  eq((await yt.fetchTracks(ref, {}, again.io)).tracks.map((item) => item.source), ["WEB"]);
  eq(captures, 1);
  // Capture fails: token-demanding tracks are dropped and ANDROID answers.
  eq(await sourcesOf({ "player:ANDROID:dQw4w9WgXcQ": ytPlayer([freeTrack]) }, { readPlayer: async () => ytPlayer([potTrack]), capturePot: async () => null }), { calls: ["player:ANDROID:dQw4w9WgXcQ"], tracks: ["ANDROID:.de:-"] });
  // Token rejected (every WEB track came back empty): withoutPot skips WEB and sends ANDROID's tracks without the token.
  eq(await sourcesOf({ "player:ANDROID:dQw4w9WgXcQ": ytPlayer([freeTrack]) }, { readPlayer: async () => ytPlayer([potTrack]), capturePot: capture, withoutPot: true }), { calls: ["player:ANDROID:dQw4w9WgXcQ"], tracks: ["ANDROID:.de:-"] });
  // The retry keeps the first attempt's cached token, but still drops ANDROID's token-demanding tracks and captures nothing.
  eq(await sourcesOf({ "player:ANDROID:dQw4w9WgXcQ": ytPlayer([potTrack, freeTrack]) }, { readPlayer: async () => ytPlayer([potTrack]), capturePot: capture, withoutPot: true }), { calls: ["player:ANDROID:dQw4w9WgXcQ"], tracks: ["ANDROID:.de:-"] });
  eq(captures, 1);
  // Page player names another video (SPA leftovers): a WEB player call replaces it.
  eq(await sourcesOf({ "player:WEB:dQw4w9WgXcQ": ytPlayer([freeTrack]) }, { readPlayer: async () => ({ ...ytPlayer([potTrack]), videoDetails: { videoId: "other000000" } }) }), { calls: ["player:WEB:dQw4w9WgXcQ"], tracks: ["WEB:.de:-"] });
  // A WEB player call answering with another video is rejected, not used.
  const wrong = ytIo({ "player:WEB:dQw4w9WgXcQ": { ...ytPlayer([freeTrack]), videoDetails: { videoId: "other000000", title: "T" } } });
  eq(await yt.fetchMeta(ref, wrong.io).then(() => "", (error) => error.message), "播放器返回的是另一个视频，请刷新网页后重试");
  // Gated on WEB and ANDROID: the embedded player is tried, with the embed URL.
  eq(await sourcesOf({ "player:ANDROID:dQw4w9WgXcQ": signIn, "player:WEB_EMBEDDED_PLAYER:dQw4w9WgXcQ": ytPlayer([freeTrack]) }, { readPlayer: async () => signIn }), { calls: ["player:ANDROID:dQw4w9WgXcQ", "player:WEB_EMBEDDED_PLAYER:dQw4w9WgXcQ"], tracks: ["WEB_EMBEDDED_PLAYER:.de:-"] });
  // Nothing gated and nothing found: no embedded call, empty list for the transcript fallback.
  eq(await sourcesOf({ "player:ANDROID:dQw4w9WgXcQ": ytPlayer([]) }, { readPlayer: async () => ytPlayer([]) }), { calls: ["player:ANDROID:dQw4w9WgXcQ"], tracks: [] });
  // fetchMeta: gate reported with details present, thrown without; upload date from microformat.
  let m = ytIo({}, { readPlayer: async () => ({ ...signIn, microformat: { playerMicroformatRenderer: { publishDate: "2009-10-25T00:00:00-07:00" } } }) });
  eq((await yt.fetchMeta(ref, m.io)).gate, "该视频需要登录或年龄验证，暂不支持（Sign in）");
  eq((await yt.fetchMeta(ref, m.io)).uploadDate, "2009-10-25");
  m = ytIo({ "player:WEB:dQw4w9WgXcQ": { playabilityStatus: { status: "AGE_VERIFICATION_REQUIRED" } }, "player:ANDROID:dQw4w9WgXcQ": { playabilityStatus: { status: "AGE_VERIFICATION_REQUIRED" } } });
  eq(await yt.fetchMeta(ref, m.io).then(() => "", (error) => error.message), "未能读取网页播放数据（AGE_VERIFICATION_REQUIRED），请刷新网页后重试");
  // The page plays without captions and only this extension's own ANDROID call is gated: no gate, so the read
  // ends as 视频没有字幕 (failure "") instead of a sign-in reason.
  m = ytIo({ "player:ANDROID:dQw4w9WgXcQ": signIn, "player:WEB_EMBEDDED_PLAYER:dQw4w9WgXcQ": ytPlayer([]), "next:dQw4w9WgXcQ": watchNext("") }, { readPlayer: async () => ytPlayer([]) });
  const playable = await yt.fetchMeta(ref, m.io);
  eq(playable.gate, "");
  const none = await S.loadSubtitle(yt, ref, playable, m.io);
  eq([none.track, none.failure], [null, ""]);
  // The page itself gated: its reason is the read's failure.
  m = ytIo({ "player:ANDROID:dQw4w9WgXcQ": signIn, "player:WEB_EMBEDDED_PLAYER:dQw4w9WgXcQ": ytPlayer([]), "next:dQw4w9WgXcQ": watchNext("") }, { readPlayer: async () => signIn });
  eq((await S.loadSubtitle(yt, ref, await yt.fetchMeta(ref, m.io), m.io)).failure, "该视频需要登录或年龄验证，暂不支持（Sign in）");
  // WBI: w_rid is md5(sorted query + mixin key), with !'()* stripped from values.
  const md5 = (text) => crypto.createHash("md5").update(text).digest("hex");
  const mixinKey = S.biliMixinKey("https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png", "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png");
  eq(mixinKey.length, 32);
  const wbiQuery = "aid=116420927166252&bvid=BV1g1dLBPEHV&cid=37589944385&foo=abcd%20%E4%B8%AD&wts=1700000000";
  eq(S.biliWbiSign({ bvid: "BV1g1dLBPEHV", cid: 37589944385, aid: 116420927166252, foo: "a!b'(c)*d 中" }, mixinKey, 1700000000), `${wbiQuery}&w_rid=${md5(wbiQuery + mixinKey)}`);
  // Lengths around the md5 block boundaries.
  for (const n of [0, 40, 41, 48, 1000]) {
    const q = `s=${"a".repeat(n)}&wts=1`;
    eq(S.biliWbiSign({ s: "a".repeat(n) }, "", 1), `${q}&w_rid=${md5(q)}`);
  }
  // fetchTracks signs wbi/v2 with the nav key when the caller opts in.
  const biliIo = (nav) => {
    const calls = [];
    const fetchJson = async (url) => {
      calls.push(url);
      if (url.includes("/nav")) return nav;
      return { code: 0, data: { subtitle: { subtitles: [{ id: 7, lan: "ai-zh", lan_doc: "中文", subtitle_url: "//aisubtitle.hdslb.com/a.json" }] } } };
    };
    return { calls, io: { fetchJson, signWbi: true } };
  };
  const biliRef = { site: "bilibili", id: "BV1g1dLBPEHV", part: null };
  const biliMeta = { aid: "116420927166252", cid: "37589944385" };
  let b = biliIo({ code: -101, data: { wbi_img: { img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png", sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png" } } });
  const tracks = (await S.SITES.bilibili.fetchTracks(biliRef, biliMeta, b.io)).tracks;
  eq(tracks.map((item) => [item.id, item.kind, item.url]), [["7", "ai", "https://aisubtitle.hdslb.com/a.json"]]);
  const signed = new URL(b.calls[1]);
  eq(signed.pathname, "/x/player/wbi/v2");
  const unsignedQuery = `aid=${biliMeta.aid}&bvid=${biliRef.id}&cid=${biliMeta.cid}&wts=${signed.searchParams.get("wts")}`;
  eq(signed.searchParams.get("w_rid"), md5(unsignedQuery + mixinKey));
  // The key is reused for ten minutes, so the next video costs no nav request.
  b = biliIo(null);
  await S.SITES.bilibili.fetchTracks(biliRef, biliMeta, b.io);
  eq(b.calls.length, 1);
  // Callers that don't opt in (the video page) send the unsigned query and never ask nav.
  b = biliIo(null);
  delete b.io.signWbi;
  await S.SITES.bilibili.fetchTracks(biliRef, biliMeta, b.io);
  eq(b.calls, [`https://api.bilibili.com/x/player/wbi/v2?aid=${biliMeta.aid}&cid=${biliMeta.cid}&bvid=${biliRef.id}`]);
  // A logged-out answer is reported, not mistaken for a video without subtitles.
  const loggedOut = { fetchJson: async () => ({ code: 0, data: { need_login_subtitle: true, subtitle: { subtitles: [] } } }) };
  eq((await S.SITES.bilibili.fetchTracks(biliRef, biliMeta, loggedOut)).needLogin, true);
  // view_points in milliseconds: every time of the response, the short ones too.
  const msPoints = { fetchJson: async () => ({ code: 0, data: { subtitle: { subtitles: [] }, view_points: [{ content: "开头", from: 0, to: 5000 }, { content: "中段", from: 5000, to: 100000 }] } }) };
  eq((await S.SITES.bilibili.fetchTracks(biliRef, biliMeta, msPoints)).chapters.map((c) => c.from), [0, 5]);
  // A deleted or hidden video is not worth retrying.
  for (const code of [-404, 62012]) {
    const gone = { fetchJson: async () => ({ code, message: "啊叻？视频不见了？" }) };
    await assert.rejects(S.SITES.bilibili.fetchMeta(biliRef, gone), (e) => e.retryable === false && e.code === code);
  }
  // B站 risk control, whichever io it comes through (HTTP 412 as status, a risk code, a player answer without a subtitle
  // object): THROTTLED in the one sentence, and no fallback request to player/v2 or view.
  for (const answer of [Object.assign(new Error("HTTP 412"), { status: 412 }), Object.assign(new Error("HTTP 429"), { status: 429 }), { code: -352, message: "风控校验失败" }, { code: 0, data: {} }]) {
    const urls = [];
    const io = { fetchJson: async (url) => (urls.push(url), answer instanceof Error ? Promise.reject(answer) : answer) };
    await assert.rejects(S.SITES.bilibili.fetchTracks(biliRef, biliMeta, io), (e) => e.code === "THROTTLED" && e.message === "B站限流，请稍后再试", JSON.stringify(answer));
    eq(urls.map((u) => new URL(u).pathname), ["/x/player/wbi/v2"]);
    if (answer.code === 0) continue;
    urls.length = 0;
    await assert.rejects(S.SITES.bilibili.fetchMeta(biliRef, io), (e) => e.code === "THROTTLED");
    eq(urls.map((u) => new URL(u).pathname), ["/x/web-interface/view/detail"]);
  }

  // J1: a subtitle file's 429 (换字幕 reads it alone) is the same limit, with its status kept for the page's one wait.
  await assert.rejects(
    S.SITES.bilibili.fetchRaw({ url: "https://aisubtitle.hdslb.com/x.json" }, { fetchJson: async () => Promise.reject(Object.assign(new Error("B站请求失败 HTTP 429"), { status: 429 })) }),
    (e) => e.code === "THROTTLED" && e.status === 429 && e.message === "B站限流，请稍后再试"
  );

  // Subtitle cache: same key format content.js always wrote; entries hold the raw response.
  const cache = S.subtitleCache;
  eq(cache.key({ videoId: "BV1", cid: "9", subtitleId: "7" }), "mdg_subtitle_cache_BV1_9_id_7");
  eq(cache.key({ videoId: "v", cid: "", subtitleUrl: "https://a.com/x.json?auth=1" }), "mdg_subtitle_cache_v__url_a.com/x.json");
  eq(cache.key({ videoId: "v", cid: "", lang: " EN " }), "mdg_subtitle_cache_v__lang_en");
  eq(await cache.load("mdg_subtitle_cache_missing"), null);
  store.mdg_subtitle_cache_old = { body: [{ from: 0, to: 1, content: "parsed, no raw" }], timestamp: Date.now() };
  eq(await cache.load("mdg_subtitle_cache_old"), null);
  // Caps: entries past SUBTITLE_CACHE_DAYS go, then the oldest beyond SUBTITLE_CACHE_ENTRIES.
  const L = ctx.MdgLimits;
  store.mdg_subtitle_cache_stale = { raw: {}, timestamp: Date.now() - (L.SUBTITLE_CACHE_DAYS + 1) * 86400000 };
  store.unrelated = { timestamp: 0 };
  for (let i = 0; i < L.SUBTITLE_CACHE_ENTRIES; i += 1) store[`mdg_subtitle_cache_n${i}`] = { raw: {}, timestamp: Date.now() - 1000 - i };
  await cache.save("mdg_subtitle_cache_new", { body: [] });
  const cachedKeys = Object.keys(store).filter((key) => key.startsWith(L.KEYS.subtitleCachePrefix));
  eq(cachedKeys.length, L.SUBTITLE_CACHE_ENTRIES);
  // new + old + n0..n49 = 52 recent entries, so the two oldest go.
  eq(["mdg_subtitle_cache_stale", `mdg_subtitle_cache_n${L.SUBTITLE_CACHE_ENTRIES - 2}`, `mdg_subtitle_cache_n${L.SUBTITLE_CACHE_ENTRIES - 1}`].some((key) => key in store), false);
  eq("mdg_subtitle_cache_new" in store && "unrelated" in store, true);

  // fetchRawCached: a hit skips the network; a rejected body is fetched again and not cached.
  const bili = S.SITES.bilibili;
  const raw = (to) => ({ body: [{ from: 0, to, content: "x" }] });
  const track = { id: "7", lang: "ai-zh", url: "https://aisubtitle.hdslb.com/a.json" };
  const ids = { videoId: "BV1", cid: "9" };
  let fetched = 0;
  const rawIo = (answer) => ({ fetchJson: async () => ((fetched += 1), answer) });
  eq(await S.fetchRawCached(bili, track, ids, rawIo(raw(10))), raw(10));
  eq(store.mdg_subtitle_cache_BV1_9_id_7.raw, raw(10));
  eq(await S.fetchRawCached(bili, track, ids, rawIo(raw(99))), raw(10));
  eq(fetched, 1);
  const long = (body) => body.length > 0 && body[0].to > 50;
  eq(await S.fetchRawCached(bili, track, ids, rawIo(raw(20)), long), raw(20));
  eq([fetched, store.mdg_subtitle_cache_BV1_9_id_7.raw], [2, raw(10)]);
  eq(await S.fetchRawCached(bili, track, ids, rawIo({ body: [] })), raw(10));

  // loadSubtitle: the one subtitle step of the video page, the side panel follow-up and 分拣台. A fake site answers
  // each track id from `bodies` (a segment list, or an Error to throw) and logs every request.
  const fit = [{ from: 0, to: 95, content: "ok" }];
  const tooLong = [{ from: 0, to: 2, content: "a" }, { from: 1200, to: 1202, content: "b" }];
  const limit = () => Object.assign(new Error("请求失败：429"), { status: 429 });
  const fake = (tracks, bodies, extra = {}) => {
    const calls = [];
    const site = {
      id: "x",
      fetchTracks: async (ref, meta, io) => (calls.push(io.withoutPot ? "list:noPot" : "list"), tracks instanceof Error ? Promise.reject(tracks) : { tracks }),
      fetchRaw: async (t) => (calls.push(t.id), bodies[t.id] instanceof Error ? Promise.reject(bodies[t.id]) : bodies[t.id]),
      parseSegments: (raw) => raw || [],
      ...extra
    };
    return { calls, site };
  };
  const load = (f, opts, io = { fresh: true }, meta = { duration: 100, cid: "1" }) => S.loadSubtitle(f.site, { id: "V" }, meta, io, opts);
  const two = [{ id: "a", url: "https://x/a", lang: "zh" }, { id: "b", url: "https://x/b", lang: "en" }];
  let f;

  // The saved choice goes first; the first track matching the video's length wins and is cached.
  f = fake(two, { a: fit, b: fit });
  let got = await load(f, { prefer: { previousId: "b" } }, {});
  eq([got.track.id, got.mismatch, got.failure, f.calls], ["b", null, "", ["list", "b"]]);
  eq(store.mdg_subtitle_cache_V_1_id_b.raw, fit);
  // A later read takes the cached body; io.fresh (the video page's load) goes to the network.
  f = fake(two, { a: fit, b: fit });
  eq([(await load(f, { prefer: { previousId: "b" } }, {})).track.id, f.calls], ["b", ["list"]]);
  f = fake(two, { a: fit, b: fit });
  await load(f, { prefer: { previousId: "b" } });
  eq(f.calls, ["list", "b"]);

  // Nothing matches: the list is read and walked once more, then the first mismatched body is used with its check,
  // and not cached.
  delete store.mdg_subtitle_cache_V_1_id_a;
  f = fake(two, { a: tooLong, b: new Error("请求失败：404") });
  got = await load(f);
  eq([got.track.id, got.body.length, got.mismatch.reason, f.calls], ["a", 2, "too-long", ["list", "a", "b", "list", "a", "b"]]);
  eq("mdg_subtitle_cache_V_1_id_a" in store, false);

  // A limit ends the walk at once, no second list: a mismatched body already read is used, otherwise the limit throws.
  f = fake(two, { a: tooLong, b: limit() });
  got = await load(f);
  eq([got.track.id, got.mismatch.reason, f.calls], ["a", "too-long", ["list", "a", "b"]]);
  f = fake(two, { a: limit(), b: fit });
  await assert.rejects(load(f), (e) => e.status === 429);
  eq(f.calls, ["list", "a"]);
  f = fake(Object.assign(new Error("风控"), { code: "THROTTLED" }), {});
  await assert.rejects(load(f), (e) => e.code === "THROTTLED");
  // The second list read limited: the mismatched subtitle already in hand is used with its warning.
  {
    let lists = 0;
    f = fake(two, { a: tooLong, b: tooLong }, {
      fetchTracks: async () => (++lists === 1 ? { tracks: two } : Promise.reject(Object.assign(new Error("风控"), { code: "THROTTLED" })))
    });
    got = await load(f);
    eq([got.track.id, got.mismatch.reason, lists], ["a", "too-long", 2]);
    // Nothing usable in hand: the limit throws.
    lists = 0;
    f = fake(two, { a: new Error("请求失败：404"), b: new Error("请求失败：404") }, {
      fetchTracks: async () => (++lists === 1 ? { tracks: two } : Promise.reject(Object.assign(new Error("风控"), { code: "THROTTLED" })))
    });
    await assert.rejects(load(f), (e) => e.code === "THROTTLED");
  }

  // Empty bodies (YouTube's answer to a rejected PO token), even next to another failure: the second list goes without
  // the token, and nothing usable is a failure with its reason.
  f = fake(two, { a: [], b: new Error("请求失败：404") });
  got = await load(f);
  eq([got.track, got.failure, f.calls], [null, "字幕文件为空", ["list", "a", "b", "list:noPot", "a", "b"]]);
  // A failed list is a failure, reason without the full stop; no tracks at all is not.
  eq((await load(fake(new Error("网络断了。"), {}))).failure, "网络断了");
  got = await load(fake([], {}));
  eq([got.track, got.failure], [null, ""]);
  // B站's logged-out answer is its own state, not a failure.
  got = await load(fake([], {}, { fetchTracks: async () => ({ tracks: [], needLogin: true }) }));
  eq([got.track, got.failure, got.needLogin], [null, "", true]);
  eq((await load(fake(two, { a: fit }))).needLogin, false);

  // YouTube's transcript, when the tracks all fail or the video is gated; a failed transcript leaves the gate as the
  // reason. L11: a limit stops there too, no transcript request.
  const transcript = { track: { id: "transcript", url: "https://x/t", label: "转写文稿" }, raw: fit };
  let transcripts = 0;
  f = fake(two, { a: new Error("请求失败：404"), b: new Error("请求失败：404") }, { fetchTranscript: async () => (transcripts++, transcript) });
  got = await load(f);
  eq([got.track.id, got.tracks.map((t) => t.id)], ["transcript", ["transcript", "a", "b"]]);
  f = fake(two, { a: limit() }, { fetchTranscript: async () => (transcripts++, transcript) });
  await assert.rejects(load(f), (e) => e.status === 429);
  eq(transcripts, 1, "a limit asks for no transcript");
  f = fake([], {}, { fetchTranscript: async () => transcript });
  eq((await load(f, {}, { fresh: true }, { duration: 100, gate: "要登录" })).track.id, "transcript");
  f = fake([], {}, { fetchTranscript: async () => Promise.reject(new Error("没有转写文稿")) });
  eq((await load(f, {}, { fresh: true }, { duration: 100, gate: "要登录" })).failure, "要登录");
  // A9: the list failed (no PO token): the transcript still serves; when it fails too, the list's reason stays.
  f = fake(new Error("YouTube 拒绝了字幕请求"), {}, { fetchTranscript: async () => transcript });
  eq((await load(f)).track?.id, "transcript");
  f = fake(new Error("YouTube 拒绝了字幕请求"), {}, { fetchTranscript: async () => Promise.reject(new Error("没有转写文稿")) });
  eq((await load(f)).failure, "YouTube 拒绝了字幕请求");

  // B站's player/v2 (asked when wbi/v2 fails, or alone without an aid) hands out other videos' subtitles at random:
  // its subtitle is used only when it matches the video's length. A mismatched one from wbi/v2 is used with its check.
  {
    const listed = { code: 0, data: { subtitle: { subtitles: [{ id: 7, lan: "ai-zh", lan_doc: "中文", subtitle_url: "//aisubtitle.hdslb.com/a.json" }] } } };
    const biliLoad = (wbi, body, meta = { ...biliMeta, duration: 100 }) =>
      S.loadSubtitle(bili, biliRef, meta, { fresh: true, fetchJson: async (url) => (url.includes("/x/player/wbi/v2") ? wbi : url.includes("/x/player/v2") ? listed : { body }) });
    const down = { code: -400, message: "请求错误" };
    got = await biliLoad(down, tooLong);
    eq([got.track, got.body, got.mismatch, got.failure, got.needLogin], [null, [], null, "旧接口返回的字幕时长对不上，没有采用", false]);
    eq((await biliLoad(down, tooLong, { cid: biliMeta.cid, duration: 100 })).failure, "旧接口返回的字幕时长对不上，没有采用");
    got = await biliLoad(down, fit);
    eq([got.track.id, got.body.length, got.mismatch, got.failure], ["7", 1, null, ""]);
    got = await biliLoad(listed, tooLong);
    eq([got.track.id, got.body.length, got.mismatch.reason, got.failure], ["7", 2, "too-long", ""]);
    // The list read again after a mismatch came from wbi/v2: its subtitle is the one judged.
    let asked = 0;
    const flaky = { fresh: true, fetchJson: async (url) => (url.includes("/x/player/wbi/v2") ? (asked++ ? listed : down) : url.includes("/x/player/v2") ? listed : { body: tooLong }) };
    got = await S.loadSubtitle(bili, biliRef, { ...biliMeta, duration: 100 }, flaky);
    eq([got.track.id, got.mismatch.reason, asked], ["7", "too-long", 2]);
  }

  // step sees every wait: once it throws (the video page's run guard) nothing more is asked.
  f = fake(two, { a: tooLong, b: fit });
  let waits = 0;
  const stale = Object.assign(new Error("stale"), { code: "STALE_RUN" });
  await assert.rejects(load(f, { step: async (p) => ((await p), ++waits === 2 ? Promise.reject(stale) : (await p)) }), (e) => e === stale);
  eq(f.calls, ["list", "a"]);

  // A hot comment is cleaned in one place (匿名 for no name, 500 characters): cleanComment, which note.js and background read.
  const cleaned = ctx.MdgSites.cleanComment({ uname: " ", like: "x", message: ` ${"字".repeat(600)} ` });
  assert.deepStrictEqual([cleaned.uname, cleaned.like, cleaned.message.length], ["匿名", 0, 500]);
  for (const f of PS.shipped.filter((f) => f !== "sites.js")) {
    assert.ok(!/"匿名"|slice\(0, 500\)/.test(PS.read(f)), `${f} cleans comments itself`);
  }
  // The reason helper: one copy here (note.js, the popup and content.js read it); durations are TriageUi.fmtDuration.
  assert.strictEqual(ctx.MdgSites.trimReason("网络断了。 "), "网络断了");
  for (const f of [...PS.pageCode, "note.js"]) {
    const src = PS.read(f);
    assert.ok(!/function formatDuration\(/.test(src) && !src.includes("[。.！!；;，,\\s]+$"), `${f} writes a shared helper itself`);
  }
  assert.strictEqual(fs.readFileSync(path.join(__dirname, "content.js"), "utf8").split("没有找到可联动的视频播放器").length, 2, "content.js writes the no-player sentence once");
  // C199: one context → link (notes, saved conversations, the video page). The part counts unless pageCount says one
  // part: a conversation saved without pageCount keeps its P2 (as note.js did), a single-part video drops a stray ?p=
  // (as the background and the video page did). Reader mode and tracking params never stay.
  const bv = "https://www.bilibili.com/video/BV1xx411c7mD/";
  eq(
    [
      S.videoUrl({ site: "bilibili", videoId: "BV1xx411c7mD", pageIndex: 2 }),
      S.videoUrl({ site: "bilibili", videoId: "BV1xx411c7mD", pageIndex: 3, pageCount: 1 }),
      S.videoUrl({ site: "bilibili", videoId: "BV1xx411c7mD", pageIndex: 2, pageCount: 4 }),
      S.videoUrl({ url: `${bv}?p=2&mdg_reader=1&spm_id_from=x`, pageIndex: 2 }),
      S.videoUrl({ site: "youtube", videoId: "dQw4w9WgXcQ", pageIndex: 2, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=9" }),
      S.videoUrl({ url: " https://example.com/a " })
    ],
    [`${bv}?p=2`, bv, `${bv}?p=2`, `${bv}?p=2`, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://example.com/a"]
  );
  // L8: a video context's fields have one shape (the background, the side panel's conversations and placeholders).
  eq(S.contextRef({ bvid: "BV1xx411c7mD", pageIndex: "2", title: " T " }), {
    title: "T", url: "", author: "", uploadDate: "", site: "bilibili", videoId: "BV1xx411c7mD", cid: "", aid: "", pageIndex: 2, pageCount: 0,
    pageTitle: "", subtitleLang: "", selectedSubtitleId: "", selectedSubtitleUrl: "", isVideoContext: true
  });
  eq(S.contextRef(null).pageIndex, 1);
  for (const f of PS.pageCode) {
    assert.ok(!/selectedSubtitleUrl: String\(\w+\.selectedSubtitleUrl/.test(PS.read(f)), `${f} shapes a video context itself; use MdgSites.contextRef`);
  }

  // K15: one wait for a tab to load (background's write, side panel's jump), one pair of sentences for both.
  {
    const T = ctx.MdgErrors.TEXT;
    chrome.tabs = { get: async () => Promise.reject(new Error("No tab with id: 9")) };
    await assert.rejects(S.waitTabLoaded(9), (e) => e.message === T.tabClosed);
    chrome.tabs = { get: async (id) => ({ id, status: "loading" }) };
    await assert.rejects(S.waitTabLoaded(9, -1), (e) => e.message === T.tabLoadTimeout);
    chrome.tabs = { get: async (id) => ({ id, status: "complete" }) };
    eq(await S.waitTabLoaded(9), { id: 9, status: "complete" });
    delete chrome.tabs;
  }

  console.log("sites selftest ok");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
