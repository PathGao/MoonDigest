(() => {
  const plain = (markdown) => markdown
    .replace(/!?\[([^\[\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/^(?:#{1,6}|>|[-+*]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ").trim();

  // Keep a paragraph together. Split unusually long blocks (including pages without blank lines)
  // so one block cannot use the entire budget or hide the end of the article.
  function parse(markdown, selection) {
    const sections = [];
    const blocks = [];
    const starts = [];
    let title = "";
    const add = (md, text) => blocks.push({ md, text, title, id: blocks.length + 1, section: starts.at(-1) });
    if (selection) {
      title = "选中内容";
      add("选中内容：\n" + selection, selection);
      title = "";
    }
    let paragraph = [];
    function flush() {
      const body = paragraph.join("\n").trim();
      paragraph = [];
      for (let i = 0; i < body.length;) {
        let end = Math.min(i + 1200, body.length);
        if (end < body.length) {
          const tail = body.slice(i + 600, end);
          const cut = Math.max(...["\n", "。", "！", "？", " "].map((s) => tail.lastIndexOf(s)));
          if (cut >= 0) end = i + 601 + cut;
          if (/[\uD800-\uDBFF]/.test(body[end - 1])) end--;
        }
        const part = body.slice(i, end);
        add(part, plain(part));
        i = end;
      }
    }
    let fence = "";
    for (const line of markdown.split(/\r?\n/)) {
      const heading = !fence && line.match(/^ {0,3}#{1,6}\s+(.+)/);
      if (heading || (!fence && !line.trim())) flush();
      if (heading) {
        title = plain(heading[1]).slice(0, 100);
        sections.push({ title, text: title });
        starts.push(blocks.length);
      }
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      if (marker && !fence) fence = marker;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      if (line.trim() || fence) paragraph.push(line);
    }
    flush();
    return { blocks, sections, starts };
  }

  // Chinese questions rarely repeat an entire sentence. Match adjacent character pairs and
  // whole words, then include the surrounding context (in particular exceptions to a rule).
  const QUESTION_WINDOW = 500;
  const SELECTION_WINDOW = 300;
  function terms(text) {
    const words = new Set();
    for (const token of text.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\d_]+/gu) || []) {
      if (!/\p{Script=Han}/u.test(token) || token.length === 1) words.add(token);
      else for (let i = 1; i < token.length; i++) words.add(token.slice(i - 1, i + 1));
    }
    return words;
  }

  function plan(context, userPrompt = "") {
    const selection = String(context.pageSelection || "").trim();
    const { blocks, sections, starts } = parse(String(context.pageMarkdown || ""), selection);
    let remaining = MdgLimits.AI_SUBTITLE_MAX_CHARS;
    const chosen = new Set();
    let partial = Boolean(context.pageTruncated);
    for (const b of blocks) b.md = "【段" + b.id + "】" + b.md.replace(/【段(\d+)】/g, "〔段$1〕");
    const take = (i) => {
      if (!blocks[i] || chosen.has(i)) return;
      const length = blocks[i].md.length + (chosen.size ? 2 : 0);
      if (length > remaining) return;
      remaining -= length;
      chosen.add(i);
    };
    if (selection && blocks[0].md.length > remaining) {
      const prefix = blocks[0].md.length - selection.length;
      blocks[0].text = selection.slice(0, remaining - prefix);
      blocks[0].md = blocks[0].md.slice(0, remaining);
      partial = true;
    }
    const first = selection ? 1 : 0;
    if (selection) take(0);
    if (userPrompt && !context.pageSummary && blocks.reduce((n, b) => n + b.md.length + 2, -2) > MdgLimits.AI_SUBTITLE_MAX_CHARS) {
      const keys = terms(userPrompt.slice(0, QUESTION_WINDOW) + " " + selection.slice(0, SELECTION_WINDOW));
      const hits = [];
      blocks.forEach((b, i) => {
        if (i < first) return;
        let score = 0;
        for (const term of terms(b.text)) if (keys.has(term)) score++;
        if (score) hits.push({ i, score });
      });
      for (const { i } of hits.sort((a, b) => b.score - a.score).slice(0, 12)) {
        take(i);
        take(i - 1);
        take(i + 1);
        take(blocks[i].section);
      }
    }
    take(first);
    take(blocks.length - 1);
    // Visit both halves before their quarters, even for articles with thousands of sections.
    function spread(count, visit) {
      for (let step = 1; step < count * 2; step *= 2) {
        for (let j = 0; j < step; j++) visit(Math.floor((j + 0.5) * count / step));
      }
    }
    function section(j) {
      take(starts[j]);
      take(starts[j] + 1);
    }
    if (starts.length) section(0);
    spread(starts.length, section);
    spread(blocks.length, take);
    const sent = blocks.filter((_, i) => chosen.has(i));
    return {
      body: sent.map((b) => b.md).join("\n\n"),
      partial: partial || sent.length !== blocks.length,
      sections,
      sources: sent.map(({ id, text, title }) => ({ id, text, title })),
      total: blocks.length
    };
  }

  globalThis.MdgPageReading = Object.freeze({ plan });
})();
