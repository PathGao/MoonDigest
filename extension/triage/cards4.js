"use strict";

const cardIcons = {
  note: "M4 20l5-1L21 7l-4-4L5 15ZM14 6l4 4",
  basket: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  ask: "M11 3Q10 11 3 12Q10 13 11 21Q12 13 19 12Q12 11 11 3ZM19 2v6M16 5h6",
  points: "M6 9l6 6 6-6",
  compare: "M3 5h8v14H3zM14 5h7v14h-7z",
  keep: "M4 12l5 5L20 6",
  unkeep: "M3 10l6-6M3 10l6 6M3 10h12q6 0 6 9"
};
const cardIcon = (name) => `<svg aria-hidden="true" class="card-icon" viewBox="0 0 24 24"><path d="${cardIcons[name]}"/></svg>`;

const expandedVideos = new Set();
const pointsLabel = (open) => open ? "收起要点" : "查看要点";
function toggleCardPoints(bvid) {
  const card = el.list.querySelector(`.video-row[data-bvid="${CSS.escape(bvid)}"]`);
  const button = card?.querySelector('[data-act="points"]');
  if (!button) return;
  if (!expandedVideos.delete(bvid)) expandedVideos.add(bvid);
  const open = expandedVideos.has(bvid);
  button.setAttribute("aria-expanded", String(open));
  button.querySelector("span").textContent = pointsLabel(open);
  card.querySelector(".points").hidden = !open;
}

const cardPoints = (points, open) =>
  `<ol class="points"${open ? "" : " hidden"}>${points.map((p) => `<li>${esc(p)}</li>`).join("")}</ol>`;
const cardSummary = (it) => {
  const a = S.analyses[it.bvid];
  return a?.status === "done" ? a : null;
};
function cardDecision(it, v, waiting) {
  const kept = isKept(it);
  const act = kept ? "unkeep" : "keep";
  const cls = kept ? "kept" : v.verdict === "keep" ? "suggested" : "";
  return `<button type="button" class="${cls}" data-act="${act}"${UI.reasonAttrs(waiting, kept ? "移除本地保留标记" : KEEP_TIP)}>${cardIcon(act)}${kept ? "移回待分拣" : "保留"}</button>`;
}

function card4Html(it, { cls, v, mark, chips, noteHtml, failed, waiting, inBasket }) {
  const b = it.bvid;
  const a = cardSummary(it);
  const open = expandedVideos.has(b);
  const unavailable = it.invalid || it.hidden;
  const intro = !a?.oneLiner && !unavailable && it.intro?.trim();
  const description = intro && intro !== "-" && intro.replace(/。$/, "") !== it.title ? intro : "";
  const points = a?.points?.length;
  const favTime = it.favTimes ? wbTime(it) : it.favTime;
  const related = !unavailable && workbenchPeers(it).length;
  const meta = [
    esc(it.upper), favTime && `${UI.agoHtml(favTime)}${S.mediaId === TOVIEW ? "加入" : "收藏"}`,
    it.pubdate && `${UI.agoHtml(it.pubdate)}发布`, Number.isFinite(it.play) && esc(`▶ ${fmtCount(it.play)}`),
    a && basisText(a), esc(seenText(it)), it.folders?.length && esc(folderNames(it)), esc(zoneOf(it))
  ].filter(Boolean);
  let advice = "";
  if (S.analyzing.has(b)) advice = verdictBadge(b, v);
  else if (unavailable) advice = `<span class="drop">${KIND_NAME.invalid}</span>`;
  else if (isKept(it)) advice = `<span class="keep">${ACTION_LABEL.keep}</span>`;
  else advice = `<span class="${v.verdict}">${WB_VERDICTS[v.verdict]}${v.low ? " · 低置信" : ""}</span>${v.reason ? `<span class="reason">${esc(v.reason)}</span>` : ""}`;
  const tools = (act, title, label, on = false) =>
    `<button type="button" class="quiet${on ? " on" : ""}" data-act="${act}" title="${title}" aria-label="${title}">${cardIcon(act)}${label}</button>`;
  return `<article class="${cls.join(" ")} video-row" data-bvid="${esc(b)}" aria-label="${esc(it.title)}">
    <div>
      ${coverHtml(it)}
      <div class="chips">${chips}<button type="button" class="quiet" data-act="tag" aria-label="打标签 (T)">+ 标签</button></div>
    </div>
    <div class="card-body">
      <div class="title-row">${mark ? `<span class="batch-tag">${esc(mark)}</span>` : ""}<a class="title" href="${esc(videoUrl(b))}" data-act="open" aria-label="打开视频 ${esc(it.title)}">${esc(it.title)}</a></div>
      <div class="meta">${meta.join(" · ")}</div>
      ${a?.oneLiner ? `<p class="oneliner">${esc(a.oneLiner)}</p>` : ""}
      ${description ? `<p class="oneliner video-intro">简介 · ${esc(description)}</p>` : ""}
      <div class="verdict-row">${noSubBadge(it)}${advice}${failed}</div>
      ${noteHtml}
      ${points || related ? `<div class="card-links">
        ${points ? `<button type="button" class="quiet" data-act="points" aria-expanded="${open}">${cardIcon("points")}<span>${pointsLabel(open)}</span></button>` : ""}
        ${related ? `<button type="button" class="link" data-act="compare">${cardIcon("compare")}对比相似视频</button>` : ""}
      </div>` : ""}
      ${points ? cardPoints(a.points, open) : ""}
    </div>
    <div class="card-choices">
      ${unavailable ? "" : cardDecision(it, v, waiting)}
      ${waiting ? `<button type="button" aria-busy="true" disabled>${esc(waiting)}</button>` : '<button type="button" data-act="unfav" aria-label="取消收藏 (D)">取消收藏</button>'}
      <div class="card-tools">
        ${tools("note", "编辑备注", "备注", Boolean(noteHtml))}
        ${unavailable && !inBasket ? "" : tools("basket", inBasket ? "移出待播 (E)" : "加入待播 (E)", inBasket ? "已加入" : "待播", inBasket)}
        ${unavailable ? "" : tools("ask", "问 AI (Q)", "问 AI")}
      </div>
    </div>
  </article>`;
}

function openComparison(items) {
  const videos = [...new Set(items.map((it) => it.bvid))].map((b) => S.itemMap.get(b)).filter((it) => it && !isUnfaved(it) && !it.invalid && !it.hidden);
  if (videos.length < 2) return toast("至少需要两个可对比的视频", true);
  const dlg = document.createElement("dialog");
  dlg.className = "video-compare";
  dlg.setAttribute("aria-label", "对比收藏的内容");
  dlg.innerHTML = `<form method="dialog"><h2>对比收藏的内容</h2><button autofocus>关闭</button></form>
    <div class="compare-grid">${videos.map((it) => {
      const a = cardSummary(it);
      return `<section data-bvid="${esc(it.bvid)}">
        ${coverHtml(it)}
        <h3>${esc(it.title)}${isKept(it) ? `<span class="badge keep">${ACTION_LABEL.keep}</span>` : ""}</h3>
        <div class="meta">${esc(it.upper)}</div>
        <p>${esc(a?.oneLiner || it.intro || "暂无摘要")}</p>
        ${cardPoints(a?.points || [], true)}
        ${cardDecision(it, verdictOf(it), waitingWhy(it.bvid))}
      </section>`;
    }).join("")}</div>`;
  const folder = S.mediaId;
  dlg.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    const link = e.target.closest("a");
    if (!act && !(link && plainClick(e))) return;
    e.preventDefault();
    const id = e.target.closest("section").dataset.bvid;
    const it = S.itemMap.get(id);
    dlg.close();
    if (S.mediaId !== folder || !it || it.invalid || it.hidden || isUnfaved(it)) return toast("视频已不在当前列表", true);
    if (act && (isKept(it) !== (act === "unkeep") || waitingWhy(id))) return toast("视频状态已变化，请重新对比", true);
    cardAction(act || "open", id);
  });
  dlg.addEventListener("close", () => dlg.remove(), { once: true });
  document.body.append(dlg);
  dlg.showModal();
}
