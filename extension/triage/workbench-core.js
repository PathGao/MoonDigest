"use strict";

// Similar titles are candidates for comparison, never evidence for deletion.
// Cap common postings so a shared series prefix doesn't produce n² pairs.
function wbSimilar(items) {
  const episode = /(?:第?\d+[集期课章部]|[上中下]集)$/;
  const index = new Map(), matches = new Map();
  const link = (a, b, score) => {
    const list = matches.get(a) || [];
    list.push({ b, score });
    list.sort((x, y) => y.score - x.score);
    matches.set(a, list.slice(0, 3));
  };
  for (const item of items) {
    if (item.invalid || item.hidden) continue;
    const title = (item.title || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 120);
    if (title.length < 5) continue;
    const grams = new Set();
    for (let i = 2; i < title.length; i++) grams.add(title.slice(i - 2, i + 1));
    const hits = new Map();
    for (const word of grams) {
      const group = index.get(word) || [];
      if (group.length >= 40) continue;
      for (const other of group) hits.set(other, (hits.get(other) || 0) + 1);
      if (!group.length) index.set(word, group);
    }
    for (const [other, n] of hits) {
      const score = 2 * n / (grams.size + other.size);
      if (score < 0.62 || other.title !== title && (episode.test(title) || episode.test(other.title))) continue;
      link(item.bvid, other.id, score);
      link(other.id, item.bvid, score);
    }
    const entry = { id: item.bvid, size: grams.size, title };
    for (const word of grams) {
      const group = index.get(word);
      if (group.length < 40) group.push(entry);
    }
  }
  return matches;
}

function wbClause(part) {
  if (/^(?:重复收藏|跨夹重复收藏|(?:同时)?在多个收藏夹里)$/.test(part)) return ["multiFolder", true];
  if (/^已保留$/.test(part)) return ["markedKeep", true];
  if (/^已失效$/.test(part)) return ["invalid", true];
  if (/^(?:已看完|看完|未看完|没看完)$/.test(part)) return ["watch", /^[未没]/.test(part) ? "partial" : "done"];
  if (/^(?:已有|有|没有|无)摘要$/.test(part)) return ["hasSummary", !/^[没无]/.test(part)];
  if (/^(?:有|没有|无)字幕$/.test(part)) return ["noSubtitle", part !== "有字幕"];

  // Require quotes for free text so a trailing unparsed command cannot become part of the keyword.
  const title = /^(排除)?标题(不)?(?:包含|含)\s*(?:「([^「」]+)」|“([^“”]+)”|([a-zA-Z0-9+#.-]+|直播|广告|回放))$/.exec(part);
  if (title) {
    const term = (title[3] || title[4] || title[5]).trim();
    if (!term || (title[1] && title[2])) return null;
    return [title[1] || title[2] ? "excludeTitle" : "titleTerms", [term]];
  }

  const bound = /^(收藏|时长)\s*(超过|至少|满|不足|不到|少于|不超过)\s*(\d{1,8})\s*(天|秒|分钟|小时)$/.exec(part);
  if (!bound) return null;
  const [, field, op, n, unit] = bound;
  if ((field === "收藏") !== (unit === "天")) return null;
  const key = (["超过", "至少", "满"].includes(op) ? "min" : "max") + (unit === "天" ? "Days" : "Seconds");
  let value = Number(n) * ({ 天: 1, 秒: 1, 分钟: 60, 小时: 3600 })[unit];
  if (op === "超过") value++;
  if (/不足|不到|少于/.test(op)) value--;
  return value < 0 ? null : [key, value];
}

// Every clause must match in full. A partial parse could silently broaden a later batch action.
function wbLocalPlan(instruction) {
  if (typeof instruction !== "string" || instruction.length > 2000) return null;
  const filters = {};
  let sort;
  const orders = {
    收藏时间从新到旧: "new", 最近收藏优先: "new", 收藏时间从旧到新: "old", 最早收藏优先: "old",
    时长从短到长: "short", 短的在前: "short", 时长从长到短: "long", 长的在前: "long"
  };
  for (const raw of instruction.trim().replace(/。$/, "").split(/[,，、且]/)) {
    const part = raw.trim().replace(/^(?:在这些里面|在这些中)?(?:只看|找出|筛选出|筛选)?/, "")
      .replace(/(?:的视频|的)$/, "").trim();
    const order = part.replace(/^按/, "").replace(/排序$/, "");
    if (Object.hasOwn(orders, order)) {
      if (sort) return null;
      sort = orders[order];
      continue;
    }
    const clause = wbClause(part);
    if (!clause || Object.hasOwn(filters, clause[0])) return null;
    filters[clause[0]] = clause[1];
  }
  if (filters.minDays > filters.maxDays || filters.minSeconds > filters.maxSeconds) return null;
  return { filters, ...(sort && { sort }), reason: "按本地规则筛选" };
}

function wbTest(it, f, context) {
  const contains = (s, word) => String(s || "").toLowerCase().includes(word.toLowerCase());
  if (f.hasSummary != null && f.hasSummary !== context.hasSummary) return false;
  if (f.noSubtitle != null && f.noSubtitle !== context.noSubtitle) return false;
  if (f.titleTerms && !f.titleTerms.some(w => contains(it.title, w))) return false;
  if (f.invalid != null && f.invalid !== Boolean(it.invalid || it.hidden)) return false;
  if (f.markedKeep != null && f.markedKeep !== context.saved) return false;
  if (f.multiFolder != null && f.multiFolder !== context.duplicate) return false;
  if (f.watch && context.watch !== f.watch) return false;
  if (f.minDays != null || f.maxDays != null) {
    if (!it.favTime) return false;
    const days = Math.floor((context.now / 1000 - it.favTime) / 86400);
    if (days < f.minDays || days > f.maxDays) return false;
  }
  if ((f.minSeconds != null || f.maxSeconds != null) && (!it.duration || it.duration < f.minSeconds || it.duration > f.maxSeconds)) return false;
  if (f.up && !contains(it.upper, f.up)) return false;
  if (f.folder && !context.folders().some(name => contains(name, f.folder))) return false;
  if (f.tag && !context.tags().some(tag => contains(tag, f.tag))) return false;
  if (f.excludeTitle?.some(w => contains(it.title, w))) return false;
  if (f.terms || f.exclude) {
    const text = context.text();
    if (f.terms && !f.terms.some(w => contains(text, w))) return false;
    if (f.exclude?.some(w => contains(text, w))) return false;
  }
  return true;
}

function wbWatch(percent, threshold) {
  if (percent == null || percent < 0) return "";
  if (percent >= threshold) return "done";
  return percent ? "partial" : "none";
}

function wbAging(it, now) {
  return it.pubdate > 0 && now / 1000 - it.pubdate > 365 * 86400 &&
    /(?:选购|购买指南|推荐购买|年度推荐|本周|本月|新品|最新|限时|特价|价格|报价|双十[一二]|618|版本更新|更新日志|\d{4}年?盘点)/i.test(it.title);
}
