const SELECTED_PROVIDER_KEY = MdgLimits.KEYS.aiSelectedProvider;
// Before the first read: 3.5 and older kept it under the old key prefix. Either page may open first after the update.
try {
  MdgLimits.migrateRenamedLocalStorage(localStorage);
} catch {}
const CONVERSATIONS_STORAGE_KEY = MdgLimits.KEYS.aiConversations;
const { escapeHtml } = MdgErrors;
const setDisabledReason = MdgErrors.setReason;
const {
  stripThinkBlocks,
  normalizeMarkdownForSectionPaste,
  renderMarkdown,
  TIMESTAMP_PATTERN,
  buildConversationTurns
} = MdgNote;
const PLAYER_AI_QUICK_ACTION_STORAGE_KEY = MdgLimits.KEYS.playerAiQuickAction;
// Marks a control that starts an AI request (tokens.css draws it in the text color).
const AI_SPARK = '<span class="ai-spark" aria-hidden="true"></span>';
const ASK_PLACEHOLDER = "回车发送，Shift+回车换行";
const EMPTY_INTRO = "AI 会读这期视频的字幕和评论，回答你的问题。";
const PAGE_INTRO = "AI 会读这篇网页的正文，回答你的问题。";
const STREAM_SLOW_NOTICE_MS = 15000;
const PREVIOUS_VIDEO_CONVERSATION_KEY = "mdg_sp_previous_video_conversation";
const FOLLOWED_LIVE_VIDEO = "followed";
const QUICK_ACTION_MAX_AGE_MS = 15000;
// How long a notice stays: a short confirmation, a failure, a result worth reading.
const NOTICE_SHORT_MS = 2200;
const NOTICE_MS = 3000;
const NOTICE_LONG_MS = 4000;
// A history conversation whose B站 video was deleted or hidden: no retry brings it back, so it is only read.
const VIDEO_GONE = "视频已失效，这段对话只能查看，不能继续提问。";
const TRASH_ICON = '<svg viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>';

const els = {
  contextChip: document.getElementById("spContextChip"),
  contextTitle: document.querySelector("#spContextChip .sp-context-title"),
  contextMeta: document.querySelector("#spContextChip .sp-context-meta"),
  previousVideoBar: document.getElementById("spPreviousVideo"),
  modelSelect: document.getElementById("spModelSelect"),
  subtitleRow: document.getElementById("spSubtitleRow"),
  subtitleSelect: document.getElementById("spSubtitleSelect"),
  refreshBtn: document.getElementById("spRefreshBtn"),
  settingsBtn: document.getElementById("spSettingsBtn"),
  newChatBtn: document.getElementById("spNewChatBtn"),
  presetBtn: document.getElementById("spPresetBtn"),
  historyBtn: document.getElementById("spHistoryBtn"),
  saveConversationBtn: document.getElementById("spSaveConversationBtn"),
  syncStatus: document.getElementById("spSyncStatus"),
  copyConversationBtn: document.getElementById("spCopyConversationBtn"),
  downloadConversationBtn: document.getElementById("spDownloadConversationBtn"),
  presetPopover: document.getElementById("spPresetPopover"),
  presetList: document.getElementById("spPresetList"),
  presetCount: document.getElementById("spPresetCount"),
  presetInput: document.getElementById("spPresetInput"),
  presetAddBtn: document.getElementById("spPresetAddBtn"),
  followups: document.getElementById("spFollowups"),
  historyPopover: document.getElementById("spHistoryPopover"),
  exportBtn: document.getElementById("spExportBtn"),
  exportPopover: document.getElementById("spExportPopover"),
  historyList: document.getElementById("spHistoryList"),
  messages: document.getElementById("spMessages"),
  selection: document.getElementById("spPageSelection"),
  input: document.getElementById("spInput"),
  sendBtn: document.getElementById("spSendBtn"),
  generating: document.getElementById("spGenerating"),
  note: document.getElementById("spNote"),
  noteToggle: document.getElementById("spNoteToggle"),
  noteText: document.getElementById("spNoteText"),
  noteInput: document.getElementById("spNoteInput"),
};
const NOTES_STORAGE_KEY = MdgLimits.KEYS.triageNotes;

const { buildConversationContextRef, needsConversationPageHydration } = SidepanelState;

// The conversation, its context and the tab's, with every rule about them (sidepanel-state.js). This page does the
// I/O, runs the effects it returns (act) and draws what view() says.
const state = SidepanelState.create();
let providers = [];
// The port of the reply shown and the node it streams into, while state.view().streaming (the phase itself is
// state.view().turn). Replies that left for their saved conversation (detach) wait in detachedStreams by that
// conversation's id until they end.
let activeStream = null;
const detachedStreams = new Map();
let suggestionsNode = null;
// The AI settings as get-settings returns them; MdgSettings.DEFAULTS until then or when it fails.
let aiPrefs = aiPrefsOf(MdgSettings.DEFAULTS);
// The question just sent here, held at the top of the panel while its reply grows below it (the turn anchor of
// assistant-ui's turnAnchor="top"): { run, node, top }, run being its conversation's (state.view().run), top where it was
// last scrolled to. The spacer after the reply makes the room to scroll it up there and shrinks to nothing once the
// reply fills the panel. Nothing follows the reply down; the reader scrolls. Until they do, something growing above it
// (the note card a first save shows) scrolls it back up; top is null once they have.
let turnAnchor = null;
const turnSpacer = document.createElement("div");
let liveContextSyncTimer = 0;
let streamSlowNoticeTimer = 0;
let streamSlowNotice = null;
// A redraw asked for while a reply streams (a detached reply ended into this conversation, another window saved it):
// done when that reply ends, so the answer it brought shows.
let redrawAfterStream = false;
// What was typed in the input for each conversation left, by sidepanel-state.js's draftKey; back in it when it is shown
// again. Kept only while the panel is open.
const drafts = new Map();
// Reading the AI platforms failed: why, said where 没有启用的 AI 平台 would be (it is not that).
let providersError = "";
// A 写入 Obsidian in flight: a second one would open a second overwrite dialog. Its button says so (syncExportButtons).
let obsidianWriting = false;
// get-settings failed: the defaults stand in for the 快捷追问, so changing them would save the defaults over the user's.
let settingsReadFailed = false;
let initCompleted = false;
// What a context load waits for before it places the tab's video (init's reads: the saved conversations it may restore,
// the platforms the empty state depends on). The context itself is asked for meanwhile.
let initReads = null;
// Context loads replace each other (MdgCommon.latest): only the newest writes the context.
const contextLoads = MdgCommon.latest();
let contextLoad = null;
let contextLoadFollow = false;
// The user's latest choice of conversation (新对话, AI 总结 from outside, a history item): one made while an earlier
// one still waits for the tab's context wins, and the earlier one does nothing when its wait ends.
const choices = MdgCommon.latest();
// Platform and settings loads (loadProvidersAndPrefs), declared here because init loads them at once.
const prefLoads = MdgCommon.latest();
let previousVideoExpanded = false;
let previousVideoBarSignature = "";
// The 上一个视频 bar's conversation is only known gone once the saved list is read (init reads both at once).
let savedLoaded = false;

init().catch((err) => {
  console.error(err);
  resetConversationView(`${MdgErrors.TEXT.initFailed}：${escapeHtml(err?.message || err)}`);
});

async function init() {
  bindEvents();
  // The tab's video shows from its URL (its saved conversation, or a placeholder) as soon as these are read; its
  // subtitles and comments, read meanwhile, fill it in.
  initReads = Promise.all([loadProvidersAndPrefs(), loadSavedConversations(), loadPreviousVideoConversationId()]);
  // Replies the background still runs for a panel that closed: known before the first conversation shows, so showing
  // one of theirs attaches to it at once and no question goes without the answer under way.
  const running = chrome.runtime.sendMessage({ type: "ai-replies-running" }).catch(() => null);
  await initReads.catch(() => {});
  const replies = (await running)?.replies;
  if (Array.isArray(replies)) await act({ type: "ORPHANS", replies });
  await loadContextState();
  // A conversation was drawn when it was shown; the empty state shows what the payload brought.
  if (state.view().bound) updateContextChip();
  else renderInitialState();
  initCompleted = true;
  await consumePendingPlayerAiQuickAction();
}

// The box says the language of what is in it, as each message does (MdgCommon.textLang): typed or put there by code.
function setLang(node, text) {
  if (MdgCommon.textLang(text)) node.lang = "en";
  else node.removeAttribute("lang");
}

function setInput(text) {
  els.input.value = text;
  setLang(els.input, text);
}

function bindEvents() {
  els.selection.querySelector("button").addEventListener("click", () => setPageSelection(""));
  window.addEventListener("pagehide", () => watchPage(null));
  els.input.addEventListener("input", () => setLang(els.input, els.input.value));
  els.input.addEventListener("keydown", (e) => {
    if (MdgTyping.composing(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  turnSpacer.className = "sp-turn-spacer";
  turnSpacer.setAttribute("aria-hidden", "true");
  // The reply streaming, its end notes and a resized panel all change the room needed: one sizing per frame.
  let spacerFrame = 0;
  const resizeSpacer = () => {
    spacerFrame ||= window.requestAnimationFrame(() => {
      spacerFrame = 0;
      syncTurnSpacer();
    });
  };
  new ResizeObserver(resizeSpacer).observe(els.messages);
  new MutationObserver(resizeSpacer).observe(els.messages, { childList: true, subtree: true, characterData: true });
  for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) {
    els.messages.addEventListener(type, () => turnAnchor && (turnAnchor.top = null), { passive: true });
  }
  els.settingsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());
  els.contextChip.addEventListener("animationend", () => els.contextChip.classList.remove("is-switched"));
  els.contextChip.addEventListener("click", () => {
    void openCurrentContextUrl();
  });
  els.newChatBtn.addEventListener("click", () => {
    void startNewConversation();
  });
  els.previousVideoBar?.addEventListener("click", handlePreviousVideoBarClick);
  els.subtitleSelect.addEventListener("change", () => void pickSubtitle());
  els.refreshBtn.addEventListener("click", () => void refreshContextManually());
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === "page-selection") {
      if (pageWatch && sender.tab?.id === pageWatch.tabId && sender.frameId === 0 && message.token === pageWatch.token &&
          pageWatch.url === state.view().context?.url && typeof message.text === "string") {
        setPageSelection(message.text.slice(0, 4000));
      }
      return false;
    }
    if (message?.type === "mdg-subtitle-changed") {
      if (subtitleFrom(sender)) void rereadShownContext();
      return false;
    }
    if (message?.type !== "mdg-video-changed") {
      return false;
    }
    void MdgSites.activeTab()
      .then((tab) => {
        if (tab?.id && sender?.tab?.id === tab.id) {
          scheduleLiveContextSync();
        }
      })
      .catch(() => {});
    return false;
  });
  els.noteToggle.addEventListener("click", () => {
    els.noteToggle.hidden = true;
    els.noteInput.hidden = false;
    els.noteInput.focus();
  });
  // Enter or Esc saves and closes, like the triage card; Shift+Enter is a newline. Never mid-IME.
  els.noteInput.addEventListener("keydown", (e) => {
    if (MdgTyping.composing(e) || !(e.key === "Escape" || (e.key === "Enter" && !e.shiftKey))) return;
    e.preventDefault();
    void saveNote();
  });
  els.noteInput.addEventListener("focusout", () => {
    if (!els.noteInput.hidden) void saveNote();
  });
  els.presetBtn.addEventListener("click", togglePresetPopover);
  els.historyBtn.addEventListener("click", toggleHistoryPopover);
  // Focuses an open 摘读记录 tab instead of a second one, as the popup and the settings page do.
  document.querySelector(".sp-history-manage")?.addEventListener("click", async (event) => {
    event.preventDefault();
    const r = await chrome.runtime.sendMessage({ type: "history-open" }).catch(() => null);
    if (!r?.ok) chrome.tabs.create({ url: chrome.runtime.getURL(MdgCommon.PAGES.history) });
  });
  els.exportBtn.addEventListener("click", toggleExportPopover);
  // Each export action closes the menu; the action itself is bound below.
  els.exportPopover.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("button")) hideExportPopover();
  });
  els.saveConversationBtn?.addEventListener("click", () => {
    void saveCurrentConversationToObsidian();
  });
  els.copyConversationBtn?.addEventListener("click", () => {
    void copyCurrentConversationMarkdown();
  });
  els.downloadConversationBtn?.addEventListener("click", () => {
    void downloadCurrentConversation();
  });
  // One button in place: 发送, or 停止 while a reply streams (a click while it stops, or while the question's context
  // loads, is refused by the turn's table).
  els.sendBtn.addEventListener("click", () => {
    if (state.view().turn === "idle") void sendMessage();
    else void act({ type: "STOP" });
  });
  els.presetAddBtn.addEventListener("click", addPresetPrompt);
  els.presetInput.addEventListener("input", syncPresetAdd);
  els.presetInput.addEventListener("keydown", (e) => {
    if (MdgTyping.composing(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      addPresetPrompt();
    }
  });
  els.modelSelect.addEventListener("change", () => {
    syncModelSelectTitle();
    if (els.modelSelect.value) {
      localStorage.setItem(SELECTED_PROVIDER_KEY, els.modelSelect.value);
    }
  });
  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      scheduleLiveContextSync();
    }
  });
  window.addEventListener("focus", () => {
    scheduleLiveContextSync();
  });
  chrome.tabs.onActivated.addListener(() => {
    watchPage(null);
    scheduleLiveContextSync();
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab?.active) {
      return;
    }
    if (pageWatch?.tabId === tabId && (changeInfo.url || changeInfo.status === "loading")) watchPage(null);
    if (!changeInfo.url && changeInfo.status !== "complete") {
      return;
    }
    scheduleLiveContextSync();
  });
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (
      (areaName === "sync" &&
        (changes[MdgLimits.KEYS.aiProviderList] ||
          changes.aiSystemPrompt ||
          changes.playerAiQuickPrompt ||
          changes.aiPresetPrompts ||
          changes.webAiSystemPrompt ||
          changes.webAiSummaryPrompt ||
          changes.webAiPresetPrompts ||
          changes.obsidianEnabled)) ||
      (areaName === "local" && changes[MdgLimits.KEYS.aiApiKeys])
    ) {
      void refreshProvidersAndPrefsAfterExternalChange();
    }
    // The history page deletes conversations too; without this the next save here would bring them back.
    if (areaName === "local" && changes[CONVERSATIONS_STORAGE_KEY]) {
      const change = changes[CONVERSATIONS_STORAGE_KEY];
      void act({ type: "SAVED_CHANGED", list: change.newValue, previous: change.oldValue });
      renderHistoryList();
    }
    if (areaName === "local" && changes[NOTES_STORAGE_KEY] && els.noteInput.hidden) {
      void renderNote();
    }
    if (areaName === "local") followTriageAnalysis(changes);
    if (areaName === "local" && changes[PLAYER_AI_QUICK_ACTION_STORAGE_KEY] && initCompleted) {
      void handlePlayerAiQuickActionRequest(changes[PLAYER_AI_QUICK_ACTION_STORAGE_KEY].newValue);
    }
  });
}

// What the shown conversation is about, in the words 正在加载原…信息 and 读取原…失败 use.
const sourceKind = () => (state.view().nonVideo ? "网页" : "视频");

// A conversation whose last reply still runs where this panel cannot show it (the background before it is attached,
// another window's panel): a second question would go without that answer in its history.
const REPLY_RUNNING = "上一个回答还在生成，结束后才能继续问";

// Why the shown conversation cannot be asked in now: a web page not read, a video that is gone, or its last reply
// still running out of reach.
function readOnlyReason() {
  const { nonVideo, context, replyDetached, failed } = state.view();
  if (replyDetached) return REPLY_RUNNING;
  return nonVideo ? pageReason(context) : MdgSites.isBiliVideoGone(failed?.code) ? VIDEO_GONE : "";
}

// Why a web page cannot be asked about, by background.js readWebPage's pageAccess; "" once its main text is read. A page
// conversation shown without its page in the tab (opened from the list, the tab moved on) has no pageAccess.
function pageReason(context) {
  return MdgErrors.pageText(context) ?? "打开这个网页后才能继续问";
}

// 允许读取网页 (MdgErrors.grantPages, nothing awaited before it). Granted, the page is read at once, and an AI 总结 the
// popup filled meanwhile goes (the autoSend effect); refused, it never goes.
function grantPageAccess() {
  void MdgErrors.grantPages().then((granted) => (granted ? refreshContextManually() : act({ type: "GRANT_DENIED" })));
}

// Why nothing can be asked now, written in the gray input box: no AI platform, the shown conversation read-only, or
// the tab's video not read (the empty state above then has 重试, unless no read helps or there is no tab). Without a
// platform the box says what to do first: the reason itself is in the platform select and in the message.
const ASK_AFTER_RETRY = "视频没读到，点「重试」后才能提问";
const ASK_AFTER_PLATFORM = "先添加 AI 平台才能提问";
const ASK_AFTER_PLATFORM_RETRY = "AI 平台没读到，点「重试」后才能提问";
function askBlockReason() {
  if (!providers.length) return providersError ? ASK_AFTER_PLATFORM_RETRY : ASK_AFTER_PLATFORM;
  const readOnly = readOnlyReason();
  if (readOnly) return readOnly;
  const { context, bound, live } = state.view();
  return !context && !bound && live.error ? (contextRetry() && live.tabUrl ? ASK_AFTER_RETRY : live.error) : "";
}

// What helps without a platform, where 重试 sits: the empty state's 去设置页添加平台 when none is enabled, 重试 when
// the platforms could not be read.
const ADD_PLATFORM = "去设置页添加平台";
function platformRemedy() {
  return providersError
    ? { label: MdgErrors.LABEL.retry, run: () => refreshProvidersAndPrefsAfterExternalChange() }
    : { label: ADD_PLATFORM, run: () => chrome.runtime.openOptionsPage() };
}

let pageWatch = null;
let pageSelection = "";
let watchQueue = Promise.resolve();

function setPageSelection(text) {
  if (text === pageSelection) return;
  pageSelection = text;
  els.selection.hidden = !text;
  els.selection.querySelector("strong").textContent = text.length === 4000 ? "已选中前 4,000 字" : `已选中 ${text.length} 字`;
  els.selection.querySelector("div").textContent = text;
  renderFollowups();
}

// Only the currently watched document may contribute a selection. Serialize injections so a late
// watch from the previous page cannot replace the new listener in the tab's isolated world.
function watchPage(tabId, url) {
  const old = pageWatch;
  if (!chrome.scripting || (!old && !tabId) || (old?.tabId === tabId && old?.url === url)) return;
  const next = tabId ? { tabId, url, token: crypto.randomUUID() } : null;
  pageWatch = next;
  setPageSelection("");
  watchQueue = watchQueue.then(async () => {
    if (old) await chrome.scripting.executeScript({ target: { tabId: old.tabId }, func: MdgPageAnchor.unwatch, args: [old.token] }).catch(() => {});
    if (!next || pageWatch !== next) return;
    const result = await chrome.scripting.executeScript({ target: { tabId }, func: MdgPageAnchor.watch, args: [url, next.token] }).catch(() => null);
    if (pageWatch === next && !result?.[0]?.result) pageWatch = null;
  });
}

async function locatePageText(button, text) {
  const { run, context } = state.view();
  const jump = jumps.next();
  const tab = await MdgSites.activeTab().catch(() => null);
  if (!jump.alive || !run.alive || !button.isConnected) return;
  const url = context?.url;
  const found = tab?.id && url && (await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: MdgPageAnchor.locate, args: [url, text, button.classList.contains("sp-page-chapter")]
  }).catch(() => null))?.[0]?.result;
  if (!jump.alive || !run.alive || !button.isConnected) return;
  for (const other of els.messages.querySelectorAll(".is-located")) other.classList.remove("is-located");
  if (!found) {
    showConversationContextNotice(`无法定位原文：${text}`, NOTICE_LONG_MS);
    return;
  }
  button.classList.add("is-located");
  window.setTimeout(() => {
    if (jump.alive) button.classList.remove("is-located");
  }, 4500);
}

function pageIntro(context) {
  const { partial, sections, sources } = MdgPageReading.plan(context);
  const count = sections.length ? `已读取 ${sections.length} 个章节` : `已读取正文 · ${context.pageMarkdown.length.toLocaleString("en-US")} 字符`;
  const hint = context.pageTruncated ? "只读取了前 20 万字符，总结时将选取部分正文。" : partial ? "正文较长，总结时将选取部分段落。" : "";
  const chapters = sections.slice(0, 60).map(({ title, text }, i) =>
    `<button type="button" class="sp-page-chapter" title="${escapeHtml(text)}"><span>${i + 1}</span>${escapeHtml(title)}</button>`);
  const more = chapters.length > 4 ? `<details><summary>更多章节（${chapters.length - 4}）</summary>${chapters.slice(4).join("")}</details>` : "";
  return `<div class="sp-page-intro"><div class="sp-page-scope"><strong>${count}</strong>
    ${hint ? `<div>${hint}</div>` : ""}
    <details><summary>查看阅读范围</summary>总结预计发送 ${sources.length} 段。追问时优先选取相关段落。可选中网页文字提问，最多带入 4,000 字。</details></div>
    ${chapters.length ? `<strong>文章目录${sections.length > 60 ? "（前 60 项）" : ""}</strong>${chapters.slice(0,4).join("")}${more}` : ""}</div>`;
}

function renderPageEvidence(content, reading) {
  if (!Array.isArray(reading.citations) || !Number.isInteger(reading.count)) return;
  const sources = new Map();
  for (const source of reading.citations) {
    if (Number.isInteger(source?.id) && typeof source.text === "string" && source.text) sources.set(source.id, source);
  }
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.data.includes("【段") && !n.parentElement.closest("a,pre,code,math")) nodes.push(n);
  }
  for (const node of nodes) {
    const fragment = document.createDocumentFragment();
    let start = 0;
    for (const match of node.data.matchAll(/【段(\d+)】/g)) {
      const source = sources.get(Number(match[1]));
      if (!source?.text) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sp-page-cite";
      button.textContent = `第 ${source.id} 段 · ${source.title || "原文"}`;
      button.title = source.text;
      button.addEventListener("click", () => void locatePageText(button, source.text));
      fragment.append(node.data.slice(start, match.index), button);
      start = match.index + match[0].length;
    }
    if (start) {
      fragment.append(node.data.slice(start));
      node.replaceWith(fragment);
    }
  }
  const scope = document.createElement(sources.size ? "details" : "div");
  scope.className = "sp-page-evidence";
  const label = `${reading.partial ? "仅发送部分正文" : "已发送提取的正文"} · ${reading.count} 段`;
  if (sources.size) {
    const summary = document.createElement("summary");
    summary.textContent = `${label} · 引用摘录`;
    scope.append(summary);
    for (const source of sources.values()) {
      const excerpt = document.createElement("p");
      excerpt.textContent = `第 ${source.id} 段　${source.text}`;
      scope.append(excerpt);
    }
  } else scope.textContent = label;
  content.prepend(scope);
}

// Pages and videos have separate user-editable prompts.
const isPage = (context) => context?.isVideoContext === false;
const summaryPrompt = (context) => (isPage(context) ? aiPrefs.webAiSummaryPrompt : aiPrefs.playerAiQuickPrompt);
const systemPromptFor = (context) => (isPage(context) ? aiPrefs.webAiSystemPrompt : aiPrefs.aiSystemPrompt);
// The 快捷追问 list of the shown context's kind, and the setting it is saved under.
const presetKey = () => (isPage(state.view().context) ? "webAiPresetPrompts" : "aiPresetPrompts");
const presetPrompts = () => aiPrefs[presetKey()] || [];

// The input, the send / stop button and the 正在生成… line, drawn from the turn's phase: safe to call at any time.
function syncSendUi() {
  const { turn, streaming } = state.view();
  const stopping = turn === "stopping";
  const blocked = streaming ? "" : askBlockReason();
  // The input says why too: while streaming the 正在生成… line's words, else the send button's, which it also shows
  // as its placeholder.
  setDisabledReason(els.input, streaming ? els.generating.textContent : blocked);
  els.input.placeholder = blocked || ASK_PLACEHOLDER;
  renderFollowups();
  els.generating.hidden = !streaming;
  setDisabledReason(els.sendBtn, stopping ? "正在停止生成" : blocked);
  els.sendBtn.classList.toggle("is-stop", streaming);
  els.sendBtn.innerHTML = streaming ? (stopping ? MdgErrors.LABEL.stopping : MdgErrors.LABEL.stop) : `${AI_SPARK}发送`;
  syncExportButtons();
  renderSubtitleRow();
}

// 字幕 under a video, as the popup's: the tracks of the page that plays it (the tab, or 分拣台's viewer frame), where
// a pick goes (popup-select-subtitle). A video read elsewhere (its page closed) only says its track.
const SUBTITLE_ELSEWHERE = "在这个视频的页面上才能换字幕";
let subtitleSwitching = false;

// Where the shown video plays: { frameId, tabId? (分拣台's viewer) }, null when no page this panel can ask does.
function subtitleTarget() {
  const { context, key, live, pinned, resolved } = state.view();
  if (!Array.isArray(context?.subtitleOptions)) return null;
  if (pinned && viewerFrame?.videoId === String(pinned.contextRef?.videoId || "") && context === resolved) return { tabId: viewerFrame.tabId, frameId: viewerFrame.frameId };
  return live.context && key === live.key ? { frameId: 0 } : null;
}

// A track picked on a page (here, the popup, 专注模式): the page this panel's video plays on.
function subtitleFrom(sender) {
  const target = subtitleTarget();
  return Boolean(target && sender?.tab?.id && (sender.frameId || 0) === target.frameId && (!target.tabId || target.tabId === sender.tab.id));
}

function renderSubtitleRow() {
  const { context, turn } = state.view();
  const video = Boolean(context) && context.isVideoContext !== false;
  els.subtitleRow.hidden = !video;
  if (!video) return;
  const select = els.subtitleSelect;
  // The picked track stays shown while it loads.
  if (subtitleSwitching) return setDisabledReason(select, MdgErrors.TEXT.subtitleSwitching);
  const missing = context.pending ? MdgErrors.TEXT.subtitleReading : context.subtitleMissing || MdgErrors.subtitleMissing(context);
  const target = subtitleTarget();
  if (target || context.pending) MdgSites.fillSubtitleSelect(select, context.pending ? [] : context.subtitleOptions, missing);
  else select.innerHTML = `<option>${escapeHtml(context.subtitleLang || missing)}</option>`;
  // A reply answers from the track it was asked with.
  const reason = turn !== "idle" ? "回答完才能换字幕" : !target && !context.pending ? SUBTITLE_ELSEWHERE : "";
  setDisabledReason(select, reason || (select.disabled ? missing : ""));
}

// The page loads the track (as the popup's pick does) and tells every panel (mdg-subtitle-changed); this one reads
// its video again. A failure is said like the popup's, and the dropdown goes back to the track still loaded.
async function pickSubtitle() {
  const select = els.subtitleSelect;
  const url = select.value;
  const label = select.selectedOptions[0]?.textContent || "";
  const target = subtitleTarget();
  if (!url || !target) return renderSubtitleRow();
  const { run } = state.view();
  subtitleSwitching = true;
  renderSubtitleRow();
  const notice = showConversationContextNotice(MdgErrors.TEXT.subtitleSwitching);
  const tab = await MdgSites.activeTab().catch(() => null);
  const resp = tab?.id && (!target.tabId || target.tabId === tab.id)
    ? await MdgErrors.tabMessage(tab.id, { type: "popup-select-subtitle", url }, { frameId: target.frameId }).catch((error) => ({ ok: false, error: MdgErrors.pageSilent(error).message }))
    : { ok: false, error: SUBTITLE_ELSEWHERE };
  subtitleSwitching = false;
  notice.remove();
  if (run.alive && !resp?.ok) showConversationContextNotice(`${MdgErrors.TEXT.subtitleSwitchFailed}：${MdgErrors.text(resp)}`, 0, { error: true });
  await rereadShownContext();
  if (run.alive && resp?.ok && state.view().messages.length) showConversationContextNotice(`已切换字幕：${label}`, 4000);
}

// The shown video read again from its page (a track picked since), as a send reads it.
async function rereadShownContext() {
  await loadContextState({ silent: true }).catch(() => false);
  if (state.view().pinned) await hydratePinnedConversationContext({ silent: true });
  updateContextChip();
}

// 导出对话 and each item in its menu: disabled with the reason while there is nothing to export.
function syncExportButtons() {
  const nothing = buildConversationTurns(state.view().messages).length ? "" : "当前没有可导出的对话";
  setDisabledReason(els.exportBtn, nothing, "导出整段对话");
  for (const item of [els.copyConversationBtn, els.downloadConversationBtn]) if (item) setDisabledReason(item, nothing);
  if (els.saveConversationBtn) setDisabledReason(els.saveConversationBtn, nothing || (obsidianWriting ? MdgErrors.TEXT.obsidianWriting : ""));
}


// Platform and settings loads replace each other (init's and a settings change's can overlap): an older one that
// answers last writes nothing.
async function loadProvidersAndPrefs({ preferredProviderId = "" } = {}) {
  const run = prefLoads.next();
  let answers;
  try {
    answers = await run.step(Promise.all([
      chrome.runtime.sendMessage({ type: "ai-providers-list" }).catch((error) => ({ ok: false, error: error.message })),
      chrome.runtime.sendMessage({ type: "get-settings" }).catch(() => ({ ok: false }))
    ]));
  } catch (error) {
    if (MdgCommon.isStale(error)) return;
    throw error;
  }
  const [providersResp, settingsResp] = answers;
  const providersRead = Boolean(providersResp?.ok && Array.isArray(providersResp.providers));
  providersError = providersRead ? "" : `读取 AI 平台失败：${MdgErrors.text(providersResp)}`;
  providers = providersRead ? providersResp.providers.filter((p) => p.enabled) : [];
  settingsReadFailed = !(settingsResp?.ok && settingsResp.settings);
  const settings = settingsReadFailed ? MdgSettings.DEFAULTS : settingsResp.settings;
  document.body.classList.toggle("sp-obsidian-off", !settings.obsidianEnabled);
  aiPrefs = aiPrefsOf(settings);
  renderModelSelect(preferredProviderId);
  renderPresetPrompts();
  renderFollowups();
}

function aiPrefsOf({ aiSystemPrompt, playerAiQuickPrompt, aiPresetPrompts, webAiSystemPrompt, webAiSummaryPrompt, webAiPresetPrompts }) {
  return { aiSystemPrompt, playerAiQuickPrompt, aiPresetPrompts: [...aiPresetPrompts], webAiSystemPrompt, webAiSummaryPrompt, webAiPresetPrompts: [...(webAiPresetPrompts || [])] };
}

function renderModelSelect(preferredProviderId = "") {
  if (!providers.length) {
    const text = providersError || MdgErrors.TEXT.aiNone;
    els.modelSelect.innerHTML = `<option value="">${escapeHtml(text)}</option>`;
    els.modelSelect.title = text;
    els.modelSelect.disabled = true;
    return;
  }

  els.modelSelect.innerHTML = providers
    .map((p) => {
      return `<option value="${escapeHtml(p.id)}">${escapeHtml(MdgSettings.aiProviderLabel(p))}</option>`;
    })
    .join("");

  const savedProviderId = String(preferredProviderId || localStorage.getItem(SELECTED_PROVIDER_KEY) || "").trim();
  const matchedProvider = providers.find((item) => item.id === savedProviderId) || providers[0];
  els.modelSelect.value = matchedProvider?.id || "";
  els.modelSelect.disabled = false;
  syncModelSelectTitle();
}

// The select is narrow, so the full option text lives in its tooltip.
function syncModelSelectTitle() {
  els.modelSelect.title = els.modelSelect.selectedOptions[0]?.textContent || "";
}

async function refreshProvidersAndPrefsAfterExternalChange() {
  const previousProviderId = String(els.modelSelect?.value || localStorage.getItem(SELECTED_PROVIDER_KEY) || "").trim();
  const previousSummary = summaryPrompt(state.view().context);
  const hadPlatforms = Boolean(providers.length);
  await loadProvidersAndPrefs({ preferredProviderId: previousProviderId });
  syncSendUi();
  // A conversation says under it that there is no platform: taken down or put up when that changed.
  if (state.view().messages.length && hadPlatforms !== Boolean(providers.length)) redrawConversation();
  // AI 总结 filled in and not edited since follows the setting, so the box shows what the button sends.
  const summary = summaryPrompt(state.view().context);
  if (previousSummary && summary && els.input.value.trim() === previousSummary.trim()) {
    setInput(summary);
  }
  if (state.view().streaming) {
    return;
  }
  renderHistoryList();
  // Nothing else in a conversation is drawn from these settings (the select, 快捷追问 and the Obsidian item are drawn
  // above); the empty state is, and it is drawn again only if it changed.
  const { messages, unanswered } = state.view();
  if (!messages.length && !unanswered) renderInitialState();
}

async function consumePendingPlayerAiQuickAction() {
  const data = await chrome.storage.local.get([PLAYER_AI_QUICK_ACTION_STORAGE_KEY]).catch(() => ({}));
  const request = normalizePlayerAiQuickActionRequest(data?.[PLAYER_AI_QUICK_ACTION_STORAGE_KEY]);
  if (!request) {
    return false;
  }
  return handlePlayerAiQuickActionRequest(request, { fromStorageChange: false });
}

function normalizePlayerAiQuickActionRequest(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const id = String(value.id || "").trim();
  const prompt = String(value.prompt || "").trim();
  const tabId = Number(value.tabId || 0) || 0;
  if (!id || !tabId) {
    return null;
  }
  return {
    id,
    prompt,
    tabId,
    createdAt: Number(value.createdAt) || Date.now(),
    contextRef: value.contextRef && typeof value.contextRef === "object" ? value.contextRef : null,
    frameId: Number(value.frameId) || 0
  };
}

async function handlePlayerAiQuickActionRequest(value, { fromStorageChange = true } = {}) {
  const request = normalizePlayerAiQuickActionRequest(value);
  if (!request) {
    return false;
  }
  // A request for another tab is never consumed, so an old one must not replay when the panel opens there later.
  if (Date.now() - request.createdAt > QUICK_ACTION_MAX_AGE_MS) {
    await chrome.storage.local.remove(PLAYER_AI_QUICK_ACTION_STORAGE_KEY).catch(() => null);
    return false;
  }

  const choice = choices.next();
  const activeTab = await MdgSites.activeTab().catch(() => null);
  if (!choice.alive || (activeTab?.id && request.tabId !== activeTab.id)) {
    return false;
  }

  if (fromStorageChange) {
    await chrome.storage.local.remove(PLAYER_AI_QUICK_ACTION_STORAGE_KEY).catch(() => null);
  } else {
    const latest = await chrome.storage.local.get([PLAYER_AI_QUICK_ACTION_STORAGE_KEY]).catch(() => ({}));
    const latestId = String(latest?.[PLAYER_AI_QUICK_ACTION_STORAGE_KEY]?.id || "").trim();
    if (latestId && latestId !== request.id) {
      return false;
    }
    await chrome.storage.local.remove(PLAYER_AI_QUICK_ACTION_STORAGE_KEY).catch(() => null);
  }
  if (!choice.alive) return false;

  // A reference (分拣台, 摘读记录) names its video; otherwise AI 总结 is about the tab's, so read it first.
  if (!request.contextRef) await loadContextState({ silent: true });
  else if (request.frameId) setViewerFrame({ tabId: request.tabId, frameId: request.frameId, videoId: String(request.contextRef.videoId || "") });
  // A later choice (another request, 新对话, a history item) while the tab was read: this one is not shown over it.
  if (!choice.alive) return false;
  await act({ type: "SUMMARY", prompt: !request.contextRef && isPage(state.view().live.context) ? aiPrefs.webAiSummaryPrompt : request.prompt, ref: request.contextRef });
  return true;
}

// AI 总结 from the popup, ✦ or a video switch never sends by itself: it fills an empty input and leaves the send to the
// user. The panel's own AI 总结 button sends (sendSummary).
function fillPrompt(prompt) {
  if (!els.input.value.trim()) {
    setInput(prompt);
  }
  els.input.focus();
  const end = els.input.value.length;
  els.input.setSelectionRange(end, end);
}

// Runs an event through the state and does what it asks. A reply leaving the conversation is let go first; another
// conversation is then drawn afresh, before the effects that show on it (the draft, AI 总结, 正在加载原视频信息…).
// Every effect starts before anything is awaited: the draft and the fill land on the conversation just shown, not on
// whichever shows once a save (a storage write) is done, and the next act finds the input box as the state says.
async function act(event) {
  const { run } = state.view();
  const effects = state.dispatch(event);
  for (const effect of effects) {
    if (effect.type === "detach" || effect.type === "dropStream") releaseActiveStream(effect);
  }
  if (!run.alive) {
    // Another conversation: the 导出对话 menu and the auto-sync status were about the one before.
    setPageSelection("");
    hideExportPopover();
    hideSyncStatus();
    clearStreamRuntimeState();
    removeConversationContextNotice();
    updateContextChip();
    renderHistoryList();
    renderInitialState();
  }
  await Promise.all(effects.map((effect) => runEffect(effect)));
  return effects;
}

async function runEffect(effect) {
  switch (effect.type) {
    case "save":
      return saveConversations();
    case "autoSync":
      return scheduleAutoSync(effect.id);
    case "answering":
      // The first word: the slow notice goes, and only it (a notice shown while the reply waited stays).
      return clearStreamRuntimeState();
    case "stop":
      syncSendUi();
      try {
        activeStream.port.postMessage({ action: "stop" });
      } catch {
        endStream(activeStream, { stopped: MdgErrors.TEXT.aiStopped });
      }
      return;
    case "dropReply": {
      // Its conversation is gone: 停止 before the port closes, so the background cuts the request off instead of
      // finishing it for a conversation that no longer exists.
      const stream = detachedStreams.get(effect.conversationId);
      if (!stream) return;
      detachedStreams.delete(effect.conversationId);
      try {
        stream.port.postMessage({ action: "stop" });
      } catch {}
      return closeStream(stream);
    }
    case "reattach":
      return reattachStream(effect.conversationId);
    case "draft": {
      const typed = els.input.value.trim() ? els.input.value : "";
      drafts.delete(effect.from);
      if (typed && effect.from !== effect.to) drafts.set(effect.from, typed);
      setInput(drafts.get(effect.to) || "");
      drafts.delete(effect.to);
      return;
    }
    case "fill":
      return fillPrompt(effect.prompt);
    case "autoSend": {
      // Only the prompt as it was filled, or as the setting changed it since: an edit makes it the user's to send.
      const typed = els.input.value.trim();
      if (typed === effect.prompt.trim() || typed === summaryPrompt(state.view().context)?.trim()) void sendMessage(undefined, { summary: true });
      return;
    }
    case "focus":
      return els.input?.focus?.();
    case "previous":
      return setPreviousVideoConversation(effect.id);
    case "followed":
      return flashContextChip();
    case "placed":
      // The tab URL's video in the empty conversation, before its subtitles load.
      updateContextChip();
      return renderInitialState();
    case "hidePopovers":
      hidePresetPopover();
      return hideHistoryPopover();
    case "redraw":
      // Another window's panel saved this conversation: drawn again, but never over a reply streaming here.
      return redrawConversation();
    case "resolve":
      return hydratePinnedConversationContext({ silent: effect.silent, notice: showConversationContextNotice(`正在加载原${sourceKind()}信息…`) });
  }
}

// Switching videos or conversations mid-reply hands the reply to its saved conversation (state saved the question
// there), which then becomes the previous-video bar. The port stays open, so the background keeps streaming while the
// new one is usable at once; the background is told which conversation the reply belongs to, so it finishes it there
// even if the panel closes. A dropped reply (its conversation deleted) is cut off.
function releaseActiveStream({ type, conversationId, promptIndex }) {
  const stream = activeStream;
  activeStream = null;
  clearStreamRuntimeState();
  if (!stream) {
    return;
  }
  if (type === "dropStream") {
    // 停止 before the port closes, as dropReply does: a reply the background knows the conversation of would otherwise
    // run on as an orphan.
    try {
      stream.port.postMessage({ action: "stop" });
    } catch {}
    closeStream(stream);
    return;
  }
  Object.assign(stream, { conversationId, promptIndex });
  detachedStreams.set(conversationId, stream);
  // The question is saved now: the background need not create the conversation itself.
  try {
    stream.port.postMessage({ action: "detach", conversationId, promptIndex });
  } catch {}
}

// The conversation shown again holds a reply still running: the stream this panel kept for it (what came so far is
// drawn, the rest streams into the bubble), or, after the panel was closed and reopened, the background's (attach by
// id: it forwards what comes from now on and writes the whole answer itself, so this end only shows it).
function reattachStream(conversationId) {
  let stream = detachedStreams.get(conversationId);
  detachedStreams.delete(conversationId);
  if (!stream) {
    stream = { port: chrome.runtime.connect({ name: MdgCommon.CHAT_PORT }), prompt: "", raw: "", notice: "", frame: 0, attached: true };
    bindStreamPort(stream);
    stream.port.postMessage({ action: "attach", conversationId });
  }
  stream.node = appendAssistantPlaceholder();
  activeStream = stream;
  if (stream.raw) scheduleStreamRender(stream);
  syncSendUi();
  scrollToBottom();
}

// Tab switches and sends overlap their loads; only the newest one writes the context, and an older caller gets the
// newest one's result (contextLoads, contextLoad and contextLoadFollow are declared above init, which loads at once).
// A follow asked for by a superseded load carries over to the newer one.
function loadContextState(opts = {}) {
  const run = contextLoads.next();
  contextLoadFollow ||= Boolean(opts.follow);
  const load = readContextState({ ...opts, follow: contextLoadFollow }, run);
  contextLoad = load;
  const settle = () => {
    if (run.alive) contextLoadFollow = false;
  };
  load.then(settle, settle);
  return load;
}

async function readContextState({ refresh = false, silent = false, follow = false }, run) {
  const tab = await MdgSites.activeTab();
  if (!run.alive) return contextLoad;
  const request = tab?.id ? chrome.runtime.sendMessage({ type: "ai-sidepanel-get-state", tabId: tab.id, refresh }).catch((error) => ({ ok: false, error: error.message })) : null;
  await initReads?.catch(() => {});
  if (!run.alive) return contextLoad;
  const atTab = await act({ type: "TAB_READ", tab: tab?.id ? { url: tab.url, title: tab.title } : null, follow });
  const followed = atTab.some((effect) => effect.type === "followed");
  if (!tab?.id) {
    watchPage(null);
    updateContextChip();
    if (!silent && !state.view().bound) {
      resetConversationView(state.view().live.error);
    }
    return false;
  }

  const resp = await request;
  if (!run.alive) return contextLoad;

  const ok = Boolean(resp?.ok && resp.payload);
  // A web page always answers; only reading a video fails, said as the popup and 专注模式 say it. A video deleted or
  // hidden on B站 is said as a saved conversation's is, without 重试 (no read brings it back).
  const error = ok ? "" : MdgSites.isBiliVideoGone(resp?.code) ? MdgErrors.LABEL.videoGone : `${MdgErrors.TEXT.videoReadFailed}：${MdgErrors.text(resp)}`;
  const noRetry = !ok && !MdgErrors.remedies(resp?.code).includes("retry");
  const effects = await act({ type: "CONTEXT_ARRIVED", payload: ok ? resp.payload : null, error, noRetry, follow });
  if (!run.alive) return contextLoad;
  watchPage(ok && resp.payload.pageAccess === "ready" ? tab.id : null, resp?.payload?.url);
  if (!ok) {
    updateContextChip();
    if (!silent && !state.view().bound) {
      resetConversationView(contextErrorHtml(), { retry: contextRetry() });
    }
    return false;
  }
  els.refreshBtn.classList.remove("is-error");
  if (effects.some((effect) => effect.type === "followed")) {
    return FOLLOWED_LIVE_VIDEO;
  }
  renderHistoryList();
  updateContextChip();
  renderSuggestions();
  return followed ? FOLLOWED_LIVE_VIDEO : true;
}

// The note belongs to the video (multi-part videos share one); web pages have none.
function noteVideoId(context = state.view().context) {
  const ref = context?.isVideoContext === false ? null : buildConversationContextRef(context);
  return ref?.site ? ref.videoId : "";
}

async function renderNote() {
  const id = noteVideoId();
  els.note.hidden = !id;
  if (!id || !els.noteInput.hidden) return;
  const text = String((await chrome.storage.local.get(NOTES_STORAGE_KEY))[NOTES_STORAGE_KEY]?.[id]?.text || "");
  if (id !== noteVideoId() || !els.noteInput.hidden) return;
  els.noteInput.value = text;
  els.noteToggle.classList.toggle("is-empty", !text.trim());
  els.noteText.textContent = text;
  els.noteText.title = text;
  els.noteInput.dataset.videoId = id;
}

async function saveNote() {
  const id = els.noteInput.dataset.videoId;
  els.noteInput.hidden = true;
  els.noteToggle.hidden = false;
  if (id) await MdgLimits.saveVideoNote(id, els.noteInput.value);
  await renderNote();
}

function updateContextChip() {
  void renderNote();
  renderFollowups();
  // A page read since (允许读取网页, the tab back on the page, 继续问 from 摘读记录 opening it) unlocks sending in a
  // conversation that stays, and takes down the 打开这个网页后才能继续问 drawn under it.
  syncSendUi();
  if (state.view().nonVideo && state.view().messages.length && !readOnlyReason() && providers.length) removeCenteredState();
  const { context, mismatch } = state.view();
  if (!context) {
    setContextChipText("读取失败");
    els.contextChip.title = "";
    els.contextChip.disabled = true;
    els.contextChip.classList.remove("is-mismatch");
    return;
  }

  // A web page without a title (chrome://newtab, a URL Chrome hides) is no video: 这个页面, never the video words.
  const untitled = context.isVideoContext === false ? "这个页面" : context.url ? MdgErrors.TEXT.untitledVideo : "未知视频";
  const shortTitle = context.title || (context.pending ? MdgErrors.TEXT.loading : untitled);
  setContextChipText(shortTitle, context.isVideoContext === false ? context.siteName : context.author);
  els.contextChip.classList.toggle("is-mismatch", mismatch);
  els.contextChip.title = context.url
    ? `${context.title || ""}${mismatch ? "\n当前页不是这段对话绑定的视频" : ""}${context.isVideoContext === false ? "" : "\n点击跳转目标视频"}`
    : context.title || "";
  els.contextChip.disabled = !String(context.url || "").trim();
}

function setContextChipText(title, meta = "") {
  els.contextTitle.textContent = title;
  els.contextMeta.textContent = String(meta || "").trim();
  els.contextMeta.hidden = !els.contextMeta.textContent;
}

async function openCurrentContextUrl() {
  const { context, pinned } = state.view();
  const targetUrl = String(context?.url || pinned?.contextUrl || "").trim();
  if (!targetUrl) {
    return;
  }
  const tab = await MdgSites.activeTab().catch(() => null);
  if (!tab?.id) {
    return;
  }
  try {
    const sameVideo = MdgSites.sameContext(tab.url || "", targetUrl, { live: state.view().live.context });
    if (!sameVideo) {
      await chrome.tabs.update(tab.id, { url: targetUrl });
      await MdgSites.waitTabLoaded(tab.id);
    }
    await loadContextState({ silent: true });
  } catch {}
}

function renderInitialState() {
  // A question waiting for its video stands in for the empty state, which comes back if it is not sent.
  if (state.view().loading) return;
  updateSidepanelLayoutState();
  const { context, messages, unanswered } = state.view();
  // A conversation stays readable without a platform; sending then says why (the model select and 快捷追问 too).
  if (messages.length || unanswered) {
    renderConversationMessages();
    return;
  }
  // Without a platform nothing else works, so the empty state only offers to add one.
  if (!providers.length) {
    resetConversationView("");
    return;
  }
  if (!context) {
    resetConversationView(contextErrorHtml(), { retry: contextRetry() });
    return;
  }
  const blocked = context.isVideoContext === false ? pageReason(context) : "";
  // A page that failed to read (a timeout, no main text yet) gets 重试, as a video that failed does.
  const code = blocked && MdgErrors.pageCode(context.pageAccess);
  const fix = code ? MdgErrors.remedies(code) : [];
  resetConversationView(escapeHtml(blocked), { retry: fix.includes("retry"), grant: fix.includes("grantPage") });
}

// Why the tab's context could not be read (B站 限流, the extension reloaded…), as the read said.
function contextErrorHtml() {
  return escapeHtml(state.view().live.error);
}

// 重试 can help unless the read's code says no read helps (MdgErrors.remedies: a video gone on B站).
const contextRetry = () => !state.view().live.noRetry;

// The empty state drawn ([stateHtml, retry]); "" once anything else is drawn into the messages.
let emptyStateShown = "";

// retry: a context read failed, so offer to read it again (the context otherwise refreshes on its own). grant: web pages
// cannot be read yet: 允许读取网页 asks for them.
// The same empty state again (a tab event, the panel shown again) is not torn down: only its suggestions update.
function resetConversationView(stateHtml = "", { retry = false, grant = false } = {}) {
  updateSidepanelLayoutState();
  const shown = JSON.stringify([stateHtml, retry, grant]);
  if (suggestionsNode?.isConnected && emptyStateShown === shown) {
    renderSuggestions();
    renderPresetPrompts();
    return;
  }
  emptyStateShown = shown;
  drawnRun = null;
  clearMessages();
  if (stateHtml) {
    const stateNode = document.createElement("div");
    stateNode.className = "sp-center-error";
    stateNode.innerHTML = stateHtml;
    if (retry) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sp-chip sp-grant-btn";
      button.textContent = MdgErrors.LABEL.retry;
      button.addEventListener("click", () => void refreshContextManually());
      stateNode.append(document.createElement("br"), button);
    }
    if (grant) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sp-chip sp-grant-btn";
      button.textContent = MdgErrors.LABEL.grantPage;
      button.addEventListener("click", grantPageAccess);
      stateNode.append(document.createElement("br"), button);
    }
    els.messages.appendChild(stateNode);
  }
  suggestionsNode = document.createElement("div");
  suggestionsNode.className = "sp-suggestions";
  suggestionsNode.id = "spSuggestions";
  els.messages.appendChild(suggestionsNode);
  renderSuggestions();
  renderPresetPrompts();
  renderFollowups();
  turnAnchor = null;
  scrollToBottom();
}

// What the AI will read: the intro says so when there are no subtitles (background.js tells the AI the same).
function introText() {
  const context = state.view().context;
  if (context?.isVideoContext === false) {
    return PAGE_INTRO;
  }
  if (String(context?.subtitleMarkdown || "").trim()) {
    return EMPTY_INTRO;
  }
  // The video page's sentence (MdgErrors.subtitleMissing), with its 未登录 hint.
  const hint = context?.subtitleNeedLogin ? `${MdgErrors.TEXT.subtitleLoginHint}。` : "";
  return `${MdgErrors.subtitleMissing(context || {})}，AI 只能读标题、简介和评论。${hint}`;
}

// What the empty conversation offers; summary: AI 总结 is offered, for the video it names.
function suggestionsContent() {
  const { context, messages } = state.view();
  if (messages.length) {
    return { html: "" };
  }
  if (providersError) {
    // As the empty state of a video that could not be read: the message centered, 重试 on its own line.
    return { html: `<div class="sp-center-error">${escapeHtml(providersError)}<br><button type="button" class="sp-chip sp-grant-btn" data-act="platforms">${MdgErrors.LABEL.retry}</button></div>` };
  }
  if (!providers.length) {
    return { html: `<p class="sp-empty-intro">${context?.isVideoContext === false ? PAGE_INTRO : EMPTY_INTRO}${MdgErrors.TEXT.aiNone}。</p><button type="button" class="sp-summary-btn" data-act="settings">${ADD_PLATFORM}</button>` };
  }
  if (!context || (context.isVideoContext === false && pageReason(context))) {
    return { html: "" };
  }
  // A followed video's placeholder: no summary to offer until its subtitles arrive (sending still waits for them).
  if (context.pending) {
    return { html: `<p class="sp-empty-intro" aria-busy="true">${MdgErrors.TEXT.subtitleReading}</p>` };
  }
  // The intro and the one-click summary as the main action; the preset chips sit above the input (renderFollowups).
  const prompt = summaryPrompt(context);
  const ref = buildConversationContextRef(context);
  // A subtitle that failed or needs a login gets 重试, as in 专注模式 (the popup has 刷新): the context is read again.
  const retry = MdgErrors.remedies(MdgErrors.subtitleCode(context)).includes("retry") ? ` <button type="button" class="sp-chip sp-grant-btn" data-act="retry">${MdgErrors.LABEL.retry}</button>` : "";
  return {
    html: `${isPage(context) ? pageIntro(context) : `<p class="sp-empty-intro">${escapeHtml(introText())}${retry}</p>`}${prompt ? `<button type="button" class="sp-summary-btn" data-act="summary" title="${escapeHtml(prompt)}">${AI_SPARK}${MdgErrors.LABEL.aiSummary}</button>` : ""}`,
    summary: { prompt, video: ref.videoId ? `${ref.site}:${ref.videoId}:${ref.pageIndex}` : ref.url }
  };
}

// Drawn again only when it changed, so a redraw never blinks it; the 分拣台 card of the same video stays until its new
// read is in. AI 总结 is offered (SUMMARY_SHOWN) at every call: the fill is per conversation, not per drawing.
function renderSuggestions() {
  const node = suggestionsNode;
  if (!node || state.view().loading) {
    return;
  }
  renderFollowups();
  const { html, summary } = suggestionsContent();
  const video = summary?.video || "";
  if (node.dataset.html !== html || node.dataset.video !== video) {
    const card = video && node.dataset.video === video ? node.querySelector(".sp-triage-summary") : null;
    node.innerHTML = html;
    if (card) node.prepend(card);
    Object.assign(node.dataset, { html, video });
    node.querySelector('[data-act="settings"]')?.addEventListener("click", () => chrome.runtime.openOptionsPage());
    node.querySelector('[data-act="summary"]')?.addEventListener("click", () => sendSummary(summary.prompt));
    node.querySelector('[data-act="retry"]')?.addEventListener("click", () => void refreshContextManually());
    node.querySelector('[data-act="platforms"]')?.addEventListener("click", () => void platformRemedy().run());
    for (const button of node.querySelectorAll(".sp-page-chapter")) {
      button.addEventListener("click", () => void locatePageText(button, button.title));
    }
    if (video) void renderTriageSummary(node);
  }
  if (!summary) {
    return;
  }
  void act({ type: "SUMMARY_SHOWN", prompt: summary.prompt });
}

// 分拣台 finishing 细看 on the open video: its AI 总结 card shows now, not at the next redraw.
function followTriageAnalysis(changes) {
  const videoId = buildConversationContextRef(state.view().context)?.videoId;
  if (videoId && suggestionsNode && changes[MdgLimits.KEYS.triageAnalysis(videoId)]) void renderTriageSummary(suggestionsNode);
}

// A summary the triage page already paid for, shown before the first question; nothing is requested here.
// It is per bvid and summarizes P1, so other parts don't show it.
async function renderTriageSummary(node) {
  const ref = buildConversationContextRef(state.view().context);
  if (ref?.site !== "bilibili" || ref.pageIndex !== 1) {
    return;
  }
  const key = MdgLimits.KEYS.triageAnalysis(ref.videoId);
  const summary = MdgNote.buildTriageSummary((await chrome.storage.local.get(key))[key]);
  const now = state.view();
  const nowRef = buildConversationContextRef(now.context);
  if (node !== suggestionsNode || now.messages.length || nowRef?.videoId !== ref.videoId || nowRef.pageIndex !== 1) {
    return;
  }
  // The card a redraw kept goes now, also when the analysis is gone.
  node.querySelector(".sp-triage-summary")?.remove();
  if (!summary) return;
  // renderMarkdown has no blockquotes, so the one-liner loses its "> ".
  node.insertAdjacentHTML("afterbegin", `<div class="sp-triage-summary"><div class="sp-triage-summary-label">分拣台的 AI 总结</div>${renderMarkdown(summary.replace(/^> /, ""))}</div>`);
}

// Preset chips above the input stay put whenever presets exist; when a send is impossible they are disabled
// and say why, so the layout never jumps. Long lists show the first few plus a visible toggle.
const FOLLOWUP_PREVIEW = 4;
let followupsExpanded = false;
let followupsRendered = "";

function followupBlockReason() {
  if (!providers.length) {
    return providersError || MdgErrors.TEXT.aiNone;
  }
  const { context, messages, pinned } = state.view();
  const readOnly = readOnlyReason();
  if (readOnly) {
    return readOnly;
  }
  if (state.view().streaming) {
    return els.generating.textContent;
  }
  if (context?.pending) {
    return MdgErrors.TEXT.subtitleReading;
  }
  if (!messages.length && !pinned && !context) {
    return "打开一个视频或网页后才能用快捷追问";
  }
  return "";
}

function renderFollowups() {
  if (!els.followups) {
    return;
  }
  const prompts = pageSelection ? ["解释这段", "举个例子"] : presetPrompts();
  const reason = followupBlockReason();
  const collapsible = prompts.length > FOLLOWUP_PREVIEW + 1;
  const visible = collapsible && !followupsExpanded ? prompts.slice(0, FOLLOWUP_PREVIEW) : prompts;
  // Context updates call this often; rebuilding unchanged chips would cut a running marquee and drop focus.
  const signature = JSON.stringify([prompts, reason, followupsExpanded]);
  if (signature === followupsRendered) {
    return;
  }
  followupsRendered = signature;
  els.followups.hidden = !prompts.length;
  els.followups.innerHTML = visible
    .map((prompt) => `<button type="button" class="sp-followup-chip">${AI_SPARK}<span class="sp-followup-text"><span>${escapeHtml(prompt)}</span></span></button>`)
    .join("");
  els.followups.querySelectorAll("button").forEach((btn, index) => {
    setDisabledReason(btn, reason, visible[index]);
    btn.addEventListener("click", () => void sendMessage(visible[index]));
    const start = () => startFollowupMarquee(btn);
    const stop = () => btn.classList.remove("is-marquee");
    btn.addEventListener("mouseenter", start);
    btn.addEventListener("focus", start);
    btn.addEventListener("mouseleave", stop);
    btn.addEventListener("blur", stop);
  });
  if (collapsible) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "sp-followup-chip sp-followup-more";
    toggle.textContent = followupsExpanded ? "收起" : `更多 ${prompts.length - FOLLOWUP_PREVIEW} 个`;
    toggle.setAttribute("aria-expanded", String(followupsExpanded));
    toggle.addEventListener("click", () => {
      followupsExpanded = !followupsExpanded;
      renderFollowups();
    });
    els.followups.append(toggle);
  }
}

// Only a chip whose text overflows scrolls, by exactly the hidden width, at a steady speed.
function startFollowupMarquee(btn) {
  const text = btn.querySelector(".sp-followup-text");
  const shift = text.scrollWidth - text.clientWidth;
  if (shift <= 0) {
    return;
  }
  btn.style.setProperty("--marquee-shift", `-${shift}px`);
  btn.style.setProperty("--marquee-duration", `${(2 + shift / 20).toFixed(2)}s`);
  btn.classList.add("is-marquee");
}

// The panel's AI 总结 sends at once. The prompt a video switch filled in goes with it, so it is not left in the box.
function sendSummary(prompt) {
  void sendMessage(els.input.value.trim() === prompt.trim() ? undefined : prompt, { summary: true });
}

let presetRedraw = false;
function renderPresetPrompts() {
  if (!els.presetList) {
    return;
  }
  syncPresetAdd();
  const prompts = presetPrompts();
  els.presetCount.textContent = `${prompts.length}/${MdgSettings.MAX_PRESET_PROMPTS}`;
  // A redraw (this panel's own save comes back as a settings change) keeps the row being typed in: its text and focus.
  // defaultValue is the row's saved text.
  const rows = () => [...els.presetList.querySelectorAll(".sp-preset-text")];
  const typing = rows().find((input) => input === document.activeElement);
  // Chrome tells the focused row it lost the focus as the redraw removes it: that is not the reader leaving it.
  presetRedraw = true;
  els.presetList.innerHTML = prompts
    .map((prompt, index) => `<li class="sp-preset-row"><input class="sp-preset-input sp-preset-text" type="text" name="presetPrompt" value="${escapeHtml(prompt)}" aria-label="快捷追问 ${index + 1}"><button type="button" class="sp-preset-remove" aria-label="删除快捷追问">${TRASH_ICON}</button></li>`)
    .join("") || '<li class="sp-preset-empty">还没有快捷追问</li>';
  presetRedraw = false;
  const unread = settingsReadFailed ? PRESETS_UNREAD : "";
  rows().forEach((input, index) => {
    setDisabledReason(input, unread, prompts[index]);
    // Saved when the box is left or on Enter; never mid-IME.
    // Not when the row's own 删除 takes the focus: the row is then removed, not renamed.
    // Another row's 删除: this save draws the rows again before that click lands, so the removal is done here after it
    // (a click that does land removes the same row, once).
    input.addEventListener("focusout", (e) => {
      if (presetRedraw || e.relatedTarget === input.nextElementSibling || input.value.trim() === prompts[index]) return;
      const pressed = [...els.presetList.querySelectorAll(".sp-preset-remove")].indexOf(e.relatedTarget);
      void renamePresetPrompt(prompts[index], input.value).then(() => pressed >= 0 && removePresetPrompt(prompts[pressed]));
    });
    input.addEventListener("keydown", (e) => {
      if (!MdgTyping.composing(e) && e.key === "Enter") input.blur();
    });
  });
  els.presetList.querySelectorAll(".sp-preset-remove").forEach((btn, index) => {
    setDisabledReason(btn, unread, "删除快捷追问");
    btn.addEventListener("click", () => void removePresetPrompt(prompts[index]));
  });
  const again = typing && rows().find((input) => input.defaultValue === typing.defaultValue);
  if (again && !again.disabled) {
    again.value = typing.value;
    again.focus();
  }
}

function renderHistoryList() {
  renderPreviousVideoBar();
  if (!els.historyList) {
    return;
  }
  // Only the shown video's conversations; the history page lists and searches all of them.
  const { history: conversations, id: currentId } = state.view();
  if (!conversations.length) {
    els.historyList.innerHTML = '<span class="sp-history-empty">这里还没有历史对话</span>';
    return;
  }

  els.historyList.innerHTML = conversations
    .map((conversation) => {
      const isActive = conversation.id === currentId;
      const metaText = formatConversationTimestamp(conversation.updatedAt || conversation.createdAt);
      const titleDisplay = buildConversationTitleDisplay(conversation.title, 30);
      return `
        <div class="sp-history-item ${isActive ? "is-active" : ""}" data-id="${escapeHtml(conversation.id)}">
          <button type="button" class="sp-history-open" data-id="${escapeHtml(conversation.id)}">
            <span class="sp-history-title" title="${escapeHtml(conversation.title)}">
              <span class="sp-history-title-main">${escapeHtml(titleDisplay.main)}</span>
              ${titleDisplay.suffix ? `<span class="sp-history-title-suffix">${escapeHtml(titleDisplay.suffix)}</span>` : ""}
            </span>
            <span class="sp-history-meta" title="${escapeHtml(metaText)}">${escapeHtml(metaText)}</span>
          </button>
          <button type="button" class="sp-history-remove" data-id="${escapeHtml(conversation.id)}" aria-label="删除历史对话" title="删除">${TRASH_ICON}</button>
        </div>
      `;
    })
    .join("");

  els.historyList.querySelectorAll(".sp-history-open").forEach((btn) => {
    btn.addEventListener("click", () => {
      choices.next();
      void act({ type: "OPEN", id: String(btn.getAttribute("data-id") || "") });
      hideHistoryPopover();
    });
  });

  els.historyList.querySelectorAll(".sp-history-remove").forEach((btn) => {
    btn.addEventListener("click", async (event) => {
      event.stopPropagation();
      const id = String(btn.getAttribute("data-id") || "");
      await deleteConversation(id);
    });
  });
}

async function loadSavedConversations() {
  const data = await chrome.storage.local.get([CONVERSATIONS_STORAGE_KEY]).catch(() => ({}));
  await act({ type: "SAVED_CHANGED", list: data?.[CONVERSATIONS_STORAGE_KEY] });
  savedLoaded = true;
  renderHistoryList();
  void hydrateConversationPageMetadata();
}

async function hydrateConversationPageMetadata() {
  const candidates = state.view().saved.filter((c) => c.contextRef?.videoId && needsConversationPageHydration(c)).slice(0, 12);
  let changed = false;
  for (const { id, contextRef } of candidates) {
    const response = await chrome.runtime.sendMessage({
      type: "ai-sidepanel-resolve-page-ref",
      contextRef
    }).catch(() => null);
    // A video that is gone never answers: settled without data, so it stops taking a slot at every open.
    const payload = response?.ok ? response.payload : MdgSites.isBiliVideoGone(response?.code) ? null : undefined;
    if (payload !== undefined) {
      changed = state.dispatch({ type: "PAGE_HYDRATED", id, payload }).length > 0 || changed;
    }
  }
  if (!changed) {
    return;
  }
  renderHistoryList();
  updateContextChip();
  await saveConversations();
}

// Merged by entry into a fresh read (SidepanelState.mergeSaved), so a conversation 摘读记录 deleted is not written back.
// A failed write leaves the created and deleted ids for the next save.
async function saveConversations() {
  let written = null;
  await MdgLimits.updateConversations((stored) => {
    const { saved, unsaved } = state.view();
    written = unsaved;
    return SidepanelState.mergeSaved(stored, saved, unsaved);
  });
  state.dispatch({ type: "SAVED_WRITTEN", ...written });
  renderHistoryList();
}

async function deleteConversation(id) {
  const title = cutTitle(String(state.view().saved.find((c) => c.id === id)?.title || "").trim(), 30);
  if (!confirm(`删除历史对话${title ? `「${title}」` : ""}？删除后不能恢复。`)) {
    return;
  }
  await act({ type: "DELETED", id });
}

// A menu and its button: the button says whether it is open (aria-expanded).
function setPopover(button, popover, open) {
  popover.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}

function togglePresetPopover(event) {
  event?.stopPropagation();
  hideHistoryPopover();
  hideExportPopover();
  const willShow = els.presetPopover.hidden;
  setPopover(els.presetBtn, els.presetPopover, willShow);
  if (willShow) {
    renderPresetPrompts();
    els.presetInput.value = "";
    syncPresetAdd();
    els.presetInput.focus();
  }
}

function hidePresetPopover() {
  setPopover(els.presetBtn, els.presetPopover, false);
}

function toggleHistoryPopover(event) {
  event?.stopPropagation();
  hidePresetPopover();
  hideExportPopover();
  const willShow = els.historyPopover.hidden;
  setPopover(els.historyBtn, els.historyPopover, willShow);
  if (willShow) {
    renderHistoryList();
  }
}

function hideHistoryPopover() {
  setPopover(els.historyBtn, els.historyPopover, false);
}

function toggleExportPopover(event) {
  event?.stopPropagation();
  hidePresetPopover();
  hideHistoryPopover();
  setPopover(els.exportBtn, els.exportPopover, els.exportPopover.hidden);
}

function hideExportPopover() {
  setPopover(els.exportBtn, els.exportPopover, false);
}

function handleDocumentClick(event) {
  if (els.presetPopover.hidden && els.historyPopover.hidden && els.exportPopover.hidden) {
    return;
  }
  // A click inside a menu keeps it; its button's own click stops before it gets here.
  if (event.target instanceof Element && event.target.closest("#spPresetPopover, #spHistoryPopover, #spExportPopover")) {
    return;
  }
  hidePresetPopover();
  hideHistoryPopover();
  hideExportPopover();
}

// Following the tab never forces a read: the page follows its own URL changes and reads a new video once. Only 刷新 forces.
function scheduleLiveContextSync() {
  if (liveContextSyncTimer) {
    window.clearTimeout(liveContextSyncTimer);
  }
  liveContextSyncTimer = window.setTimeout(() => {
    liveContextSyncTimer = 0;
    void syncLiveContextState();
  }, 120);
}

async function syncLiveContextState() {
  const ok = await loadContextState({ silent: true, follow: true }).catch(() => false);
  if (ok === FOLLOWED_LIVE_VIDEO) {
    return;
  }
  // A conversation not bound to a video has no messages: its start state.
  if (state.view().bound) updateContextChip();
  else renderInitialState();
}

// A video switch lights up the chip that names the video; the animation fades it back on its own.
function flashContextChip() {
  const chip = els.contextChip;
  chip.classList.remove("is-switched");
  void chip.offsetWidth;
  chip.classList.add("is-switched");
}

async function loadPreviousVideoConversationId() {
  const data = await chrome.storage.session?.get([PREVIOUS_VIDEO_CONVERSATION_KEY]).catch(() => ({}));
  state.dispatch({ type: "PREVIOUS_LOADED", id: String(data?.[PREVIOUS_VIDEO_CONVERSATION_KEY] || "").trim() });
  renderPreviousVideoBar();
}

// state already names the bar's conversation (id); this keeps it for the session and draws the bar collapsed. Writes go
// in call order under the key's own lock (the side panels are its only writers), so two follows in a row leave the
// later one stored.
function setPreviousVideoConversation(id) {
  previousVideoExpanded = false;
  void MdgLimits.locked("mdg-previous-conversation", () => (id ? chrome.storage.session?.set({ [PREVIOUS_VIDEO_CONVERSATION_KEY]: id }) : chrome.storage.session?.remove(PREVIOUS_VIDEO_CONVERSATION_KEY))).catch(() => {});
  renderPreviousVideoBar();
}

function renderPreviousVideoBar() {
  const bar = els.previousVideoBar;
  if (!bar) {
    return;
  }
  const { previousId, saved, id: currentId } = state.view();
  const conversation = previousId ? saved.find((item) => item.id === previousId) : null;
  if (!conversation) {
    previousVideoBarSignature = "";
    bar.hidden = true;
    if (previousId && savedLoaded) {
      void act({ type: "PREVIOUS_DISMISSED" });
    }
    return;
  }
  const isCurrent = conversation.id === currentId;
  const signature = [conversation.id, conversation.updatedAt, conversation.messages.length, previousVideoExpanded, isCurrent].join("|");
  if (signature === previousVideoBarSignature) {
    return;
  }
  previousVideoBarSignature = signature;
  bar.hidden = isCurrent;
  if (isCurrent) {
    return;
  }
  const title = conversation.contextTitle || conversation.title || MdgErrors.TEXT.untitledVideo;
  const kind = conversation.isVideoContext === false ? "网页" : "视频";
  const messagesHtml = previousVideoExpanded
    ? conversation.messages
        .map((message) =>
          message.role === "user"
            ? `<div class="sp-msg sp-msg-user"${MdgCommon.textLang(message.content) ? ' lang="en"' : ""}>${escapeHtml(message.content)}</div>`
            : `<div class="sp-msg sp-msg-assistant"><div class="sp-msg-assistant-body">${renderMarkdown(message.content)}</div></div>`
        )
        .join("")
    : "";
  bar.innerHTML = `
    <div class="sp-prev-head">
      <button type="button" class="sp-prev-toggle" data-action="toggle" aria-expanded="${previousVideoExpanded}" title="${escapeHtml(title)}">
        <span class="sp-prev-label">上一个${kind}：</span>
        <span class="sp-prev-title">${escapeHtml(title)}</span>
        <span class="sp-prev-count">· ${conversation.messages.length} 条消息</span>
        <svg class="sp-prev-chevron" viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg>
      </button>
      <button type="button" class="sp-prev-dismiss" data-action="dismiss" aria-label="关闭上一个${kind}" title="关闭">×</button>
    </div>
    ${previousVideoExpanded ? `
    <div class="sp-prev-body">
      <div class="sp-prev-messages">${messagesHtml}</div>
      <div class="sp-prev-actions">
        <button type="button" class="sp-prev-action" data-action="resume">回到这个对话</button>
        <button type="button" class="sp-prev-action" data-action="open">打开${kind}</button>
      </div>
    </div>` : ""}
  `;
}

function handlePreviousVideoBarClick(event) {
  const action = event.target instanceof Element ? event.target.closest("[data-action]")?.getAttribute("data-action") : "";
  const { previousId, saved } = state.view();
  const conversation = saved.find((item) => item.id === previousId);
  if (!action || !conversation) {
    return;
  }
  if (action === "toggle") {
    previousVideoExpanded = !previousVideoExpanded;
    renderPreviousVideoBar();
  } else if (action === "dismiss") {
    void act({ type: "PREVIOUS_DISMISSED" });
  } else if (action === "resume") {
    previousVideoExpanded = false;
    choices.next();
    void act({ type: "OPEN", id: conversation.id });
  } else if (action === "open") {
    void openPreviousVideoUrl(conversation.contextUrl || conversation.contextRef?.url || "");
  }
}

async function openPreviousVideoUrl(url) {
  const targetUrl = String(url || "").trim();
  const tab = await MdgSites.activeTab().catch(() => null);
  if (!targetUrl || !tab?.id || MdgSites.sameContext(tab.url || "", targetUrl, { live: state.view().live.context })) {
    return;
  }
  await chrome.tabs.update(tab.id, { url: targetUrl }).catch(() => null);
}

const PRESETS_UNREAD = `${MdgErrors.TEXT.settingsReadFailed}，暂时不能修改快捷追问`;
const PRESETS_FULL = `最多 ${MdgSettings.MAX_PRESET_PROMPTS} 条快捷追问，先删掉一条再添加`;
// 添加 is disabled with the reason while the box is empty, holds one already listed, or the list is full (one past the
// limit would be cut when saved); Enter follows the same rule, and the typed text stays.
function presetAddReason() {
  if (settingsReadFailed) return PRESETS_UNREAD;
  const text = String(els.presetInput.value || "").trim();
  if (!text) return "先输入快捷追问";
  if (presetPrompts().includes(text)) return "已有这条快捷追问";
  return presetPrompts().length >= MdgSettings.MAX_PRESET_PROMPTS ? PRESETS_FULL : "";
}
function syncPresetAdd() {
  setDisabledReason(els.presetAddBtn, presetAddReason());
  // The add box itself is gray only when adding is impossible whatever is typed, and says why in its placeholder.
  const closed = settingsReadFailed ? PRESETS_UNREAD : presetPrompts().length >= MdgSettings.MAX_PRESET_PROMPTS ? PRESETS_FULL : "";
  setDisabledReason(els.presetInput, closed);
  els.presetInput.placeholder = closed || "添加快捷追问";
}

async function addPresetPrompt() {
  if (presetAddReason()) {
    return;
  }
  const text = String(els.presetInput.value || "").trim();
  if (!(await editPresetPrompts((list) => (list.includes(text) ? list : [...list, text])))) {
    return;
  }
  els.presetInput.value = "";
  renderPresetPrompts();
  renderFollowups();
}

async function removePresetPrompt(prompt) {
  if (settingsReadFailed) {
    return;
  }
  if (await editPresetPrompts((list) => list.filter((item) => item !== prompt))) {
    renderPresetPrompts();
    renderFollowups();
  }
}

// A row edited in place: its new text takes the old one's place; emptied, the row goes; made equal to another row, the
// two become one (the list has no repeats, as the settings page's). The rows are drawn again either way, so a row
// whose save was refused shows what is stored.
async function renamePresetPrompt(prompt, value) {
  const text = String(value || "").trim();
  if (!settingsReadFailed && text !== prompt) {
    await editPresetPrompts((list) => MdgSettings.normalizeAiPresetPrompts(list.map((item) => (item === prompt ? text : item))));
  }
  renderPresetPrompts();
  renderFollowups();
}

// Edits save one after another, each on the list as stored when its turn comes (the settings page may have changed it
// since this panel read it), under the kind (video or web page) shown at the click: a second × clicked during a save
// removes the prompt it was drawn for, and the first removal stays.
let presetWrites = Promise.resolve();
function editPresetPrompts(change) {
  const key = presetKey();
  const run = presetWrites.then(async () => {
    const resp = await chrome.runtime.sendMessage({ type: "get-settings" }).catch((error) => ({ ok: false, error: error.message }));
    if (!resp?.ok || !resp.settings) {
      showConversationContextNotice(PRESETS_UNREAD, NOTICE_LONG_MS, { error: true });
      return false;
    }
    return persistAiPresetPrompts(key, change(MdgSettings.normalizeAiPresetPrompts(resp.settings[key])));
  });
  presetWrites = run.catch(() => false);
  return run;
}

// save-settings keeps the keys it is not sent. The list changes only once it is saved; a refusal (the sync storage
// full, say) leaves it and the typed text as they were and says why. False then.
async function persistAiPresetPrompts(key, prompts) {
  const resp = await chrome.runtime.sendMessage({ type: "save-settings", settings: { [key]: prompts } }).catch((error) => ({ ok: false, error: error.message }));
  if (!resp?.ok) {
    showConversationContextNotice(`${MdgErrors.TEXT.settingsSaveFailed}：${MdgErrors.text(resp)}`, NOTICE_LONG_MS, { error: true });
    return false;
  }
  aiPrefs[key] = prompts;
  return true;
}

function updateSidepanelLayoutState() {
  const { context, messages, pinned } = state.view();
  const useCompactInput = Boolean(context && context.isVideoContext === false && pageReason(context) && !messages.length && !pinned);
  document.body.classList.toggle("sp-non-video-context", useCompactInput);
  syncSendUi();
}

let refreshingContext = false;
async function refreshContextManually() {
  if (refreshingContext) {
    return;
  }
  refreshingContext = true;
  // 刷新 after 字幕 spins for every forced read (重试 too) and turns red when it failed (until a read succeeds), as the popup's does.
  els.refreshBtn.disabled = true;
  els.refreshBtn.setAttribute("aria-busy", "true");
  try {
    const ok = await loadContextState({ refresh: true });
    if (!ok) els.refreshBtn.classList.add("is-error");
    // A question sent while it read: redrawing the empty state would wipe it and its reply.
    if (ok && !state.view().streaming) {
      const { context, messages } = state.view();
      if (!context || !providers.length || !messages.length) {
        renderInitialState();
      } else {
        renderSuggestions();
      }
    }
  } finally {
    refreshingContext = false;
    els.refreshBtn.disabled = false;
    els.refreshBtn.setAttribute("aria-busy", "false");
  }
}

// A reply in flight goes on into the conversation it was asked in, as when switching video or conversation.
// The new one takes the tab's context; when the tab cannot be read it starts without one (the empty state then shows
// the read error and 重试), never with the video of the conversation that was open.
// A history item or another 新对话 chosen while the tab is read wins: this one then does nothing.
async function startNewConversation() {
  const choice = choices.next();
  await loadContextState({ silent: true });
  if (choice.alive) await act({ type: "NEW" });
}

// The note card leads the conversation and survives every redraw.
function clearMessages() {
  els.messages.replaceChildren(els.note);
}

// The conversation drawn in the messages (its run), null for the empty state: drawn again, it keeps the reader's place.
let drawnRun = null;

function renderConversationMessages() {
  updateSidepanelLayoutState();
  // How far the reader scrolled from the anchored question, kept across the redraw. Before they scroll it is 0, also
  // while the scroll to it is still under way (the first save of a new conversation redraws right after sending).
  const pastAnchor = turnAnchor?.top === null && turnAnchor.node.isConnected ? els.messages.scrollTop - turnAnchorTop() : 0;
  const { run } = state.view();
  const keptTop = drawnRun?.alive ? els.messages.scrollTop : null;
  clearMessages();
  suggestionsNode = null;
  const { messages, nonVideo, unanswered } = state.view();
  if (!messages.length && !unanswered) {
    resetConversationView("");
    return;
  }
  messages.forEach((message) => {
    if (message.role === "user") {
      appendUserMessage(message.content);
      return;
    }
    const node = document.createElement("div");
    node.className = "sp-msg sp-msg-assistant";
    renderAssistantMessage(node, String(message.content || ""), message.reading);
    els.messages.appendChild(node);
  });
  if (unanswered) {
    appendUserMessage(unanswered.prompt);
    const node = document.createElement("div");
    node.className = "sp-msg sp-msg-assistant";
    els.messages.appendChild(node);
    appendReplyEnd(node, { ...unanswered, raw: "", saved: false });
  }
  const failed = nonVideo ? pageReason(state.view().context) : state.view().failed?.text;
  if (failed) {
    showConversationContextError(failed, nonVideo ? null : contextRemedy());
  } else if (!providers.length) {
    showConversationContextError(providersError || MdgErrors.TEXT.aiNone, platformRemedy());
  }
  renderFollowups();
  drawnRun = run;
  // Drawn again in place (another window saved it, a reply ended into it): the question sent here stays where it was,
  // and without one the reader stays where they read. Another conversation opens at its end.
  const question = [...els.messages.querySelectorAll(".sp-msg-user")].pop();
  if (turnAnchor?.run.alive && question) {
    turnAnchor.node = question;
    syncTurnSpacer();
    els.messages.scrollTo({ top: turnAnchorTop() + pastAnchor, behavior: "instant" });
    return;
  }
  turnAnchor = null;
  if (keptTop === null) scrollToBottom();
  else els.messages.scrollTo({ top: keptTop, behavior: "instant" });
}

// Cut by characters, not UTF-16 units, so an emoji is never split in two.
const cutTitle = (text, max) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
};

function buildConversationTitleDisplay(title, maxChars = 22) {
  const value = String(title || "").trim();
  const match = value.match(/^(.*?)(-P\d+)$/i);
  if (!match) {
    return { main: cutTitle(value, maxChars), suffix: "" };
  }

  const suffix = String(match[2] || "").trim();
  const reservedChars = Math.max(suffix.length + 3, 6);
  return { main: cutTitle(String(match[1] || "").trim(), Math.max(maxChars - reservedChars, 8)), suffix };
}

// 2026-10-14 07:30, local time.
function formatConversationTimestamp(value) {
  const date = new Date(Number(value) || Date.now());
  return `${MdgCommon.localDate(date)} ${date.toTimeString().slice(0, 5)}`;
}

// A load that ends on another conversation (the tab followed another video) says nothing: the question was not asked there.
async function ensureCurrentContextForSend() {
  const { run } = state.view();
  if (state.view().pinned) {
    const notice = state.view().resolved ? null : showConversationContextNotice(`正在加载原${sourceKind()}信息…`);
    await loadContextState({ refresh: false, silent: true }).catch(() => null);
    if (!run.alive) return (notice?.remove(), false);
    return hydratePinnedConversationContext({ notice });
  }
  const loadingNotice = state.view().context?.pending ? showConversationContextNotice(MdgErrors.TEXT.videoReading) : null;
  const ok = await loadContextState({ refresh: false, silent: true });
  loadingNotice?.remove();
  if (!run.alive) return false;
  // A placeholder still standing means the subtitles never arrived; never answer from it.
  const context = state.view().context;
  if (!ok || !context || context.pending) {
    resetConversationView(contextErrorHtml(), { retry: contextRetry() });
    return false;
  }
  return true;
}

// Loads the shown conversation's own context (state decides when: resolve effects). A load the conversation was
// switched away from meanwhile does nothing. notice: the 正在加载… line it takes down when done.
async function hydratePinnedConversationContext({ silent = false, notice = null } = {}) {
  const { run, pinned, resolved } = state.view();
  if (resolved) {
    // Like a video page's context at each send: the viewer playing this video answers again (a track picked since).
    const again = await askViewerFrame(pinned.contextRef);
    if (again) state.dispatch({ type: "CONTEXT_RESOLVED", run, payload: again.payload });
    updateContextChip();
    notice?.remove();
    return true;
  }
  const contextRef = pinned?.contextRef || null;
  if (!contextRef) {
    notice?.remove();
    if (!silent) {
      showConversationContextError(`历史对话缺少原${sourceKind()}信息，无法继续。`);
    }
    return false;
  }

  const response = await resolveConversationContext(contextRef).catch((error) => ({
    ok: false,
    error: error?.message || String(error || "")
  }));
  const ok = Boolean(response?.ok && response.payload);
  // Deleted or hidden on B站 (as the 分拣台 and 摘读记录 tell it): no retry will bring it back, and the conversation is
  // only read. Else a send tries again.
  const gone = MdgSites.isBiliVideoGone(response?.code);
  const failure = ok ? {} : { code: response?.code, text: silent ? "" : gone ? VIDEO_GONE : `读取原${sourceKind()}失败：${MdgErrors.text(response)}` };
  const [result] = state.dispatch({ type: "CONTEXT_RESOLVED", run, payload: ok ? response.payload : null, ...failure });
  notice?.remove();
  if (!result) {
    return false;
  }
  updateContextChip();
  syncSendUi();
  if (ok) {
    return true;
  }
  // Nothing is loading any more: the error below is the state.
  if (result.wasPending) {
    suggestionsNode?.replaceChildren();
  }
  if (!silent) {
    showConversationContextError(failure.text, contextRemedy());
  }
  return false;
}

// What helps the shown conversation whose video failed to load (by its code; nothing when gone): a site read only
// from its page (YouTube) needs that page open, so 打开视频 opens it in this tab as the chip does; any other gets 重试
// (B站限流, the network). Either reads it again, and takes the error down once it loads.
function contextRemedy() {
  const { failed, pinned } = state.view();
  if (!MdgErrors.remedies(failed.code).includes("retry")) return null;
  const { contextRef } = pinned;
  const again = async () => {
    if (await hydratePinnedConversationContext()) removeCenteredState();
  };
  if (MdgSites.SITES[MdgSites.contextRef(contextRef).site]?.pageOnly) {
    return { label: `打开${sourceKind()}`, run: async () => (await openCurrentContextUrl(), again()) };
  }
  return { label: MdgErrors.LABEL.retry, run: again };
}

// 分拣台's viewer frame that last asked for AI 总结: { tabId, frameId, videoId }. Its content script answers for its
// video like a video page does (the track picked in its 专注模式 included); once it is closed or plays another video or part,
// the conversation's video is read like a closed video page's. A newer frame set while one is asked (viewerFrames)
// is not forgotten for the older one's failure.
let viewerFrame = null;
const viewerFrames = MdgCommon.latest();
function setViewerFrame(frame) {
  viewerFrames.next();
  viewerFrame = frame;
}

async function askViewerFrame(contextRef) {
  const frame = viewerFrame;
  const run = viewerFrames.current;
  if (!frame || frame.videoId !== String(contextRef?.videoId || "")) return null;
  if ((await MdgSites.activeTab().catch(() => null))?.id !== frame.tabId) return null;
  const resp = await chrome.runtime.sendMessage({ type: "ai-sidepanel-get-state", tabId: frame.tabId, frameId: frame.frameId, videoId: frame.videoId }).catch(() => null);
  // The frame answers for the part it plays; after it moved on to the next part it no longer plays this one.
  if (resp?.ok && resp.payload && buildConversationContextRef(resp.payload).pageIndex === buildConversationContextRef(contextRef).pageIndex) return resp;
  if (run.alive) setViewerFrame(null);
  return null;
}

async function resolveConversationContext(contextRef) {
  const fromViewer = await askViewerFrame(contextRef);
  if (fromViewer) return fromViewer;
  return chrome.runtime.sendMessage({ type: "ai-sidepanel-resolve-context", contextRef });
}

// prompt: a 快捷追问 or 重试 sends it without touching the input box; without it the box's text is sent and cleared.
// The question shows at once at the top and its reply's cursor under it (the turn is loading: a passive redraw of the
// conversation meanwhile is skipped, another window's save drawn after it); replaces (重试's failed turn) and the empty
// state are hidden meanwhile. onStart runs once the question is surely sent (重试 takes the failed turn away only then).
// Not sent (the video did not load, the conversation changed), the question goes and what it hid comes back.
async function sendMessage(prompt, { onStart = null, replaces = [], summary = false } = {}) {
  const typed = prompt === undefined;
  const questionText = String(typed ? els.input.value : prompt).trim();
  const origin = pageWatch;
  const selected = !summary && !replaces.length ? pageSelection : "";
  const text = selected ? `${questionText}\n\n选中内容：\n${selected}` : questionText;
  // One turn at a time: a second Enter or chip click while the question's context loads, or while a reply runs, does nothing.
  if (!questionText || state.view().turn !== "idle" || readOnlyReason()) {
    return;
  }
  hidePresetPopover();
  hideHistoryPopover();

  const providerId = els.modelSelect.value;
  // No enabled platform: keep the conversation and the typed text, and offer 去设置, opened only on its click (as every
  // other entry does).
  if (!providerId) {
    showConversationContextNotice(MdgErrors.TEXT.aiNone, 0, { error: true, action: { label: MdgErrors.LABEL.toSettings, run: () => chrome.runtime.openOptionsPage() } });
    return;
  }

  // The typed question leaves the box now: what is typed while the context loads is the next one. Not sent, it comes
  // back into an empty box, or into its own conversation's draft when another one shows now; a saved conversation
  // deleted meanwhile keeps no draft.
  const { run, draftKey, id } = state.view();
  const unsent = () => {
    if (typed && !run.alive && state.view().draftKey !== draftKey) {
      if (id && !state.view().saved.some((c) => c.id === id)) return;
      if (!drafts.get(draftKey)) drafts.set(draftKey, questionText);
    } else if (typed && !els.input.value.trim()) {
      setInput(questionText);
    }
  };
  if (typed) {
    setInput("");
  }
  const hidden = [suggestionsNode, ...els.messages.querySelectorAll(".sp-center-error"), ...replaces].filter((node) => node && !node.hidden);
  for (const node of hidden) node.hidden = true;
  const question = appendUserMessage(text);
  turnAnchor = { run, node: question, top: -Infinity };
  const reply = appendAssistantPlaceholder();
  state.dispatch({ type: "QUESTION", prompt: text });
  let hasContext = false;
  try {
    hasContext = await ensureCurrentContextForSend();
  } catch (error) {
    // A load or a save that failed: the question goes back, the turn ends (below), the next send is not blocked.
    console.error(error);
  }
  // Another conversation now (the tab moved to another video, another was opened) ended the turn: the question was
  // not asked there. Nor when the tab left the video while the context loaded, or a saved video no longer resolves to one.
  const here = run.alive && hasContext && state.view().turn === "loading";
  const context = state.view().context;
  const blocked = here && context.isVideoContext === false ? pageReason(context) : "";
  if (!here || blocked || (selected && (origin !== pageWatch || origin?.url !== context?.url))) {
    if (run.alive) state.dispatch({ type: "UNSENT" });
    question.remove();
    reply.remove();
    if (turnAnchor?.node === question) turnAnchor = null;
    for (const node of hidden) node.hidden = false;
    unsent();
    if (blocked) showConversationContextError(blocked);
    if (redrawAfterStream && run.alive) {
      redrawAfterStream = false;
      renderConversationMessages();
    }
    return;
  }

  if (selected && selected === pageSelection) setPageSelection("");
  onStart?.();
  els.messages.querySelectorAll(".sp-msg-retry").forEach((button) => button.remove());
  suggestionsNode?.remove();
  suggestionsNode = null;
  removeCenteredState();

  const stream = {
    port: chrome.runtime.connect({ name: MdgCommon.CHAT_PORT }),
    node: reply,
    prompt: text,
    raw: "",
    notice: "",
    frame: 0
  };
  activeStream = stream;
  // The reply belongs to the conversation and the context it is asked in (state keeps both until it ends).
  state.dispatch({ type: "ASKED" });
  syncSendUi();
  startStreamSlowNoticeTimer();
  bindStreamPort(stream);

  // reply: where the answer belongs, so the background finishes it by itself should this panel close (gap 2).
  stream.port.postMessage({
    action: "chat",
    providerId,
    context: {
      ...context,
      ...(isPage(context) && { pageSelection: selected, pageSummary: summary, pageQuestion: questionText }),
      aiSystemPrompt: systemPromptFor(context)
    },
    prompt: text,
    history: state.view().messages,
    reply: state.view().turnReply
  });
}

// What the port says about a reply, into its stream. No message follows closeStream's disconnect (Chrome dispatches
// none to a disconnected port), so nothing here checks for one. A reply that left for its saved conversation says
// nothing about the one asked here now.
function bindStreamPort(stream) {
  stream.port.onMessage.addListener((msg) => {
    if (!msg) {
      return;
    }
    if (msg.type === "token") {
      if (stream === activeStream) void act({ type: "TOKEN" });
      stream.raw += String(msg.data || "");
      scheduleStreamRender(stream);
    } else if (msg.type === "reading") {
      stream.reading = msg.reading;
    } else if (msg.type === "notice") {
      stream.notice = String(msg.text || "");
    } else if (msg.type === "done") {
      endStream(stream);
    } else if (msg.type === "stopped") {
      endStream(stream, { stopped: msg.reason || MdgErrors.TEXT.aiStopped });
    } else if (msg.type === "error") {
      endStream(stream, { error: MdgErrors.text(msg), code: msg.code });
    }
  });
  // Only the background end can trigger this: the extension reloaded or the service worker died mid-reply.
  stream.port.onDisconnect.addListener(() => endStream(stream, { error: "连接中断：扩展可能已重新加载，可重试" }));
}

function appendUserMessage(text) {
  const node = document.createElement("div");
  node.className = "sp-msg sp-msg-user";
  node.textContent = text;
  setLang(node, text);
  els.messages.appendChild(node);
  return node;
}

function appendAssistantPlaceholder() {
  const node = document.createElement("div");
  node.className = "sp-msg sp-msg-assistant";
  const cursor = document.createElement("span");
  cursor.className = "sp-msg-cursor";
  node.appendChild(cursor);
  els.messages.appendChild(node);
  syncTurnSpacer();
  return node;
}

// Rendering the whole markdown per token is quadratic in the reply length, so render at most once per frame.
function scheduleStreamRender(stream) {
  if (stream.frame) {
    return;
  }
  stream.frame = window.requestAnimationFrame(() => {
    stream.frame = 0;
    stream.node.innerHTML = renderMarkdown(stream.raw) + '<span class="sp-msg-cursor"></span>';
    // As the finished answer (renderAssistantMessage): the times are buttons already, so they do not change width at the end.
    if (!state.view().nonVideo) linkifyAssistantTimestamps(stream.node);
  });
}

function closeStream(stream) {
  window.cancelAnimationFrame(stream.frame);
  stream.frame = 0;
  try {
    stream.port.disconnect();
  } catch {}
}

// A reply that left its conversation ended: state puts it after its question, also in the shown conversation when
// the user reopened it meanwhile.
async function finishDetachedStream({ conversationId, promptIndex, prompt, raw, reading, attached }) {
  const effects = await act({ type: "REPLY_FINISHED", conversationId, promptIndex, prompt, raw, reading, external: Boolean(attached) });
  if (effects.length && conversationId === state.view().id) {
    redrawConversation();
  }
}

function redrawConversation() {
  const { streaming, loading } = state.view();
  if (streaming || loading) redrawAfterStream = true;
  else renderConversationMessages();
}

// Every way a reply ends lands here. A partial answer is kept and saved, also when the stream fails.
function endStream(stream, { stopped = "", error = "", code = "" } = {}) {
  closeStream(stream);
  if (stream !== activeStream) {
    if (detachedStreams.get(stream.conversationId) === stream) {
      detachedStreams.delete(stream.conversationId);
      void finishDetachedStream(stream);
    }
    return;
  }
  activeStream = null;
  clearStreamRuntimeState();
  const { node, raw, prompt, notice } = stream;
  const saved = Boolean(raw.trim());
  const failed = !saved && Boolean(stopped || error);
  // An unanswered failure is not saved, so state keeps it for every redraw (去设置 and a focus change redraw). A reply
  // attached from the background is written by it: the stored list then brings the whole answer (SAVED_CHANGED).
  void act({ type: "STREAM_ENDED", raw, reading: stream.reading, failure: failed ? { stopped, notice, error, code } : null, external: Boolean(stream.attached) });
  if (failed) {
    node.innerHTML = "";
  } else if (stream.attached && !saved) {
    node.remove();
  } else {
    renderAssistantMessage(node, raw, stream.reading);
  }
  if (node.isConnected) appendReplyEnd(node, { prompt, raw, stopped, notice, error, code, saved });
  syncSendUi();
  if (redrawAfterStream) {
    redrawAfterStream = false;
    renderConversationMessages();
  }
  // Back to the question box, unless the reader is typing elsewhere meanwhile (the note, a 快捷追问 being added).
  if (!document.activeElement?.matches("input, textarea, select, [contenteditable]")) els.input.focus();
}

// How a reply ended, under it: 已停止生成, the background's notice, the error with its buttons.
function appendReplyEnd(node, { prompt, raw, stopped, notice, error, code, saved }) {
  [stopped, notice].filter(Boolean).forEach((text) => {
    const note = document.createElement("div");
    note.className = "sp-msg-stopped";
    note.textContent = text;
    node.appendChild(note);
  });
  if (error) {
    appendStreamError({ node, prompt, raw }, error, saved, code);
  }
}

function appendStreamError({ node, prompt, raw }, error, saved, code = "") {
  const err = document.createElement("div");
  err.className = "sp-msg-error";
  err.textContent = `错误：${error}`;
  // The error comes before the reply's button row, and its buttons lead that row: 复制 Markdown (of an answer cut
  // short) is last. A reply that failed before its first word has no row yet.
  const actions = node.querySelector(".sp-msg-actions") || node.appendChild(Object.assign(document.createElement("div"), { className: "sp-msg-actions" }));
  actions.before(err);
  const copy = actions.firstChild;
  const add = (button) => actions.insertBefore(button, copy);
  // Only the background's own AI_ACCESS (grantOrigin checks the code): words an AI platform returns must not choose
  // which origin is asked for.
  const fix = MdgErrors.remedies(code);
  const access = MdgErrors.grantOrigin(error, code);
  if (access) {
    const grant = document.createElement("button");
    grant.type = "button";
    grant.className = "sp-chip sp-grant-btn";
    grant.textContent = MdgErrors.LABEL.grant;
    grant.addEventListener("click", async () => {
      if (await access.request()) {
        err.textContent = MdgErrors.TEXT.granted;
        grant.remove();
      }
    });
    add(grant);
  }
  // The AI platform errors 分拣台 stops on (MdgErrors.CODES): 去设置 comes before 重试.
  if (fix.includes("settings")) {
    const settings = document.createElement("button");
    settings.type = "button";
    settings.className = "sp-chip sp-grant-btn";
    settings.textContent = MdgErrors.LABEL.toSettings;
    settings.addEventListener("click", () => chrome.runtime.openOptionsPage());
    add(settings);
  }
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "sp-chip sp-grant-btn sp-msg-retry";
  retry.innerHTML = `${AI_SPARK}${MdgErrors.LABEL.retry}`;
  // The retry replaces the failed turn instead of repeating the question below it.
  // Only once the resend starts: one that stops before (the video no longer loads) keeps the failed turn. Only the
  // latest turn has one: a newer turn takes the older ones away (sendMessage), as a redraw does.
  retry.addEventListener("click", () => {
    if (state.view().turn !== "idle") return;
    const question = node.previousElementSibling?.classList.contains("sp-msg-user") ? node.previousElementSibling : null;
    const turn = [question, node].filter(Boolean);
    void sendMessage(prompt, {
      replaces: turn,
      onStart: () => {
        state.dispatch({ type: "RETRY", prompt, raw, saved });
        for (const item of turn) item.remove();
      }
    });
  });
  add(retry);
}

// Up while the reply still waits for its first word (the answering effect takes it down).
function startStreamSlowNoticeTimer() {
  clearStreamRuntimeState();
  streamSlowNoticeTimer = window.setTimeout(() => {
    if (state.view().turn !== "waiting") {
      return;
    }
    streamSlowNotice = showConversationContextNotice("AI 平台响应较慢，仍在等待…");
  }, STREAM_SLOW_NOTICE_MS);
}

function clearStreamRuntimeState() {
  if (streamSlowNoticeTimer) {
    window.clearTimeout(streamSlowNoticeTimer);
    streamSlowNoticeTimer = 0;
  }
  streamSlowNotice?.remove();
  streamSlowNotice = null;
}

function renderAssistantMessage(node, raw, reading) {
  node.innerHTML = "";
  const cleanedRaw = stripThinkBlocks(raw);
  const pasteReadyRaw = normalizeMarkdownForSectionPaste(cleanedRaw);

  const content = document.createElement("div");
  content.className = "sp-msg-assistant-body";
  content.innerHTML = renderMarkdown(cleanedRaw);
  // A web page has no time to jump to.
  if (!state.view().nonVideo) linkifyAssistantTimestamps(content);
  else if (reading) renderPageEvidence(content, reading);
  node.appendChild(content);

  const actions = document.createElement("div");
  actions.className = "sp-msg-actions";
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "sp-msg-copy-btn";
  copyBtn.setAttribute("aria-label", "复制这条回复的 Markdown");
  copyBtn.setAttribute("title", "复制这条回复的 Markdown");
  copyBtn.innerHTML = `
    <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
      <rect x="9" y="9" width="10" height="10" rx="2"></rect>
      <path d="M7 15H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1"></path>
    </svg><span>${MdgErrors.LABEL.copyMd}</span>
  `;
  copyBtn.addEventListener("click", () => void copyMarkdown(pasteReadyRaw, copyBtn));
  actions.appendChild(copyBtn);

  node.appendChild(actions);
}

// 复制 Markdown, 下载 .md and 写入 Obsidian (kind copy / download / write) of the conversation on screen, through
// MdgNoteActions: the note 写入 Obsidian writes, asked about the same way when its page is not open. The request is
// built once, before any await; another conversation shown during a dialog stops it, and the notice says so.
// Resolves MdgNoteActions.run's result; nothing is shown here.
const NOTE_SWITCHED = { copy: MdgErrors.TEXT.convSwitchedCopy, download: MdgErrors.TEXT.convSwitchedDownload, write: MdgErrors.TEXT.obsidianConvSwitched };
function runNoteAction(kind) {
  const { run } = state.view();
  const request = currentNoteRequest();
  return MdgNoteActions.run(kind, { request: () => request, isStale: () => (run.alive ? "" : NOTE_SWITCHED[kind]) });
}

// What the three export buttons send: the conversation on screen, and its page's note when this panel has it (a web
// page read here, the active tab showing this video). Taken from the view before any await.
async function currentNoteRequest() {
  const { resolved, context: shown, pinned, messages } = state.view();
  const context = resolved || shown || pinned?.contextRef || {};
  const conversation = { messages: messages.slice() };
  const ref = buildConversationContextRef(context);
  const page = await pageNote(context, buildConversationTurns(conversation.messages));
  return { ref, conversation, page: page ? { markdown: page.content } : await openPageNote(ref) };
}

// ---- auto-sync: after a manual save bound the video to its note, every finished answer updates the section ----
const AUTO_SYNC_DEBOUNCE_MS = 1500;
const autoSyncTimers = new Map();

function scheduleAutoSync(conversationId) {
  if (!conversationId) {
    return;
  }
  window.clearTimeout(autoSyncTimers.get(conversationId));
  autoSyncTimers.set(
    conversationId,
    window.setTimeout(() => {
      autoSyncTimers.delete(conversationId);
      void autoSyncConversation(conversationId);
    }, AUTO_SYNC_DEBOUNCE_MS)
  );
}

// The status line belongs to the conversation on screen: a sync of another one (left mid-reply, or shown before the
// answer came) says nothing here.
async function autoSyncConversation(conversationId) {
  const conversation = state.view().saved.find((item) => item.id === conversationId);
  if (!conversation?.contextRef) {
    return;
  }
  try {
    const resp = await chrome.runtime.sendMessage({ type: "sync-video-note-ai", ref: conversation.contextRef, conversation: { messages: conversation.messages } });
    if (state.view().id !== conversationId) return;
    if (!resp?.ok) {
      throw MdgErrors.fromResp(resp, MdgErrors.TEXT.obsidianWriteFailed);
    }
    // Nothing to sync (the video has no note): an earlier failure or gone note no longer holds.
    if (!resp.path) {
      hideSyncStatus();
      return;
    }
    // The background's words: the note updated (hides after a while) or gone (stays).
    showSyncStatus(resp.text, resp.exists ? { autoHideMs: NOTICE_MS } : {});
  } catch (error) {
    // Not set up or a wrong key: 去设置 before 重试; a closed Obsidian gets 重试 only.
    const settings = error?.action === "settings" ? () => chrome.runtime.openOptionsPage() : null;
    showSyncStatus(`${MdgErrors.TEXT.obsidianFailed}：${MdgErrors.messageOf(error)}`, { retry: () => autoSyncConversation(conversationId), settings, error: true });
  }
}

// An export's result in the notice: done or cancelled briefly, a write's path longer; a failure red, and when not set up
// or a wrong key with 去设置, staying until the next notice (a closed Obsidian gets the red line only). A copy or
// download that was done says so on button instead (MdgFlash).
function showNoteResult(r, doneMs = NOTICE_SHORT_MS, button = null) {
  if (r.flash && MdgFlash.show(button, r.flash, r.text)) return;
  if (r.ok) return showConversationContextNotice(r.text, r.done ? doneMs : NOTICE_SHORT_MS);
  const settings = r.remedies.includes("settings") ? { label: MdgErrors.LABEL.toSettings, run: () => chrome.runtime.openOptionsPage() } : null;
  showConversationContextNotice(r.text, settings ? 0 : NOTICE_LONG_MS, { error: true, action: settings });
}

let syncStatusTimer = 0;
function showSyncStatus(text, { autoHideMs = 0, retry = null, settings = null, error = false } = {}) {
  if (!els.syncStatus) {
    return;
  }
  window.clearTimeout(syncStatusTimer);
  els.syncStatus.classList.toggle("is-error", error);
  els.syncStatus.querySelector("span").textContent = text;
  for (const [act, run] of [["settings", settings], ["retry", retry]]) {
    const button = els.syncStatus.querySelector(`button[data-act="${act}"]`);
    button.hidden = !run;
    button.onclick = run ? () => { els.syncStatus.hidden = true; void run(); } : null;
  }
  els.syncStatus.hidden = false;
  if (autoHideMs > 0) {
    syncStatusTimer = window.setTimeout(() => {
      els.syncStatus.hidden = true;
    }, autoHideMs);
  }
}

function hideSyncStatus() {
  window.clearTimeout(syncStatusTimer);
  if (els.syncStatus) els.syncStatus.hidden = true;
}

// With no conversation the menu's items are disabled (syncExportButtons); what can fail is building the note.
// The menu closes on the click, so 导出对话, the button left in sight, says 已复制 / 已下载.
async function downloadCurrentConversation() {
  showNoteResult(await runNoteAction("download"), NOTICE_SHORT_MS, els.exportBtn);
}

async function copyCurrentConversationMarkdown() {
  showNoteResult(await runNoteAction("copy"), NOTICE_SHORT_MS, els.exportBtn);
}

// A reply's own 复制 Markdown: 已复制 on it, or the failure in red, as the export menu's.
async function copyMarkdown(text, button) {
  showNoteResult(await MdgNoteActions.run("copy", { note: { markdown: text } }), NOTICE_SHORT_MS, button);
}

// The background (write-video-note) decides where the conversation goes: the video note's AI 问答 section, a note it
// builds, or the conversation's own note. This page sends the conversation, and the open video page's note when the
// tab shows this video, and asks before an existing note is touched.
async function saveCurrentConversationToObsidian() {
  const { messages } = state.view();
  // Its button is disabled without a conversation and during a write (syncExportButtons).
  if (obsidianWriting || !buildConversationTurns(messages).length) return;
  obsidianWriting = true;
  syncExportButtons();
  showConversationContextNotice(MdgErrors.TEXT.obsidianWriting);
  try {
    const r = await runNoteAction("write");
    showNoteResult(r, NOTICE_LONG_MS);
    // The note exists now: an auto-sync's gone note or failure no longer holds.
    if (r.done) hideSyncStatus();
  } finally {
    obsidianWriting = false;
    syncExportButtons();
  }
}

// A web page read in this conversation (pageAccess ready): its note, the one 写入 Obsidian writes. null for a video or
// a page without its main text, which get the conversation's own note.
async function pageNote(context, turns) {
  if (context?.isVideoContext !== false || context.pageAccess !== "ready") return null;
  const resp = await chrome.runtime.sendMessage({ type: "get-settings" }).catch(() => null);
  const settings = resp?.ok && resp.settings ? resp.settings : MdgSettings.DEFAULTS;
  return MdgNote.buildPageNoteFile(context, settings, turns, await chrome.storage.local.get(MdgNote.triageExtrasKeys({ url: context.url })));
}

// The note the popup's 写入 Obsidian would write, when the active tab shows this video; settled like the popup's read.
async function openPageNote(ref) {
  const tab = await MdgSites.activeTab();
  const { live } = state.view();
  if (!ref.videoId || !tab?.id || !live.context || !MdgSites.sameContext(live.tabUrl, ref, { live: live.context })) {
    return undefined;
  }
  const resp = await sendMessageToActiveTab(tab.id, { type: "popup-refresh" }, { retries: 1 }).catch(() => null);
  const page = resp?.ok ? resp.payload : null;
  return page?.markdown && MdgSites.sameContext(page.url, ref) ? { markdown: page.markdown, cover: page.cover, warning: page.noteWarning } : undefined;
}

function linkifyAssistantTimestamps(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) {
    const current = walker.currentNode;
    const parent = current.parentElement;
    if (!parent || parent.closest("a, code, pre, button")) {
      continue;
    }
    TIMESTAMP_PATTERN.lastIndex = 0;
    if (!TIMESTAMP_PATTERN.test(current.textContent || "")) {
      continue;
    }
    textNodes.push(current);
  }

  textNodes.forEach((node) => {
    const text = node.textContent || "";
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    TIMESTAMP_PATTERN.lastIndex = 0;
    let match;
    while ((match = TIMESTAMP_PATTERN.exec(text))) {
      if (match.index > lastIndex) {
        fragment.append(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      const timestamp = match[0];
      const seconds = MdgCommon.parseTimestamp(timestamp);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sp-timestamp-link";
      button.textContent = timestamp;
      button.setAttribute("title", `跳转到 ${timestamp}`);
      button.addEventListener("click", () => {
        void jumpToAssistantTimestamp(seconds, timestamp);
      });
      fragment.append(button);
      lastIndex = match.index + timestamp.length;
    }
    if (lastIndex < text.length) {
      fragment.append(document.createTextNode(text.slice(lastIndex)));
    }
    node.replaceWith(fragment);
  });
}

// A streaming frame redraws the answer, so a press on a time can end on the button that replaced it, and no click
// fires: the release on a time of the same text jumps then.
let pressedTime = null;
els.messages.addEventListener("pointerdown", (event) => {
  pressedTime = event.target.closest?.(".sp-timestamp-link") || null;
});
els.messages.addEventListener("pointerup", (event) => {
  const released = event.target.closest?.(".sp-timestamp-link");
  if (released && pressedTime && !pressedTime.isConnected && released.textContent === pressedTime.textContent) {
    void jumpToAssistantTimestamp(MdgCommon.parseTimestamp(released.textContent), released.textContent);
  }
  pressedTime = null;
});

// A newer click takes over: an older jump still loading the page neither seeks nor says anything.
const jumps = MdgCommon.latest();
async function jumpToAssistantTimestamp(seconds, label) {
  const run = jumps.next();
  const safeSeconds = Math.max(0, Number(seconds || 0) || 0);
  const { context, pinned } = state.view();
  const targetUrl = String(context?.url || pinned?.contextUrl || "").trim();
  if (!targetUrl) {
    showConversationContextNotice("没有可跳转的视频", NOTICE_SHORT_MS);
    return;
  }

  const tab = await MdgSites.activeTab().catch(() => null);
  if (!tab?.id) {
    showConversationContextNotice(MdgErrors.TEXT.noTab, NOTICE_SHORT_MS, { error: true });
    return;
  }

  // Up while the video page loads (up to 15 秒), not for a fixed time.
  const busy = showConversationContextNotice(`正在跳转到 ${label}…`);

  // 分拣台 is an extension page: only its viewer frame playing this video seeks, and the tab stays put.
  const inTriage = String(tab.url || "").startsWith(chrome.runtime.getURL("triage/"));
  try {
    if (!inTriage && !MdgSites.sameContext(tab.url || "", targetUrl, { live: state.view().live.context })) {
      await run.step(chrome.tabs.update(tab.id, { url: targetUrl }));
      await run.step(MdgSites.waitTabLoaded(tab.id));
    }
    const response = await run.step(sendMessageToActiveTab(tab.id, {
      type: "sidepanel-seek-video-time",
      seconds: safeSeconds,
      videoId: inTriage ? MdgSites.parseRef(targetUrl)?.id || "" : ""
    }, inTriage ? { retries: 1 } : { inject: true }));
    if (!response?.ok) {
      throw MdgErrors.fromResp(response, MdgErrors.TEXT.reloadRetry);
    }
    busy.remove();
  } catch (error) {
    if (MdgCommon.isStale(error)) return;
    showConversationContextNotice(inTriage ? "先在分拣台里播放这个视频，再点时间" : `时间跳转失败：${MdgErrors.messageOf(error)}`, NOTICE_MS, { error: true });
  }
}

// inject: a video page without the script gets it, as in the popup (MdgErrors.tabMessage).
async function sendMessageToActiveTab(tabId, message, { retries = 12, inject = false } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      return await MdgErrors.tabMessage(tabId, message, { inject });
    } catch (error) {
      lastError = error;
      await MdgCommon.sleep(220);
    }
  }
  throw MdgErrors.pageSilent(lastError);
}

function removeCenteredState() {
  els.messages.querySelectorAll(".sp-center-error").forEach((node) => node.remove());
}

// remedy: { label, run }, a button under the text (重试, 打开视频).
function showConversationContextError(message, remedy = null) {
  if (!String(message || "").trim()) {
    return;
  }
  removeConversationContextNotice();
  removeCenteredState();
  emptyStateShown = "";
  const stateNode = document.createElement("div");
  stateNode.className = "sp-center-error";
  stateNode.textContent = String(message);
  if (remedy) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "sp-chip sp-grant-btn", textContent: remedy.label });
    button.addEventListener("click", () => void remedy.run());
    stateNode.append(document.createElement("br"), button);
  }
  els.messages.appendChild(stateNode);
  scrollToBottom();
}

// One notice line: a new one takes its place. error: a failure the user must handle (red). Returns the notice, so a
// 正在… flow takes down its own when done, never one shown since.
// action: { label, run }, a chip after the text (去设置).
function showConversationContextNotice(message, autoHideMs = 0, { error = false, action = null } = {}) {
  removeConversationContextNotice();
  const notice = document.createElement("div");
  notice.className = "sp-context-notice";
  const body = document.createElement("div");
  body.className = "sp-context-notice-body";
  body.classList.toggle("is-error", error);
  body.textContent = String(message || "").trim();
  // Notices that stay up are the 正在… ones; they get the shared spinner.
  body.setAttribute("aria-busy", String(!(autoHideMs > 0) && !action));
  if (action) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "sp-chip sp-grant-btn", textContent: action.label, onclick: action.run });
    body.append(" ", button);
  }
  notice.append(body);
  els.messages.prepend(notice);
  if (autoHideMs > 0) {
    window.setTimeout(() => notice.remove(), autoHideMs);
  }
  return notice;
}

function removeConversationContextNotice() {
  els.messages.querySelectorAll(".sp-context-notice").forEach((node) => node.remove());
}

// Instant: a redraw starts from the top, and the smooth scrolling sidepanel.css sets would run down the whole conversation.
function scrollToBottom() {
  els.messages.scrollTo({ top: els.messages.scrollHeight, behavior: "instant" });
}

// Where the panel scrolls to put the anchored question at its top. A question taller than a third of the panel shows
// only its last third, so the reply still starts in view.
function turnAnchorTop() {
  const { node } = turnAnchor;
  const top = offsetInMessages(node) - parseFloat(getComputedStyle(els.messages).paddingTop);
  return top + Math.max(0, node.offsetHeight - els.messages.clientHeight / 3);
}

// A node's top in the scrolled content of the messages box.
function offsetInMessages(node) {
  return node.getBoundingClientRect().top - els.messages.getBoundingClientRect().top + els.messages.scrollTop;
}

// Room after the reply, enough to scroll the anchored question to the top, and no more.
function syncTurnSpacer() {
  if (!turnAnchor?.node?.isConnected) {
    turnSpacer.remove();
    return;
  }
  if (els.messages.lastElementChild !== turnSpacer) {
    els.messages.append(turnSpacer);
  }
  const top = turnAnchorTop();
  // Where the content ends is where the spacer starts: scrollHeight never goes below the box's height.
  const content = offsetInMessages(turnSpacer) + parseFloat(getComputedStyle(els.messages).paddingBottom);
  turnSpacer.style.height = `${Math.max(0, Math.ceil(top + els.messages.clientHeight - content))}px`;
  if (turnAnchor.top !== null && Math.abs(top - turnAnchor.top) > 1) {
    turnAnchor.top = top;
    els.messages.scrollTop = top;
  }
}

