// Each function runs alone in the tab's isolated world (scripting.executeScript).
globalThis.MdgPageAnchor = Object.freeze({
  locate: function (url, text, heading = false) {
    const compact = (s) => s.replace(/[\s\u200b]+/g, "");
    const needle = compact(text);
    if (!needle || !document.body || location.href.split("#")[0] !== url || !CSS.highlights) return false;

    // Keep the DOM offsets only per text node. A changed or ambiguous passage must not point at a guess.
    let root = document.body;
    if (heading) {
      const matches = [...root.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter((h) => compact(h.innerText) === needle);
      if (matches.length !== 1) return false;
      root = matches[0];
    }
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let body = "";
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const part = compact(n.data);
      if (!part || n.parentElement.closest("script,style,noscript,textarea,select,[hidden],[contenteditable]")) continue;
      nodes.push({ node: n, start: body.length });
      body += part;
    }
    const at = body.indexOf(needle);
    if (at < 0 || body.lastIndexOf(needle) !== at) return false;
    function point(index, after) {
      const { node, start } = nodes.findLast((n) => n.start <= index);
      let offset = 0;
      for (let i = start; i <= index; i++) {
        while (/[\s\u200b]/.test(node.data[offset])) offset++;
        if (i < index) offset++;
      }
      return [node, offset + after];
    }
    const range = document.createRange();
    range.setStart(...point(at, 0));
    range.setEnd(...point(at + needle.length - 1, 1));
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height || compact(range.toString()) !== needle) return false;

    const key = "mdg-page-passage";
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("::highlight(mdg-page-passage){background:#ffecae;color:#18191c}");
    const mark = new Highlight(range);
    document.adoptedStyleSheets.push(sheet);
    CSS.highlights.set(key, mark);
    range.startContainer.parentElement.scrollIntoView({ block: "center", behavior: "instant" });
    const first = range.getClientRects()[0];
    if (first.top < 0 || first.top >= innerHeight) scrollBy({ top: first.top - innerHeight / 3, behavior: "instant" });
    setTimeout(() => {
      if (CSS.highlights.get(key) === mark) CSS.highlights.delete(key);
      const index = document.adoptedStyleSheets.indexOf(sheet);
      if (index !== -1) document.adoptedStyleSheets.splice(index, 1);
    }, 4500);
    return true;
  },

  watch: function (url, token) {
    if (!token || location.href.split("#")[0] !== url) return false;
    globalThis.mdgPageWatch?.stop();
    const controller = new AbortController();
    function stop() {
      controller.abort();
      if (globalThis.mdgPageWatch?.token === token) delete globalThis.mdgPageWatch;
    }
    globalThis.mdgPageWatch = { token, stop };

    const fields = "input,textarea,select,[contenteditable],[role=textbox]";
    function capture(event) {
      if (!event.isTrusted || document.hidden) return;
      if (location.href.split("#")[0] !== url) return stop();
      if (event.type === "keyup" && !(event.shiftKey || ((event.ctrlKey || event.metaKey) && event.key === "a"))) return;
      if (event.target.closest?.(fields) || document.activeElement?.closest(fields)) return;
      const selection = getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!document.body?.contains(range.commonAncestorContainer)) return;
      const root = range.commonAncestorContainer;
      const element = root.nodeType === Node.ELEMENT_NODE ? root : root.parentElement;
      if (element.isContentEditable || element.closest(fields)) return;
      for (const field of element.querySelectorAll(fields)) if (range.intersectsNode(field)) return;
      const text = selection.toString().trim().slice(0, 4000);
      if (!text) return;
      if (!chrome.runtime?.id) return stop();
      chrome.runtime.sendMessage({ type: "page-selection", token, text }).catch(stop);
    }
    for (const type of ["pointerup", "keyup"]) document.addEventListener(type, capture, { capture: true, signal: controller.signal });
    return true;
  },

  unwatch: function (token) {
    if (globalThis.mdgPageWatch?.token === token) globalThis.mdgPageWatch.stop();
  }
});
