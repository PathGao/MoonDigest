"use strict";

const WB_VERDICTS = { keep: "建议保留", unsure: "需要判断", drop: "建议清理", none: "暂无建议" };
const WB_SCOPES = {
  inbox: "待分拣", saved: MdgErrors.LABEL.kept, later: "待播", all: "全部视频",
  similar: "内容相似", old: "可能过时", unseen: "长期未看完", dup: "重复收藏", invalid: MdgErrors.LABEL.invalid
};
const WB_HINTS = {
  similar: "标题相近的候选，打开对比确认内容是否重合",
  old: "发布超过一年且标题涉及价格、版本或时限，仅供复核",
  unseen: "收藏超过半年，有观看记录但尚未看完",
  dup: "同一视频出现在多个勾选的收藏夹中"
};
const WB_LIMIT = 60;
const wbButton = (key, label, attrs = "") => `<button type="button" data-wb="${key}" ${attrs}>${esc(label)}</button>`;
const wbDialog = () => $("wbDialog");

function startWorkbench() {
  S.wb = { scope: "inbox", tab: "", filters: [], sort: "", limit: WB_LIMIT, later: new Set(), now: Date.now(), epoch: 0 };
  document.body.classList.add("workbench");
  el.sortBox.insertAdjacentHTML("beforebegin", wbButton("filters", "筛选", 'id="wbFilter"'));
  el.folderList.previousElementSibling.hidden = true;
  el.helpBtn.insertAdjacentHTML("beforebegin", '<a class="wb-classic" href="?classic" target="_blank" rel="noopener">经典版</a>');
  const dock = document.createElement("div");
  dock.className = "wb-dock stagebar";
  el.tagFilter.parentElement.after(dock);
  const command = document.createElement("form");
  command.id = "wbCommand";
  command.innerHTML = '<input id="wbQuery" aria-label="整理要求" maxlength="2000" placeholder="例如，重复收藏，排除标题含直播的，短的在前"><button>预览筛选</button>';
  command.onsubmit = e => {
    e.preventDefault();
    wbOrganize($("wbQuery").value);
    if ($("wbQuery").value.trim()) wbRequest(false);
  };
  dock.append(el.listHeader, command, el.favSel);
  new ResizeObserver(() => $("main").style.setProperty("--wb-dock", dock.offsetHeight + "px")).observe(dock);
  document.addEventListener("click", wbClick);
  el.list.addEventListener("scroll", () => {
    if (el.list.scrollTop + el.list.clientHeight + 500 > el.list.scrollHeight) wbAppend();
  }, { passive: true });
  wbDialog().addEventListener("cancel", () => S.wb.epoch++);
  el.folderSelect.addEventListener("change", () => {
    if (el.folderSelect.value.startsWith("wb:")) wbScope(el.folderSelect.value.slice(3));
  });
}

function wbReset(mediaId) {
  const w = S.wb;
  w.epoch++;
  wbDialog().close();
  if (mediaId !== ALL) w.scope = "all";
  w.tab = w.sort = "";
  w.filters = [];
  w.limit = WB_LIMIT;
  w.now = Date.now();
  $("wbQuery").value = "";
  S.focused = "";
  S.query = el.searchInput.value = "";
  el.list.scrollTop = 0;
}

function wbScope(scope) {
  if (!Object.hasOwn(WB_SCOPES, scope)) return;
  S.wb.scope = scope;
  if (S.mediaId !== ALL) return openFolder(ALL);
  wbReset(ALL);
  S.selected.clear();
  pickState("all");
  pickState("tagrow");
  render();
}

function workbenchPeers(it) {
  const w = S.wb;
  if (!w) return [];
  if (w.index !== S.items) {
    w.similar = wbSimilar(S.items);
    w.index = S.items;
  }
  return (w.similar.get(it.bvid) || []).map(m => S.itemMap.get(m.b)).filter(x => x && !isUnfaved(x));
}

function wbIn(it, scope) {
  if (isUnfaved(it)) return false;
  switch (scope) {
    case "inbox": return !isKept(it) && !it.invalid && !it.hidden;
    case "saved": return isKept(it);
    case "later": return S.wb.later.has(it.bvid);
    case "similar": return workbenchPeers(it).length > 0;
    case "old": return !it.invalid && !it.hidden && wbAging(it, S.wb.now);
    case "unseen": return wbTime(it, []) > 0 && S.wb.now / 1000 - wbTime(it, []) >= 180 * 86400 && wbProgress(it) === "partial";
    case "dup": return isDup(it);
    case "invalid": return it.invalid || it.hidden;
    default: return true;
  }
}
const wbProgress = it => wbWatch(seenPercentOf(it), S.seenCfg.threshold);
const wbVerdict = it => isKept(it) ? "none" : verdictOf(it).verdict || "none";

// Apply time restrictions to the folder in scope at that step. Later filters only narrow earlier results.
function wbTime(it, plans = S.wb.filters) {
  if (!it.favTimes) return it.favTime;
  const scope = plans.findLast(p => p.folderId || p.filters.folder);
  if (scope?.folderId) return it.favTimes[scope.folderId];
  const name = scope?.filters.folder?.toLowerCase();
  return Math.max(0, ...it.folders.filter(id => !name || folderName(id).toLowerCase().includes(name))
    .map(id => it.favTimes[id] || 0));
}

function wbAccept(it, filters, plans) {
  const a = S.analyses[it.bvid];
  const timed = it.favTimes && (filters.minDays != null || filters.maxDays != null);
  return wbTest(timed ? { ...it, favTime: wbTime(it, plans) } : it, filters, {
    hasSummary: Boolean(wbSummary(it)),
    noSubtitle: a?.source === "subtitle" ? false : a?.source === "meta" && !a.needLogin && !a.subtitleFailure ? true : undefined,
    saved: isKept(it), duplicate: isDup(it), watch: wbProgress(it), now: S.wb.now,
    folders: () => (it.folders || [S.mediaId]).map(id => folderName(id)),
    tags: () => tagIdsOf(it.bvid).map(id => tagById(id).name), text: () => searchText(it)
  });
}

function wbMatches(it) {
  const w = S.wb;
  return S.mediaId === REMOVED || (wbIn(it, w.scope) && (!w.tab || wbVerdict(it) === w.tab) &&
    w.filters.every((plan,i) => (!plan.ids || plan.ids.has(it.bvid)) &&
      (!plan.upperMid || String(it.upperMid) === plan.upperMid) &&
      (!plan.folderId || it.folders?.some(id => String(id) === plan.folderId)) &&
      (!plan.tagName || tagIdsOf(it.bvid).some(id => tagById(id).name === plan.tagName)) &&
      wbAccept(it, plan.filters, it.favTimes ? w.filters.slice(0,i+1) : w.filters)));
}

function wbSorted(items, sort, plans = S.wb.filters) {
  const byDate = sort === "new" || sort === "old";
  return items.sort(UI.byValue(it => (byDate ? wbTime(it, plans) : it.duration) || null, ["new", "long"].includes(sort) ? "desc" : "asc"));
}

function wbHits(ctx, plan) {
  const plans = [...S.wb.filters, plan];
  const hits = ctx.list.filter(it => wbAccept(it, plan.filters, plans));
  if (plan.sort) wbSorted(hits, plan.sort, plans);
  return hits;
}

function wbSidebar() {
  const w = S.wb;
  w.later = new Set(S.basket.map(x => x.bvid));
  const rows = Object.entries(WB_SCOPES).map(([scope, label]) => {
    const n = S.mediaId === ALL ? S.items.filter(it => wbIn(it, scope)).length : null;
    const on = S.mediaId === ALL && scope === w.scope;
    return (scope === "similar" ? '<div class="side-head">整理建议</div>' : "") +
      UI.sideItem({ attrs: `data-wb="scope" data-scope="${scope}" title="${WB_HINTS[scope] || label}"`, on, label, count: n });
  });
  if (S.removedCount || S.mediaId === REMOVED) rows.push(UI.sideItem({ attrs: `data-folder="${REMOVED}"`, on: S.mediaId === REMOVED, label: REMOVED_NAME, count: S.removedCount }));
  el.folderList.innerHTML = '<div class="side-head">工作区</div>' + rows.join("") + '<div class="side-head">收藏夹</div>' +
    S.folders.map(f => UI.sideItem({ attrs: `data-folder="${esc(f.id)}" title="${esc(f.title)}"`, on: String(f.id) === S.mediaId, label: f.title, count: f.count, pre: folderThumb(f.id, f.cover) })).join("");
  if (!el.folderSelect.querySelector('[value="wb:inbox"]')) {
    for (const [key, label] of Object.entries(WB_SCOPES).reverse()) el.folderSelect.prepend(new Option(label, "wb:" + key));
  }
  if (S.mediaId === ALL) el.folderSelect.value = "wb:" + w.scope;
}

function wbTabs() {
  const w = S.wb;
  const label = S.mediaId === ALL ? WB_SCOPES[w.scope] : folderName(S.mediaId);
  const counts = { keep: 0, unsure: 0, drop: 0, none: 0 };
  const tab = w.tab;
  w.tab = "";
  let total = 0;
  try {
    for (const it of S.items) if (inTab(it, S.tab) && passFilter(it)) {
      total++;
      counts[wbVerdict(it)]++;
    }
  } finally { w.tab = tab; }
  const missing = new Set();
  if (S.mediaId === ALL && S.loadAll) {
    for (const list of Object.values(S.loadAll.lists)) {
      for (const id of list.ids || []) if (id && !S.itemMap.has(id)) missing.add(id);
    }
  }
  const hint = [WB_HINTS[w.scope], missing.size && `另有 ${missing.size} 条收藏只有 ID，未计入视频数`, S.syncError].filter(Boolean).join(" · ");
  el.folderHead.innerHTML = `<h1 class="folder-title">${UI.titleHtml(label, (tab ? counts[tab] : total).toLocaleString("en-US"))}</h1>`;
  el.folderHead.querySelector("h1").title = hint || label;
  UI.setSearchScope(el.searchInput, label, tab ? WB_VERDICTS[tab] : "全部");
  const tabs = ["saved", "invalid"].includes(w.scope) ? {} : { "": "全部", ...WB_VERDICTS };
  el.tabs.innerHTML = Object.entries(tabs).map(([key, name]) =>
    `<button type="button" role="tab" data-wb="tab" data-value="${key}" aria-selected="${key === tab}">${name} <span class="count">${(key ? counts[key] : total).toLocaleString("en-US")}</span></button>`).join("");
  el.classFilter.innerHTML = "";
  $("wbFilter").textContent = w.filters.length ? `筛选 · ${w.filters.length}` : "筛选";
  el.tagFilter.innerHTML = w.filters.map((plan,i) => wbButton("discard", plan.reason + " ×", `data-index="${i}"`)).join("") || esc(hint || "");
  renderTagButtons();
  renderSort();
}

function wbSelection(list) {
  const visible = new Set(list.map(it => it.bvid));
  for (const id of S.selected) if (!visible.has(id)) S.selected.delete(id);
}

function wbToolbar(list) {
  const left = S.mediaId === REMOVED;
  const picked = selectedIn(list);
  const controls = el.listHeader.querySelector(".step-actions");
  $("wbCommand").hidden = left || picked.length > 0 || !list.length;
  if (!left) {
    const help = S.loadAll?.error ? loadAllLine() : "";
    const canRun = picked.length || list.length;
    controls.innerHTML = UI.selectAllBox('data-head="select-all"', list.length, picked.length, MdgErrors.TEXT.noVideosListed) + help;
    const extra = wbButton("organize", picked.length ? "AI 分析" : "整理选项", canRun ? "" : UI.reasonAttrs("没有可分析的视频"));
    const actions = el.favSel.querySelector(".sel-actions");
    if (actions) {
      const kept = picked.every(isKept);
      if (kept) actions.querySelector('[data-head="batch-keep"]')?.replaceWith(wbAction("unkeep", "移回待分拣"));
      const end = actions.querySelector(".danger");
      const added = picked.every(it => S.wb.later.has(it.bvid));
      const basket = wbAction("basket", added ? "移出待播" : "加入待播");
      actions.insertBefore(basket, end);
      basket.insertAdjacentHTML("afterend", extra);
    } else controls.insertAdjacentHTML("beforeend", extra);
  }
}
function wbAction(act, label) {
  const b = document.createElement("button");
  b.type = "button";
  b.dataset.wb = act;
  b.textContent = label;
  return b;
}

function wbRows(list) {
  S.wb.limit = Math.max(S.wb.limit, list.findIndex(it => it.bvid === S.focused) + 1);
  return list.slice(0, S.wb.limit);
}
const wbMore = n => wbButton("more", `继续加载（剩余 ${n} 个）`);
function wbAppend() {
  const more = el.list.querySelector('[data-wb="more"]');
  if (!more) return false;
  const items = visibleItems();
  const start = S.wb.limit;
  S.wb.limit += WB_LIMIT;
  more.outerHTML = items.slice(start, S.wb.limit).map(it => cardHtml(it, true, "")).join("") +
    (items.length > S.wb.limit ? wbMore(items.length - S.wb.limit) : "");
  return true;
}

function unkeepOne(bvid) {
  const item = S.itemMap.get(bvid);
  if (item) wbUnkeep([item]);
}
function wbUnkeep(items) {
  if (!items.length || items.some(it => !isKept(it) || waitingWhy(it.bvid))) return;
  const before = Object.fromEntries(items.map(it => [it.bvid, S.kept[it.bvid]]));
  patchKept(Object.fromEntries(items.map(it => [it.bvid, null])));
  pushUndo(pageStep("keepMany", items.length, "keep", async () => {
    await patchKept(Object.fromEntries(Object.entries(before).filter(([id]) => !S.decisions[id])));
    return "已撤销：恢复保留";
  }));
  toast(`已移回待分拣 ${items.length} 个${UNDO}`);
  render();
}

function wbBasket(items) {
  if (!items.length) return;
  const add = items.filter(it => !S.wb.later.has(it.bvid));
  if (!add.length) {
    const ids = new Set(items.map(it => it.bvid));
    removeBasketItems(S.basket.flatMap((x,i) => ids.has(x.bvid) ? [i] : []));
  } else {
    const rows = add.map(({ bvid, title, cover, upper, duration }) => ({ bvid, title, cover, upper, duration }));
    editBasket(list => {
      const ids = new Set(list.map(x => x.bvid));
      return list.concat(rows.filter(x => !ids.has(x.bvid)));
    });
    render();
  }
}

function wbShow(title, body) {
  const d = wbDialog();
  d.innerHTML = `<header><h2 id="wbHeading">${esc(title)}</h2>${wbButton("close","关闭","class=quiet")}</header>` + body;
  if (!d.open) d.showModal();
}
function wbClose() {
  S.wb.epoch++;
  wbDialog().close();
}
function wbRefresh() {
  S.wb.limit = WB_LIMIT;
  S.selected.clear();
  S.focused = "";
  el.list.scrollTop = 0;
  render();
}
function wbApply(plan) {
  S.wb.filters.push(plan);
  $("wbQuery").value = "";
  if (plan.sort) S.wb.sort = plan.sort;
  wbClose();
  wbRefresh();
}

function wbFilters() {
  const choice = (key, name, values) => `<label>${name}<select name="${key}"><option value="">不限</option>${values.map(([k,v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("")}</select></label>`;
  const fields = [
    choice("minDays", "收藏时间", [30,180,365].map(n => [n,`收藏满 ${n} 天`])),
    choice("duration", "时长", [["short","不足 15 分钟"],["long","至少 15 分钟"]]),
    choice("watch", "观看记录", [["partial","未看完"],["done","看完了"]]),
    choice("hasSummary", "内容摘要", [["yes","已有摘要"],["no","没有摘要"]]),
    choice("noSubtitle", "字幕记录", [["no","有字幕"],["yes","无字幕"]]),
    choice("upperMid", "UP 主", [...new Map(visibleItems().filter(it => it.upperMid && it.upper).map(it => [String(it.upperMid),it.upper])).entries()].sort((a,b) => a[1].localeCompare(b[1], "zh"))),
    choice("tagName", "标签", tagChips().map(t => [t.name,t.name])),
    S.mediaId === ALL ? choice("folderId", "收藏夹", S.folders.map(f => [f.id,f.title])) : ""
  ];
  wbShow("在当前结果中筛选", `<form>${fields.join("")}<p>观看进度和字幕只按已知记录筛选。</p><footer>${wbButton("reset","清除筛选")}<button type="submit" class="primary">应用筛选</button></footer></form>`);
  wbDialog().querySelector("form").onsubmit = e => {
    e.preventDefault();
    const form = e.currentTarget;
    const { folderId, tagName, upperMid, ...filters } = Object.fromEntries([...new FormData(form)].filter(([,v]) => v));
    for (const key of ["hasSummary", "noSubtitle"]) if (filters[key]) filters[key] = filters[key] === "yes";
    if (filters.minDays) filters.minDays = Number(filters.minDays);
    if (filters.duration) {
      if (filters.duration === "short") filters.maxSeconds = 899;
      else filters.minSeconds = 900;
      delete filters.duration;
    }
    const reason = [...form.querySelectorAll("select")].filter(s => s.value).map(s => s.selectedOptions[0].textContent).join(" · ");
    if (reason) wbApply({ filters, reason, folderId, tagName, upperMid });
    else wbClose();
  };
}

function wbBatches(list) {
  const valid = list.filter(it => !it.invalid && !it.hidden && !isUnfaved(it));
  const fresh = valid.filter(it => stageOf(it) === "none" && (S.selected.size || !isKept(it)));
  const redo = valid.filter(it => stageOf(it) === "coarse");
  return {
    fresh: fresh.slice(0, coarseBatchSize()),
    redo: redo.slice(0, coarseBatchSize()),
    detail: valid.filter(it => stageOf(it) !== "fine").slice(0, fineBatchSize()),
    again: valid.filter(it => stageOf(it) === "fine").slice(0, fineBatchSize())
  };
}
const wbScopeItems = () => S.selected.size ? selectedIn(visibleItems()) : visibleItems();
const WB_TASKS = {
  value: ["判断价值", "根据内容的实用性、信息密度和可复用性判断是否值得保留，指出证据不足之处。"],
  overlap: ["比较内容", "按主题比较重合点和各自独有的内容，指出可以互相替代的视频和依据。"],
  age: ["检查时效", "从发布日期、版本和内容判断哪些信息可能过时，区分长期有效的原理和需要核实的细节。"]
};

function wbCalls(items, titles) {
  if (!titles) return items.length;
  const counts = new Map();
  for (const it of items) {
    const id = homeOf(it);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts.values()].reduce((n, size) => n + Math.ceil(size / TITLES_PER_REQUEST), 0);
}

function wbSummary(it) {
  const a = S.analyses[it.bvid];
  return a?.status === "done" && (a.oneLiner || a.points?.length) ? a : null;
}

function wbOrganize(instruction = "") {
  const ctx = S.wb.organize = wbContext();
  const { list, selected } = ctx;
  const n = list.length;
  const groups = ctx.groups = wbBatches(list);
  const labels = { fresh: "生成初步建议", redo: "重新生成初步建议", detail: "生成内容摘要", again: "重新分析内容" };
  const actions = Object.entries(groups).filter(([key,items]) => items.length && (selected || key === "fresh")).map(([key,items]) => {
    const calls = wbCalls(items, key === "fresh" || key === "redo");
    return wbButton("run", labels[key] + " · " + items.length + " 个，预计 " + calls + " 次", `data-job="${key}"${UI.reasonAttrs(aiBusyReason())}`);
  });
  const canJudge = selected && n > 0 && n <= 10 && list.every(it => !it.invalid && !it.hidden);
  const cached = canJudge && list.filter(it => wbSummary(it)).length;
  const presets = canJudge ? Object.entries(WB_TASKS).filter(([k]) => k !== "overlap" || n > 1)
    .map(([key,[label]]) => wbButton("task", label, `data-task="${key}"`)).join("") : "";
  S.wb.intent = null;
  wbShow(selected ? `分析选中的 ${n} 个视频` : `整理当前 ${n.toLocaleString("en-US")} 个视频`, `
    ${canJudge ? `<div class="wb-commands">${presets}${n === 2 ? wbButton("pair", "并排查看") : ""}</div>` : ""}
    <textarea id="wbInstruction" aria-label="整理要求" rows="2" maxlength="2000" placeholder="${canJudge ? "输入判断标准，或选择一项分析任务" : "例如，收藏超过 180 天，时长不足 15 分钟，短的在前"}">${esc(instruction)}</textarea>
    <div class="wb-commands">
      ${canJudge ? wbButton("compare", "按要求评估 · 1 次 AI", "class=primary") : ""}
      ${wbButton("plan", "预览筛选", canJudge ? "" : "class=primary")}
    </div>
    ${canJudge ? `<p>复用 ${cached} 份摘要，缺少摘要时使用简介。评估会发送所选视频的标题、UP 主、时长、发布日期和以上资料。结果仅在此处显示，不联网核实。</p>`
      : selected ? "<p>按要求评估一次可选 1 至 10 个有效视频。</p>" : ""}
    <p>优先在本地筛选。需要 AI 时，确认后只发送整理要求。</p>
    <div id="wbResult" role="status"></div>
    <details><summary>批量分析与设置</summary>
      <div class="wb-commands">${actions.join("")}</div>
      <p>初步建议使用标题和简介等资料。生成摘要会读取字幕等内容并保存判断。调用次数按本批估算，不含重试。</p>
      <div class="wb-commands">${wbButton("criteria","判断标准")}${wbButton("tags",MdgErrors.LABEL.aiTag)}</div>
    </details>`);
  const prompt = $("wbInstruction");
  prompt.oninput = () => {
    S.wb.epoch++;
    S.wb.intent = null;
    $("wbResult").textContent = "";
    if (!selected) $("wbQuery").value = prompt.value;
  };
  prompt.focus();
}

function wbContext() {
  const selected = Boolean(S.selected.size);
  const list = wbScopeItems();
  return { selected, list, view: S.view.current, mode: S.wb.scope, tab: S.wb.tab };
}
function wbCurrent(ctx) {
  if (!ctx.view.alive || followMode() || ctx.mode !== S.wb.scope || ctx.tab !== S.wb.tab || ctx.selected !== Boolean(S.selected.size)) return false;
  const rows = wbScopeItems();
  return rows.length === ctx.list.length && rows.every((it,i) => it === ctx.list[i]);
}
function wbDescribe({ filters, sort }) {
  const labels = { titleTerms:"标题含任一词", hasSummary:"已有摘要", noSubtitle:"无字幕", terms:"任一关键词", exclude:"全文排除", excludeTitle:"标题排除", up:"UP 主", folder:"收藏夹", tag:"标签", watch:"观看记录", markedKeep:MdgErrors.LABEL.kept, multiFolder:"重复收藏", invalid:MdgErrors.LABEL.invalid, minDays:"最少收藏天数", maxDays:"最多收藏天数", minSeconds:"最短秒数", maxSeconds:"最长秒数" };
  const values = { none:"未看", partial:"未看完", done:"看完", true:"是", false:"否" };
  const out = Object.entries(filters).map(([k,v]) => labels[k] + " " + (Array.isArray(v) ? v.join("、") : (Object.hasOwn(values,v) ? values[v] : v)));
  if (sort) out.push({ new:"最近收藏优先", old:"最早收藏优先", short:"时长从短到长", long:"时长从长到短" }[sort]);
  return out.join(" · ");
}
async function wbRequest(compare, allowAI = false) {
  const box = $("wbResult"), prompt = $("wbInstruction");
  const ctx = S.wb.organize;
  if (!wbCurrent(ctx)) return void (box.textContent = "视频范围已变化，请重新打开整理面板");
  const input = prompt.value;
  const instruction = input.trim() || (compare ? "比较用途和差异，指出判断依据与信息缺口" : "");
  if (!instruction) return void (box.textContent = "请先写下整理要求");
  if (compare && (!ctx.selected || !ctx.list.length || ctx.list.length > 10)) return;
  const w = S.wb;
  if (w.pending?.input === input && w.pending.compare === compare && w.pending.epoch === w.epoch) return;
  const epoch = ++w.epoch;
  w.intent = null;
  const local = !compare && wbLocalPlan(instruction);
  if (!compare && !local && !allowAI) {
    box.innerHTML = `<p>本地无法完整识别这条要求。可以修改条件，或只把这句话发给 AI。</p>${wbButton("translate","让 AI 解析 · 1 次")}`;
    return;
  }
  let r;
  if (local) r = { ok: true, data: local };
  else {
    box.textContent = "正在等待模型回复…";
    const { aiProviderId, thinking } = aiReq(S.mediaId);
    const msg = { type: compare ? "triage-compare" : "triage-plan", instruction, aiProviderId, thinking };
    if (compare) msg.items = ctx.list.map(({bvid,title,upper,duration,pubdate,intro}) => {
      const cached = wbSummary({ bvid });
      return { bvid,title,upper,duration,pubdate, ...(cached ? { oneLiner:cached.oneLiner, points:cached.points } : { intro }) };
    });
    w.pending = { input, compare, epoch };
    try { r = await send(msg); }
    finally { if (w.pending?.epoch === epoch) w.pending = null; }
  }
  if (w.epoch !== epoch || !box.isConnected || !wbDialog().open) return;
  if (prompt.value !== input) return void (box.textContent = "整理要求已变化，请重新预览");
  if (!wbCurrent(ctx)) return void (box.textContent = "视频范围已变化，请重新预览");
  if (!r.ok) return void (box.textContent = MdgErrors.text(r));
  if (compare) {
    box.innerHTML = `<p>${esc(r.data.summary)}</p>` + r.data.items.map(row =>
      `<p><b>${esc(S.itemMap.get(row.bvid).title)}</b><br>${esc(WB_VERDICTS[row.verdict])} · ${esc(row.reason)}</p>`).join("");
    return;
  }
  if (r.data.filters.multiFolder != null && S.mediaId !== ALL) {
    box.textContent = "单个收藏夹没有跨夹记录，请在「全部视频」里筛选重复收藏";
    return;
  }
  const plan = { ...r.data, reason: (ctx.selected ? `选中 ${ctx.list.length} 个 · ` : "") + wbDescribe(r.data) };
  if (ctx.selected) plan.ids = new Set(ctx.list.map(it => it.bvid));
  const hits = wbHits(ctx, plan);
  w.intent = { plan, ctx, hits, input };
  box.innerHTML = `<p>${local ? "本地筛选 · 未调用 AI" : esc(r.data.reason)}</p><p>${esc(plan.reason)}</p><strong>匹配 ${hits.length} 个视频</strong>
    <ol>${hits.slice(0,4).map(it => `<li>${esc(it.title)}</li>`).join("")}</ol>` + (hits.length ? wbButton("apply","查看匹配结果") : "请调整条件后重试");
}

function wbClick(e) {
  const b = e.target.closest("[data-wb]");
  if (!b || b.disabled || followMode()) return;
  const w = S.wb, a = b.dataset.wb;
  if (a === "scope") return wbScope(b.dataset.scope);
  if (a === "tab") { w.tab = b.dataset.value; return wbRefresh(); }
  if (a === "filters") return wbFilters();
  if (a === "more") return wbAppend();
  if (a === "close") return wbClose();
  if (a === "discard" || a === "reset") {
    if (a === "discard") w.filters.splice(Number(b.dataset.index), 1);
    else w.filters = [];
    w.sort = w.filters.findLast(f => f.sort)?.sort || "";
    wbClose();
    return wbRefresh();
  }
  if (a === "basket") return wbBasket(selectedIn(visibleItems()));
  if (a === "unkeep") return wbUnkeep(selectedIn(visibleItems()));
  if (a === "organize") return wbOrganize(S.selected.size ? "" : $("wbQuery").value);
  if (a === "task") {
    const input = $("wbInstruction");
    input.value = WB_TASKS[b.dataset.task][1];
    input.oninput();
    return input.focus();
  }
  if (a === "translate") return wbRequest(false, true);
  if (a === "plan" || a === "compare") return wbRequest(a === "compare");
  if (a === "apply") {
    const p = w.intent;
    if (!p || !wbCurrent(p.ctx)) return wbClose();
    if (p.input !== $("wbInstruction").value) return void ($("wbResult").textContent = "整理要求已变化，请重新预览");
    const hits = wbHits(p.ctx, p.plan);
    if (hits.length !== p.hits.length || hits.some((it,i) => it !== p.hits[i])) return void ($("wbResult").textContent = "筛选结果已变化，请重新预览");
    return wbApply(p.plan);
  }
  wbClose();
  if (a === "criteria") return openCriteria();
  if (a === "tags") return openAi();
  if (a === "pair") return wbCurrent(w.organize) ? openComparison(w.organize.list) : toast("视频范围已变化，请重新选择", true);
  if (a === "run" && !aiBusyReason()) {
    const ctx = w.organize;
    if (!wbCurrent(ctx)) return toast("视频范围已变化，请重新选择", true);
    const job = b.dataset.job;
    const items = ctx.groups[job];
    if (!items?.length || (job !== "fresh" && !ctx.selected)) return;
    const titles = job === "fresh" || job === "redo";
    startJudging(b.textContent, titles ? "初步判断" : "分析内容", items, () => {
      const batch = wbBatches(ctx.list)[job];
      if (!wbCurrent(ctx) || aiBusyReason() || batch.length !== items.length || batch.some((it,i) => it !== items[i])) return toast("视频范围已变化，请重新选择", true);
      if (titles) runStage1(items, job === "redo");
      else startGroup(items.map(it => it.bvid), true, "分析内容");
    });
  }
}
