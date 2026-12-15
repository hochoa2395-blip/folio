(() => {
  if (globalThis.__folioTranslateLoaded) return;
  globalThis.__folioTranslateLoaded = true;
  let originalLayout = null;
  let host,
    shadow,
    blocks = [],
    mode = "bilingual",
    busy = false,
    stop = false,
    jobUrl = "",
    session = null,
    minimized = false,
    selectionMode = false,
    memoryAvailable = false;
  let memoryState = "new",
    navigation = "prepare",
    autoRemaining = 0,
    autoScope = null,
    navPending = null,
    navStable = null,
    watchTimer = null;
  const liveUrl = () => location.href.split("#")[0];
  // Reglas de direcciones compartidas con el service worker (engine/urls.js, 0.4.25). El lector
  // las recibe inyectando engine/urls.js antes que este archivo.
  const { novelKey, chapterKey, chapterNumber, chapterLabel, axis } = globalThis.FolioUrls;

  const scopeOf = novelKey;
  function consecutive(a, b) {
    if (!scopeOf(a) || scopeOf(a) !== scopeOf(b)) return false;
    const x = chapterNumber(a),
      y = chapterNumber(b);
    const route = (url) =>
      new URL(url).pathname.replace(
        /\/(?:chapter|chap|ch|cap[ií]tulo|episode)[-_ ]*\d+(?:\.\d+)?(?:[-_ ][^/]*)?(?:\.html?)?\/?$/i,
        "/chapter",
      );
    return (
      Number.isSafeInteger(x) &&
      y === x + 1 &&
      route(a) === route(b) &&
      axis(a, "vol") === axis(b, "vol") &&
      axis(a, "part") === axis(b, "part") &&
      !/(?:comments?|reviews?|index|discussion|forum|toc)(?:[/.?#_-]|$)/i.test(b) &&
      !/\b(?:chapter_id|chapterId|book_id)=/.test(b)
    );
  }
  const changed = (b) =>
    !b.e.isConnected ||
    b.e.textContent !== b.raw ||
    (!b.e.classList.contains("folio-hidden-v01") && b.e.innerText.trim() !== b.text);

  const fingerprint = (items) =>
    JSON.stringify(items.filter((b) => !/^H[1-4]$/.test(b.e.tagName)).map((b) => b.text));
  const zeroUsage = () => ({ input: 0, output: 0, total: 0, reasoning: 0 });
  const MEMORY_LIMIT = 60000;
  let totals;
  function newTotals() {
    return {
      issues: [],
      memCalls: 0,
      memTokens: 0,
      memMissing: false,
      cached: 0,
      calls: 0,
      okCalls: 0,
      elapsed: 0,
      known: zeroUsage(),
      reported: zeroUsage(),
      cost: 0,
      costKnown: true,
      editCalls: 0,
      repairs: 0,
      joined: [],
      stale: new Set(),
      staleTerms: new Set(),
    };
  }
  // 0.4.25: el coste estimado suma traducción, memoria y revisión editorial. Antes solo la
  // traducción, aunque la memoria suele costar más que ella.
  let rates = { input: null, output: null };
  function addCost(u) {
    if (
      rates.input != null &&
      rates.output != null &&
      typeof u?.input === "number" &&
      typeof u?.output === "number"
    )
      totals.cost += (u.input * rates.input + u.output * rates.output) / 1e6;
    else totals.costKnown = false;
  }
  totals = newTotals();
  const FRAMEWORK_MARKERS =
    "[data-reactroot],#__next,#__nuxt,#___gatsby,[data-v-app],[ng-version],[data-server-rendered],[data-sveltekit-hydrate]";
  const wrapped = new Set();
  let sequence = [],
    watchRoot = null,
    observer = null,
    grew = false,
    grewCheck = 0;
  const excluded =
    "nav,footer,aside,button,script,style,textarea,input,[role=navigation],[aria-hidden=true],[contenteditable=true],.folio-translation-v01,#comments,.comments,.comment,.advertisement,.ads,.author-note,.notes,.chapter-nav,.chapter-navigation,.pagination,.social-share,.share-buttons,.chapter-actions,.novel-navigation";
  const style = document.createElement("style");
  style.textContent =
    ".folio-hidden-v01{display:none!important}.folio-translation-v01{white-space:pre-wrap;overflow-wrap:anywhere;margin-block:.55em;color:inherit;font:inherit;line-height:inherit}.folio-translation-v01[data-bi=true]{border-inline-start:2px solid #7194ca;padding-inline-start:.65em}.folio-translation-v01[hidden]{display:none!important}";
  (document.head || document.documentElement).append(style);
  function visible(e) {
    return (
      !!e.getClientRects().length &&
      getComputedStyle(e).visibility !== "hidden" &&
      !e.closest(excluded)
    );
  }
  function collect(selection) {
    const selected = window.getSelection();
    const range =
      selection && selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0) : null;
    if (selection && !range) throw Error("Selecciona texto antes de abrir la extensión.");
    const specific = [
      "#chapters .userstuff",
      "#chapter-content",
      "#chaptercontent",
      "#chapterContent",
      "#chapter-body",
      ".chapter-content",
      ".chapter-c",
      "#chapter-text",
      ".chapter-reader",
      ".chapter-reading",
      ".chapter__content",
      ".chapter-body",
      ".chapter-text",
      ".reading-content",
      "#read-content",
      "#content .txtnav",
      ".txtnav",
      ".read-content",
      "article",
      "main",
      "[role=main]",
    ];
    let root = document.body;
    if (!range) {
      for (const sel of specific) {
        const nodes = [...document.querySelectorAll(sel)].filter(visible);
        const best = nodes.sort((a, b) => b.innerText.length - a.innerText.length)[0];
        if (
          best &&
          best.innerText.trim().length > 0 &&
          (!/^article$/.test(sel) || best.querySelector("p,br") || best.innerText.length >= 100)
        ) {
          root = best;
          break;
        }
      }
    }
    let candidates = [
      ...root.querySelectorAll("p,h1,h2,h3,h4,blockquote,li,.folio-source-line"),
    ].filter(
      (e) =>
        visible(e) &&
        !e.querySelector("p,h1,h2,h3,h4,blockquote,li") &&
        (!range || range.intersectsNode(e)),
    );
    if (
      !candidates.length ||
      (!range &&
        candidates.reduce((n, e) => n + e.innerText.length, 0) < root.innerText.length * 0.2)
    ) {
      const leaf = [...root.querySelectorAll("div,section")].filter(
        (e) =>
          visible(e) &&
          !e.querySelector("div,section,p,h1,h2,h3,h4,blockquote,li") &&
          e.innerText.trim().length >= 50 &&
          (!range || range.intersectsNode(e)),
      );
      candidates = [...new Set([...candidates, ...leaf])].sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      );
    }
    if (!candidates.length && root !== document.body && visible(root)) candidates = [root];
    if (range && !candidates.length) {
      const e =
        range.commonAncestorContainer.nodeType === 1
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      if (e && visible(e)) candidates = [e];
    }
    // 0.4.25: en páginas hechas con React, Vue, Angular o similares no se tocan los nodos de
    // texto (moverlos puede romper la página al actualizarse); se usa el contenedor como bloque.
    const managed = !!document.querySelector(FRAMEWORK_MARKERS);
    if (!range && root !== document.body && candidates[0] !== root && managed) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const covered = new Set(candidates),
        parents = new Set();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!/\p{L}/u.test(n.data) || !visible(n.parentElement)) continue;
        let e = n.parentElement;
        while (e && !covered.has(e) && e !== root) e = e.parentElement;
        if (!covered.has(e)) parents.add(n.parentElement);
      }
      for (const e of parents)
        if (![...parents].some((x) => x !== e && x.contains(e)) && !candidates.some((c) => e.contains(c)))
          candidates.push(e);
      candidates.sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      );
    } else if (!range && root !== document.body && candidates[0] !== root) {
      // Include visible lines separated by BR. Folio's spans are removed again on close.
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const covered = new Set(candidates),
        lines = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!/\p{L}/u.test(n.data) || !visible(n.parentElement)) continue;
        let e = n.parentElement;
        while (e && !covered.has(e) && e !== root) e = e.parentElement;
        if (!covered.has(e)) lines.push(n);
      }
      for (const n of lines) {
        const line = document.createElement("span");
        line.className = "folio-source-line";
        n.replaceWith(line);
        line.append(n);
        wrapped.add(line);
        candidates.push(line);
      }
      candidates.sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      );
    }
    // Selection translates the containing block(s), not arbitrary subranges: disclose before starting.
    const all = candidates
      .map((e) => ({
        e,
        raw: e.textContent,
        text: e.innerText.trim(),
        parts: null,
        translated: null,
      }))
      .filter((b) => b.text.length > 0);
    const layout = all.filter((b) => /\p{L}/u.test(b.text));
    const items = selection ? layout : layout.filter((b) => !isChapterControl(b));
    // 0.4.25: cifras y marcas sin letras («42», «00:17:59», «* * *») no se traducen, pero la
    // memoria las recibe en su sitio. Antes desaparecían del texto enviado.
    const kept = new Set(items);
    const sequence = all.filter((b) => kept.has(b) || !/\p{L}/u.test(b.text));
    return {
      root,
      items,
      sequence,
      originalLayout: items.length === layout.length ? null : layout,
    };
  }
  // Deshace los <span> que Folio creó para líneas separadas por <br>.
  function unwrapLines(keep = new Set()) {
    for (const line of [...wrapped]) {
      if (keep.has(line)) continue;
      wrapped.delete(line);
      if (line.isConnected && line.parentNode) line.replaceWith(...line.childNodes);
    }
  }
  function isChapterControl(b) {
    const label = b.text
      .replace(/^[\s‹›«»←→<>❮❯◀▶]+|[\s‹›«»←→<>❮❯◀▶]+$/gu, "")
      .replace(/\s+/g, " ");
    if (
      !/^(?:(?:prev(?:ious)?\.?|next) chapter|capítulo (?:anterior|siguiente)|上一章|下一章)$/iu.test(
        label,
      )
    )
      return false;
    return !!(
      b.e.closest("a,[role=button],[role=link],[onclick]") ||
      b.e.querySelector("a,[role=button],[role=link],[onclick]") ||
      b.e.classList.contains("folio-source-line")
    );
  }
  function el(id) {
    return shadow.getElementById(id);
  }
  function status(s) {
    el("status").textContent = s;
  }
  function reset() {
    for (const b of blocks) {
      b.e.classList.remove("folio-hidden-v01");
      b.translated?.remove();
    }
    blocks = [];
    originalLayout = null;
  }
  function render() {
    for (const b of blocks) {
      const done = !!b.translated;
      b.e.classList.toggle("folio-hidden-v01", done && mode === "translated");
      if (done) {
        b.translated.hidden = mode === "original";
        b.translated.dataset.bi = String(mode === "bilingual");
      }
    }
    for (const x of shadow?.querySelectorAll("[data-mode]") || [])
      x.setAttribute("aria-pressed", String(x.dataset.mode === mode));
  }
  function split(text, max) {
    const out = [];
    let s = text;
    while (s.length > max) {
      let i = Math.max(s.lastIndexOf("\n", max), s.lastIndexOf(" ", max));
      const edge = [...s.slice(0, max).matchAll(/[。！？…]|[.!?](?=\s)/gu)].at(-1);
      if (edge && edge.index >= max * 0.5) i = edge.index + 1;
      if (i < max * 0.5) i = max;
      if (/[\uD800-\uDBFF]/.test(s[i - 1])) i--;
      out.push(s.slice(0, i).trim());
      s = s.slice(i).trimStart();
    }
    if (s.trim()) out.push(s.trim());
    return out;
  }
  function batches(max, cap = 40, missingOnly = true, layout = blocks) {
    const result = [];
    let batch = [],
      size = 0;
    for (const b of layout) {
      if (!b.parts || b.partSize !== max) {
        b.parts = split(b.text, max).map((text) => ({ text, value: null }));
        b.partSize = max;
      }
      if (missingOnly && b.translated) continue;
      for (const p of b.parts) {
        if (missingOnly && p.value !== null) continue;
        if (batch.length && (size + p.text.length > max || batch.length >= cap)) {
          result.push(batch);
          batch = [];
          size = 0;
        }
        batch.push({ b, p });
        size += p.text.length;
      }
    }
    if (batch.length) result.push(batch);
    return result;
  }
  function recurringReference(previous, current) {
    const phrases = (s) => {
      const words = s.toLowerCase().match(/[a-z]+/g) || [],
        pairs = [];
      for (let i = 1; i < words.length; i++) {
        const a = words[i - 1],
          b = words[i].replace(/([^s])s$/, "$1");
        if (
          a.length >= 3 &&
          b.length >= 5 &&
          !/^(there|which|where|about|their|would|could|should|these|those|until|while|under)$/u.test(
            b,
          ) &&
          !/^(the|and|she|his|her|that|was|had|with|from|this|they|their|when|have|were|there|would|what|which)$/.test(
            a,
          )
        )
          pairs.push(a + " " + b);
      }
      return pairs;
    };
    const wanted = new Set(phrases(current));
    if (!wanted.size) return "";
    let best = "",
      score = 0;
    for (const item of previous.slice(-80)) {
      const n = [...new Set(phrases(item.text))].reduce(
        (v, p) => (wanted.has(p) ? v + p.length : v),
        0,
      );
      if (n > score && item.initial) {
        score = n;
        best = item.initial.slice(0, 350);
      }
    }
    return best;
  }
  function profileName(a, b) {
    return (
      {
        "low/off": "Híbrido",
        "low/low": "Equilibrado",
        "off/off": "Rápido",
        "medium/off": "Editorial",
        "high/off": "Editorial",
      }[a + "/" + b] || "Personalizado"
    );
  }
  function contextFor(batch, layout = blocks) {
    const i = layout.indexOf(batch[0].b);
    return layout
      .slice(Math.max(0, i - 2), i)
      .map((b) => b.text)
      .join("\n")
      .slice(-900);
  }
  function verify(batch) {
    if (liveUrl() !== jobUrl || batch.some((x) => changed(x.b)))
      throw Error("El capítulo cambió. Esperando el nuevo contenido.");
  }
  function accept(batch, r) {
    verify(batch);
    batch.forEach((x, j) => {
      if (typeof r.translations[j] === "string" && r.translations[j].trim())
        x.p.value = r.translations[j];
    });
    for (const b of new Set(batch.map((x) => x.b))) apply(b);
    render();
    el("progress").value = blocks.filter((b) => b.translated).length;
  }
  function toggleMin(v) {
    minimized = v;
    el("panel").hidden = v;
    el("mini").hidden = !v;
    host.style.width = v ? "auto" : "min(355px,calc(100vw - 32px))";
  }
  function counts() {
    return blocks.filter((b) => b.translated).length;
  }
  const refresh = new Set();
  function staleBlocks() {
    return blocks.filter((b) => totals.stale.has(b) && b.translated);
  }
  function staleNotices() {
    const out = [],
      stale = staleBlocks();
    if (stale.length)
      out.push(
        `Aviso: ${stale.length} ${stale.length === 1 ? "bloque guardado no usa" : "bloques guardados no usan"} el glosario actual (${[...totals.staleTerms].slice(0, 3).join(", ")}). «Retraducir con el glosario» los vuelve a pedir.`,
      );
    if (totals.joined.length)
      out.push(
        `Se unió una línea de diálogo con la siguiente en ${totals.joined.length === 1 ? "el bloque" : "los bloques"} ${totals.joined.slice(0, 8).join(", ")}; comprueba que no sea narración.`,
      );
    if (shadow) {
      el("refreshStale").hidden = !stale.length;
      el("refreshStale").textContent = `Retraducir ${stale.length} con el glosario (+llamadas)`;
    }
    return out;
  }
  // 0.4.25 (F18): vuelve a pedir solo los bloques guardados que contradicen el glosario manual.
  function refreshStale() {
    const stale = staleBlocks();
    if (!stale.length || busy) return;
    if (blocks.some((b) => b.edited != null && b.edited !== b.initial))
      return status("Hay correcciones editoriales sin guardar en este capítulo. Guárdalas o restaura antes de retraducir.");
    if (
      !confirm(
        `Volver a traducir ${stale.length} ${stale.length === 1 ? "bloque" : "bloques"} con el glosario actual. Genera llamadas nuevas con posible coste y sustituye la traducción guardada.`,
      )
    )
      return;
    for (const b of stale) {
      b.translated?.remove();
      b.translated = null;
      b.parts = null;
      b.initial = undefined;
      b.edited = undefined;
      totals.stale.delete(b);
      refresh.add(b);
    }
    render();
    el("progress").value = counts();
    void run(false).finally(() => refresh.clear());
  }
  // Texto que recibe la memoria (0.4.25): todos los bloques en orden, incluidas cifras sin
  // letras, y la traducción guardada por Folio, no la que muestra la página (un script de la
  // página puede reescribirla).
  function memoryPayload() {
    const list = sequence.length ? sequence : blocks,
      translated = new Set(blocks);
    return {
      source: list.map((x) => x.text).join("\n"),
      translation: list.map((x) => (translated.has(x) ? (x.edited ?? x.initial ?? "") : x.text)).join("\n"),
    };
  }
  function apply(b) {
    if (b.translated || !b.parts?.every((p) => p.value !== null) || !b.e.isConnected) return;
    const t = document.createElement("div");
    t.className = "folio-translation-v01";
    t.lang = "es";
    let value = b.parts
      .map((p) => p.value)
      .join(" ")
      .replace(
        /([\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}。！？]) (?=[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}])/gu,
        "$1",
      );
    if (/^H[1-4]$/.test(b.e.tagName))
      value = value.replace(/^(Capítulo\s+(\d+))\s+\2(?=\s|[.:—-]|$)/i, "$1");
    t.textContent = value;
    b.e.insertAdjacentElement("afterend", t);
    b.initial = value;
    b.translated = t;
  }
  // Anotar errores (0.4.20): el usuario elige un párrafo de la página y escribe una nota. Se guarda
  // en la extensión sin ninguna llamada a la API; se descarga en Configuración → Biblioteca.
  let reportPicked = null,
    pickCancel = null;
  // 0.4.25: la elección de párrafo se cancela al cerrar el panel o cambiar de capítulo. Antes el
  // escuchador seguía activo y la selección antigua se guardaba con el capítulo nuevo.
  function cancelPick() {
    pickCancel?.();
  }
  function reportPick() {
    cancelPick();
    el("reportBlock").textContent =
      "Pulsa en la página el párrafo con el error (Esc para cancelar).";
    const cancel = () => {
      document.removeEventListener("click", pick, true);
      document.removeEventListener("keydown", onKey, true);
      pickCancel = null;
    };
    pickCancel = () => {
      cancel();
      if (shadow) el("reportBlock").textContent = "Ningún párrafo elegido.";
    };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      cancel();
      el("reportBlock").textContent = reportPicked
        ? reportSummary(reportPicked)
        : "Ningún párrafo elegido.";
    };
    function pick(e) {
      if (e.composedPath().includes(host)) return;
      const b = blocks.find((x) => x.e.contains(e.target) || x.translated?.contains(e.target));
      if (!b) {
        el("reportBlock").textContent =
          "Eso no es un párrafo del capítulo. Pulsa otro (Esc para cancelar).";
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      cancel();
      reportPicked = b;
      el("reportBlock").textContent = reportSummary(b);
      const mark = b.translated || b.e;
      const before = mark.style.outline;
      mark.style.outline = "2px solid #e0a43a";
      setTimeout(() => (mark.style.outline = before), 1500);
    }
    document.addEventListener("click", pick, true);
    document.addEventListener("keydown", onKey, true);
  }
  function reportSummary(b) {
    const cut = (t) => (t.length > 140 ? t.slice(0, 140) + "…" : t);
    return `Original: ${cut(b.text)}\nTraducción: ${cut(b.translated?.textContent || "(sin traducir)")}`;
  }
  async function reportSave() {
    if (reportPicked && !blocks.includes(reportPicked)) reportPicked = null;
    const kind = el("reportKind").value,
      note = el("reportNote").value.trim();
    if (kind !== "bug" && !reportPicked) {
      el("reportStatus").textContent = "Elige primero el párrafo con el error.";
      return;
    }
    if (!note && !reportPicked) {
      el("reportStatus").textContent = "Describe qué pasó.";
      return;
    }
    try {
      const r = await send({
        type: "reportSave",
        kind,
        note,
        source: reportPicked?.text || "",
        translation: reportPicked?.translated?.textContent || "",
      });
      reportPicked = null;
      el("reportNote").value = "";
      el("reportBlock").textContent = "Ningún párrafo elegido.";
      el("reportStatus").textContent =
        `Anotación guardada (${r.count} en total). Descárgalas en Configuración → Biblioteca.`;
    } catch (e) {
      el("reportStatus").textContent = "No se guardó: " + (e.message || e);
    }
  }
  async function send(m) {
    const r = await chrome.runtime.sendMessage({ ...m, url: jobUrl || liveUrl() });
    if (!r?.ok) throw Error(r?.error || "La extensión no respondió.");
    return r;
  }
  async function run(cacheOnly = false, memoryOnly = false) {
    if (busy || writing43) return;
    busy = true;
    stop = false;
    el("editRun").disabled = true;
    el("editLocal").disabled = true;
    el("start").disabled = true;
    el("stop").disabled = cacheOnly;
    el("close").disabled = true;
    el("remember").disabled = true;
    let warning = "",
      failure = "",
      memoryFailure = false,
      limited = false,
      started = Date.now(),
      recovering = 0,
      fatal = "",
      finalState = "";
    const snap = journalSnapshot();
    const chars = blocks.reduce((n, b) => n + b.text.length, 0);
    const known = totals.known,
      reported = totals.reported;
    const splitBatch = (batch) => {
      const i = Math.ceil(batch.length / 2);
      return [batch.slice(0, i), batch.slice(i)];
    };
    const fmt = (n) => n.toLocaleString("es");
    function statistics() {
      const calls = totals.calls,
        okCalls = totals.okCalls,
        cached = totals.cached;
      const sec = ((totals.elapsed + Date.now() - started) / 1000).toFixed(1);
      let u = Object.keys(known).map((k) =>
        reported[k] ? fmt(known[k]) + (reported[k] < calls ? "*" : "") : "—",
      );
      let cost = "";
      if ((calls || totals.memCalls || totals.editCalls) && totals.costKnown)
        cost = " · USD ≈ " + totals.cost.toFixed(5) + " (traducción, memoria y revisión)";
      return `${sec} s\nTraducción · ${calls} intentos API (${okCalls} válidos) · ${cached} lotes de caché\nEntrada: ${u[0]} · Salida: ${u[1]} · Total: ${u[2]} · Razonamiento: ${u[3]}${cost}${Object.values(reported).some((n) => n > 0 && n < calls) ? "\n* Datos parciales del proveedor." : ""}`;
    }
    function update(label, state = "running") {
      const done = counts();
      el("attempts").hidden = !totals.issues.length;
      const latest = totals.issues.at(-1);
      el("attemptCount").textContent = latest
        ? (done === blocks.length ? "Recuperado" : "Intento incompleto") +
          " (" +
          totals.issues.length +
          ") · " +
          latest.split(" · ").slice(1).join(" · ")
        : "";
      const comparable =
        state === "done" &&
        chars > 0 &&
        totals.calls > 0 &&
        !totals.cached &&
        reported.total === totals.calls &&
        !totals.memMissing;
      const rate = comparable
        ? "\n" +
          Math.round(((known.total + totals.memTokens) * 1000) / chars).toLocaleString("es-CO") +
          " tokens por 1.000 caracteres" +
          (totals.memCalls ? " con memoria" : " de traducción")
        : "";
      el("attemptList").textContent =
        totals.issues.join("\n") + "\nConsumo ya incluido en la traducción cuando se informó.";
      // 0.4.19: el panel muestra progreso, coste estimado y avisos; tokens, intentos y tiempos
      // pasan a «Detalles técnicos» (plegado).
      const notices = [warning, ...staleNotices()].filter(Boolean);
      status(
        `${label} · ${done}/${blocks.length} bloques.` +
          ((totals.calls || totals.memCalls || totals.editCalls) && totals.costKnown
            ? ` Coste estimado: USD ${totals.cost.toFixed(4)}.`
            : "") +
          (notices.length ? "\n" + notices.join("\n") : ""),
      );
      el("stats").textContent =
        `Sesión · ${statistics()}${totals.memCalls ? "\nTraducción + memoria · " + fmt(known.total + totals.memTokens) + " tokens" + (totals.memMissing || reported.total < totals.calls ? " (datos parciales)" : "") : ""}${rate}`;
      const mini = el("mini");
      mini.dataset.state = state;
      mini.textContent = `${{ running: "Traduciendo", memory: "Memoria", recovering: "Recuperando", error: "Error", done: "Completado", paused: "Pausado", idle: "Folio" }[state]} · ${done}/${blocks.length}`;
      mini.title = label;
      mini.setAttribute("aria-label", mini.textContent + " — " + label);
    }
    let ticker;
    try {
      if (liveUrl() !== jobUrl) throw Error("La URL cambió. Esperando el nuevo contenido.");
      session = await send({ type: "begin", cacheOnly, selection: selectionMode });
      rates = { input: session.inputRate ?? null, output: session.outputRate ?? null };
      navigation = session.navigation || "prepare";
      memoryState = session.memoryState || (session.memoryDone ? "done" : "new");
      memoryAvailable = session.memory && memoryState !== "done";
      el("memoryInfo").textContent = session.memory
        ? `Capítulo: ${session.chapterKey || jobUrl}\nMemoria: ${memoryState === "done" ? "resumen guardado" : memoryState === "failed" ? "intento anterior pendiente de revisión; reintento manual" : "pendiente"}`
        : "Memoria no habilitada o novela no reconocida.";
      el("autoNext").hidden = navigation !== "auto" || selectionMode || !scopeOf(jobUrl);
      updateAuto();
      const max = session.chunkSize,
        parallel = session.concurrency || 1;
      el("info").textContent =
        `${blocks.length} bloques · ${blocks.reduce((n, b) => n + b.text.length, 0).toLocaleString("es")} caracteres · perfil ${profileName(session.thinking, session.memoryThinking)}`;
      el("statsProfile").textContent =
        `Perfil de la tanda · ${profileName(session.thinking, session.memoryThinking)} · simultáneas ${parallel}\nRazonamiento: ${session.thinking || "—"} · memoria: ${session.memoryThinking || "—"} · espera: ${session.translationTimeout || "—"} s / ${session.memoryTimeout || "—"} s`;

      if (selectionMode)
        el("info").textContent +=
          "\nSe enviarán los bloques completos de la selección. Inicio: " +
          blocks[0].text.slice(0, 120);
      if (session.memoryNotice) el("memoryInfo").textContent += "\n" + session.memoryNotice;
      if (memoryAvailable && blocks.reduce((a, b) => a + b.text.length + 1, 0) > 28000)
        el("info").textContent += `\nLa memoria admite ${MEMORY_LIMIT.toLocaleString("es")} caracteres en total. Un capítulo muy largo puede excederlos.`;
      const pending = new Map();
      async function translate(batch, only) {
        verify(batch);
        const before = only
          ? []
          : blocks.slice(0, blocks.indexOf(batch[0].b)).filter((b) => b.initial);
        const recent = before.slice(-12);
        const anchor = recent.find((b) => /\b(?:boy|girl|brother|sister|captain)\b/iu.test(b.text));
        const earlier = recurringReference(before, batch.map((x) => x.p.text).join(" "));
        const reference = [
          ...new Set([
            earlier,
            anchor?.initial.slice(0, 260),
            ...recent.slice(-2).map((b) => b.initial),
          ]),
        ]
          .filter(Boolean)
          .join("\n")
          .slice(0, 900);
        const message = {
          type: "translate",
          token: session.token,
          texts: batch.map((x) => x.p.text),
          context: contextFor(batch),
          reference,
          cacheOnly: only,
          ...(!only && batch.some((x) => refresh.has(x.b)) ? { fresh: true } : {}),
        };
        if (only) return send(message);
        const id = JSON.stringify(message);
        if (pending.has(id)) return { ...(await pending.get(id)), attempted: false, shared: true };
        const result = send(message);
        pending.set(id, result);
        try {
          return await result;
        } finally {
          pending.delete(id);
        }
      }
      // Recover legacy V0.1 batches before adaptive grouping; reads only, never API calls.
      if (cacheOnly && session.cache !== false) {
        const legacy = session.legacyChunkSize || max;
        const old = legacy === max ? [] : batches(legacy, 8, false);
        for (const batch of old) {
          const r = await translate(batch, true);
          if (r.cached && r.translations) {
            totals.cached++;
            accept(batch, r);
          }
        }
        // Keep complete restored blocks; partial legacy fragments need original segmentation.
      }
      const work = memoryOnly ? [] : batches(max, 40, true);
      let cursor = 0;
      update(cacheOnly ? "Buscando traducciones locales" : "Traduciendo");
      if (!cacheOnly)
        ticker = setInterval(
          () =>
            update(
              failure ||
                (stop
                  ? "Deteniendo"
                  : limited
                    ? "Límite alcanzado"
                    : recovering
                      ? "Recuperando fragmento"
                      : "Traduciendo"),
              failure
                ? "error"
                : limited || stop
                  ? "paused"
                  : recovering
                    ? "recovering"
                    : "running",
            ),
          500,
        );
      async function process(batch, depth = 0) {
        if (stop || failure || limited) return;
        const r = await translate(batch, cacheOnly);
        if (r.attempted) {
          totals.calls++;
          if (r.failed || r.partial) {
            const reason = r.partial
              ? "parcial"
              : r.cause === "length"
                ? "límite de salida"
                : r.cause === "empty"
                  ? "sin respuesta del modelo"
                  : r.cause === "format"
                    ? "formato o identificadores inválidos"
                    : r.recoverable
                      ? "respuesta incompleta"
                      : "otro error";
            const first = blocks.indexOf(batch[0].b) + 1,
              last = blocks.indexOf(batch.at(-1).b) + 1;
            totals.issues.push(
              "Bloques " +
                first +
                "–" +
                last +
                " · " +
                reason +
                " · " +
                (Number.isFinite(r.usage?.total)
                  ? fmt(r.usage.total) + " tokens"
                  : "tokens sin informar"),
            );
          }
          for (const k of Object.keys(known)) {
            const v = r.usage?.[k];
            if (typeof v === "number" && Number.isFinite(v)) {
              known[k] += v;
              reported[k]++;
            }
          }
          addCost(r.usage);
        }
        if (r.limit) {
          limited = true;
          return;
        }
        if (r.miss) {
          if (cacheOnly && depth < 2 && batch.length > 1) {
            for (const child of splitBatch(batch)) await process(child, depth + 1);
          }
          return;
        }
        if (r.partial) {
          if (r.cached) totals.cached++;
          else warning = r.error || "Respuesta parcial";
          accept(batch, { translations: r.partial });
          const missing = batch.filter((x, i) => !r.partial[i]);
          if (!missing.length) {
            if (!r.cached) totals.okCalls++;
            return;
          }
          if (cacheOnly) {
            if (depth < 2) await process(missing, depth + 1);
            return;
          }
          if (session.recover && !stop && !failure && !limited && depth < 2) {
            recovering++;
            update("Recuperando bloques faltantes", "recovering");
            try {
              await process(missing, depth + 1);
            } finally {
              recovering--;
            }
            return;
          }
          failure = r.error || "Respuesta parcial. Continúa manualmente.";
          update(failure, "error");
          return;
        }
        if (r.failed) {
          if (
            !stop &&
            !failure &&
            !limited &&
            session.recover &&
            r.recoverable &&
            batch.length > 1 &&
            depth < 2
          ) {
            recovering++;
            update("Recuperando fragmento: división controlada", "recovering");
            try {
              for (const child of splitBatch(batch)) await process(child, depth + 1);
            } finally {
              recovering--;
            }
            return;
          }
          failure = r.error;
          update(failure, "error");
          return;
        }
        if (r.cached) totals.cached++;
        else if (!r.shared) totals.okCalls++;
        warning = r.warning || warning;
        accept(batch, r);
        // 0.4.25: avisos de glosario (F18) y de líneas de diálogo unidas (N11).
        if (r.stale?.length) {
          for (const x of batch) totals.stale.add(x.b);
          for (const t of r.stale) totals.staleTerms.add(t);
        }
        for (const j of r.joined || []) {
          const n = blocks.indexOf(batch[j]?.b) + 1;
          if (n > 0 && !totals.joined.includes(n)) totals.joined.push(n);
        }
        update(
          failure ||
            (cacheOnly
              ? "Recuperando caché"
              : recovering
                ? "Recuperando fragmento"
                : "Traduciendo"),
          failure ? "error" : recovering ? "recovering" : "running",
        );
      }
      async function loop() {
        while (!stop && !failure && !limited && cursor < work.length) {
          const batch = work[cursor++];
          try {
            await process(batch);
          } catch (e) {
            failure = e.message;
            update(failure, "error");
            break;
          }
        }
      }
      if (!cacheOnly || session.cache !== false)
        await Promise.all(Array.from({ length: parallel }, loop));
      // Read old batches containing navigation only from local storage. Never apply UI translations.
      if (cacheOnly && session.cache !== false && originalLayout && counts() < blocks.length) {
        const keep = new Set(blocks);
        async function oldRead(batch, depth) {
          if (stop || failure || !batch.some((x) => keep.has(x.b) && !x.b.translated)) return;
          verify(batch);
          const r = await send({
            type: "translate",
            token: session.token,
            cacheOnly: true,
            texts: batch.map((x) => x.p.text),
            context: contextFor(batch, originalLayout),
          });
          if (r.cached && r.translations) {
            const entries = [],
              translations = [];
            batch.forEach((x, i) => {
              if (keep.has(x.b) && !x.b.translated && x.p.value === null) {
                entries.push(x);
                translations.push(r.translations[i]);
              }
            });
            if (entries.length) {
              totals.cached++;
              accept(entries, { translations });
            }
          } else if (depth < 2 && batch.length > 1)
            for (const child of splitBatch(batch)) await oldRead(child, depth + 1);
        }
        for (const batch of batches(max, 40, false, originalLayout)) await oldRead(batch, 0);
      }
      const done = counts();
      if (memoryAvailable && done === blocks.length) {
        const payload = memoryPayload(),
          size = payload.source.length + payload.translation.length;
        el("memoryInfo").textContent +=
          "\nMemoria: " + size.toLocaleString("es") + " / " + MEMORY_LIMIT.toLocaleString("es") + " caracteres.";
        if (size > MEMORY_LIMIT) {
          memoryAvailable = false;
          el("memoryInfo").textContent +=
            " Límite excedido. Se conserva la traducción sin generar memoria.";
        }
      }
      if (
        !cacheOnly &&
        !stop &&
        !failure &&
        done === blocks.length &&
        memoryAvailable &&
        (memoryOnly || (session.autoMemory && memoryState === "new"))
      ) {
        verify(blocks.map((b) => ({ b })));
        clearInterval(ticker);
        el("stop").disabled = true;
        const memStarted = Date.now();
        const memLabel = () =>
          `Generando memoria · ${((Date.now() - memStarted) / 1000).toFixed(1)} s · razonamiento: ${session.memoryThinking || "—"}`;
        update(memLabel(), "memory");
        ticker = setInterval(() => update(memLabel(), "memory"), 500);
        try {
          const r = await send({
            type: "remember",
            token: session.token,
            retry: memoryOnly && memoryState === "failed",
            ...memoryPayload(),
          });
          if (r.remembered || (r.skipped && r.state === "done")) {
            memoryAvailable = false;
            memoryState = "done";
          } else if (r.attempted || r.skipped) {
            memoryState = "failed";
            memoryAvailable = true;
          }
          const u = r.usage || {};
          if (r.attempted || r.remembered) {
            totals.memCalls++;
            if (Number.isFinite(u.total)) totals.memTokens += u.total;
            else totals.memMissing = true;
            addCost(u);
          }
          let detail = r.remembered
            ? `Resumen guardado y verificado · ${r.terms} candidatos · ${r.added ?? r.terms} nuevos · ${r.existing ?? 0} existentes · ${r.discarded ?? 0} descartados · ${r.total ?? "—"} términos totales · ${r.summaries ?? "—"} resúmenes · tokens memoria: ${u.total ?? "no informados"}`
            : r.skipped
              ? "Memoria ya guardada o intento previo; revisa la biblioteca."
              : `Memoria no guardada: ${r.error || "error"} · tokens memoria: ${u.total ?? "no informados"}`;
          detail += ` · entrada: ${u.input ?? "—"} · salida: ${u.output ?? "—"} · razonamiento: ${u.reasoning ?? "—"} · ${((Date.now() - memStarted) / 1000).toFixed(1)} s`;
          memoryFailure = !(r.remembered || (r.skipped && r.state === "done"));
          el("memoryInfo").textContent = detail;
        } catch (e) {
          memoryFailure = true;
          el("memoryInfo").textContent = "Memoria: " + e.message;
        } finally {
          clearInterval(ticker);
        }
      }
      update(
        (finalState = failure
          ? failure
          : memoryFailure
            ? "Traducción completa · memoria pendiente"
            : done === blocks.length
              ? "Traducción terminada"
              : cacheOnly
                ? "Listo. Pulsa Iniciar para traducir lo pendiente"
                : stop
                  ? "Tanda detenida"
                  : limited
                    ? "Límite alcanzado. Inicia otra tanda manualmente"
                    : "Tanda terminada"),
        failure || memoryFailure
          ? "error"
          : done === blocks.length
            ? "done"
            : cacheOnly
              ? "idle"
              : "paused",
      );
      if (
        failure ||
        memoryFailure ||
        limited ||
        (!cacheOnly && done < blocks.length && !navPending)
      ) {
        autoRemaining = 0;
        updateAuto();
      }
      if (done === blocks.length && session.autoMinimize) toggleMin(true);
    } catch (e) {
      autoRemaining = 0;
      updateAuto();
      fatal = e.message;
      update(e.message, "error");
    } finally {
      clearInterval(ticker);
      totals.elapsed += Date.now() - started;
      if (
        session?.journal !== false &&
        (!cacheOnly || fatal) &&
        (totals.calls > snap.calls || totals.memCalls > snap.mem || failure || fatal || memoryFailure)
      )
        journalSave(
          journalRecord(memoryOnly ? "memory" : "translation", snap, {
            state: fatal || failure || finalState || null,
            seconds: Math.round((Date.now() - started) / 100) / 10,
            settings: session
              ? {
                  model: session.model ?? null,
                  thinking: session.thinking ?? null,
                  memoryThinking: session.memoryThinking ?? null,
                  chunkSize: session.chunkSize ?? null,
                  concurrency: session.concurrency ?? null,
                  recover: session.recover ?? null,
                  partial: session.partial ?? null,
                  stream: session.stream ?? null,
                  memory: session.memory ?? null,
                  autoMemory: session.autoMemory ?? null,
                }
              : {},
            errors: [fatal, failure],
            warnings: [warning, ...staleNotices(), memoryFailure ? "Memoria no guardada" : ""],
            memory:
              totals.memCalls > snap.mem || memoryFailure ? el("memoryInfo").textContent : null,
          }),
        );
      if (session)
        try {
          await send({ type: "finish", token: session.token });
        } catch {}
      session = null;
      busy = false;
      el("start").disabled = blocks.every((b) => b.translated);
      el("stop").disabled = true;
      el("close").disabled = false;
      el("remember").disabled =
        !memoryAvailable ||
        counts() !== blocks.length ||
        blocks.some((b) => b.edited != null && b.edited !== b.initial);
      el("remember").textContent =
        memoryState === "failed"
          ? "Reintentar memoria (+1 llamada)"
          : "Generar memoria (+1 llamada)";
      el("editLocal").disabled = false;
      editorialRefresh();
      if (navPending) checkNavigation();
    }
  }
  // Editorial operations are always explicit and separate from translation and memory.
  let editorialReports = [];
  function editorialBatches(kind) {
    const result = [];
    let group = [],
      size = 0;
    for (const [index, b] of blocks.entries()) {
      if (kind === "audit" && !b.translated) continue;
      const item = {
          index,
          source: kind === "source" ? (b.proof ?? b.text) : b.text,
          target: b.translated?.textContent || "",
        },
        n = item.source.length + (kind === "audit" ? item.target.length : 0);
      // 0.4.25: un párrafo de más de 8.000 caracteres se revisa por partes (corrección del
      // original). Cada propuesta se aplica igual sobre el bloque entero si la cita es única.
      if (n > 8000 && kind === "source") {
        if (group.length) result.push(group);
        group = [];
        size = 0;
        const parts = split(item.source, 7000);
        parts.forEach((part, k) => result.push([{ ...item, source: part, part: k + 1, parts: parts.length }]));
        continue;
      }
      if (n > 8000) {
        if (group.length) result.push(group);
        group = [];
        size = 0;
        result.push([item]);
        continue;
      }
      // 0.4.22: audits use smaller batches; reasoning grows with batch size.
      if (
        group.length &&
        (group.length >= (kind === "audit" ? 20 : 40) ||
          size + n > (kind === "audit" ? 3500 : 8000))
      ) {
        result.push(group);
        group = [];
        size = 0;
      }
      group.push(item);
      size += n;
    }
    if (group.length) result.push(group);
    return result;
  }
  function editorialRefresh() {
    const kind = el("editKind").value,
      groups = editorialBatches(kind),
      pick = el("editBatch"),
      old = pick.value;
    pick.replaceChildren();
    groups.forEach((g, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = g[0].parts
        ? `Lote ${i + 1}: bloque ${g[0].index + 1}, parte ${g[0].part} de ${g[0].parts}`
        : `Lote ${i + 1}: bloques ${g[0].index + 1}–${g.at(-1).index + 1}`;
      pick.append(o);
    });
    if (groups[Number(old)]) pick.value = old;
    el("editRun").disabled =
      busy || !groups.length || (kind === "audit" && counts() !== blocks.length);
    el("editHint").textContent =
      kind === "audit" && counts() !== blocks.length
        ? "Completa la traducción antes de auditar."
        : `${groups.length} lotes. Cada revisión con IA requiere confirmación y como máximo una llamada. No modifica original, caché ni memoria.`;
  }
  const editLabels = {
    typo: "Errata",
    grammar: "Gramática",
    omission: "Omisión",
    addition: "Añadido",
    meaning: "Sentido",
    gender: "Género",
    terminology: "Terminología",
    format: "Formato",
  };
  // The page and translation cache stay independent of the editorial copy.
  let history43 = [],
    cursor43 = 0,
    version43 = 0,
    writing43 = false;
  function cleanEdits() {
    history43 = [];
    cursor43 = 0;
    version43 = 0;
    writing43 = false;
    if (shadow) {
      el("editNote").textContent = "";
      el("editPreview").textContent = "";
    }
  }
  function draftAt(list, cursor) {
    const values = blocks.map((b) => ({ source: b.text, audit: b.initial }));
    for (const change of list.slice(0, cursor)) {
      const { kind, index, before, quote, replacement } = change;
      const current = values[index]?.[kind];
      if (
        !["source", "audit"].includes(kind) ||
        typeof current !== "string" ||
        current !== before ||
        !quote ||
        !current.includes(quote) ||
        current.indexOf(quote) !== current.lastIndexOf(quote)
      )
        throw Error("La cita o la versión cambió. Comprueba el bloque antes de continuar.");
      const next = current.replace(quote, () => replacement);
      if (!next.trim()) throw Error("Esta propuesta dejaría el bloque vacío.");
      values[index][kind] = next;
    }
    return values;
  }
  function checkPage() {
    if (busy || writing43 || navPending || !blocks.length)
      throw Error("Espera a que termine la operación actual.");
    verify(blocks.map((b) => ({ b })));
    if (
      blocks.some(
        (b) =>
          b.translated &&
          (!b.translated.isConnected || b.translated.textContent !== (b.edited ?? b.initial)),
      )
    )
      throw Error("Cambió el texto mostrado. Recarga el capítulo.");
  }
  function showVersion(list, cursor) {
    const values = draftAt(list, cursor);
    history43 = list;
    cursor43 = cursor;
    for (const [i, b] of blocks.entries()) {
      b.proof = values[i].source;
      if (b.translated) {
        b.edited = values[i].audit;
        b.translated.textContent = b.edited;
      }
    }
    editorialRender();
    editorialRefresh();
    el("remember").disabled =
      !memoryAvailable ||
      counts() !== blocks.length ||
      blocks.some((b) => b.edited != null && b.edited !== b.initial);
  }
  function editAction(fn) {
    try {
      checkPage();
      fn();
      el("editNote").textContent = "Cambio local. Guarda la versión antes de cerrar o avanzar.";
    } catch (e) {
      el("editNote").textContent = e.message;
    }
  }
  function editControls() {
    el("editUndo").disabled = !cursor43;
    el("editRedo").disabled = cursor43 >= history43.length;
    el("editRestore").disabled = !cursor43;
    el("editProgress").textContent =
      "Cambios activos " + cursor43 + " de " + history43.length + " · Versión local " + version43;
    el("editPreview").textContent = blocks
      .flatMap((b, i) =>
        b.proof && b.proof !== b.text
          ? ["Original revisado · bloque " + (i + 1) + "\n" + b.proof]
          : [],
      )
      .join("\n\n");
    const changes = el("editHistory");
    changes.replaceChildren();
    history43.forEach((c, i) => {
      const line = document.createElement("p");
      line.textContent =
        (i < cursor43 ? "✓ " : "↶ ") +
        (c.kind === "audit" ? "Traducción" : "Original") +
        " · " +
        (c.index + 1) +
        " · " +
        c.quote +
        " → " +
        (c.replacement || "(eliminar)");
      changes.append(line);
    });
  }
  async function versionAction(action) {
    const current = blocks;
    try {
      checkPage();
      const keyText = blocks.map((b) => b.text);
      const msg = { type: "editVersion", action, keyText };
      // 0.4.24: con la traducción inicial, el service worker puede recuperar una versión
      // guardada aunque haya cambiado otra parte del texto de la página.
      if (action === "load") msg.auditText = blocks.map((b) => b.initial ?? null);
      if (action === "delete") {
        if (
          !confirm(
            "¿Eliminar la versión local de este capítulo? La copia en pantalla se mantendrá hasta cerrar.",
          )
        )
          return;
        msg.expected = version43;
      }
      if (action === "save")
        Object.assign(msg, { changes: history43, cursor: cursor43, expected: version43 });
      if (
        action === "load" &&
        history43.length &&
        !confirm("¿Reemplazar la revisión en pantalla por la última versión local?")
      )
        return;
      writing43 = true;
      const result = await send(msg);
      if (current !== blocks) return;
      writing43 = false;
      checkPage();
      if (action === "load") {
        if (!result.record) throw Error("No hay versión guardada para este texto.");
        // Even the undone steps must match the base when loading.
        draftAt(result.record.changes, result.record.changes.length);
        showVersion(result.record.changes, result.record.cursor);
      }
      version43 = result.record.version;
      editControls();
      el("editNote").textContent =
        action === "delete"
          ? "Versión eliminada del navegador."
          : action === "save"
            ? "Versión guardada en este navegador."
            : result.recovered
              ? "Versión recuperada de una copia anterior de esta página (el texto cambió en otra parte). Revísala y guárdala para asociarla al texto actual."
              : "Versión recuperada. La caché original se conserva.";
    } catch (e) {
      if (current === blocks) el("editNote").textContent = e.message;
    } finally {
      if (current === blocks) writing43 = false;
    }
  }
  function bindEdits() {
    el("editUndo").onclick = () => editAction(() => showVersion(history43, cursor43 - 1));
    el("editRedo").onclick = () => editAction(() => showVersion(history43, cursor43 + 1));
    el("editRestore").onclick = () => editAction(() => showVersion(history43, 0));
    el("editDelete").onclick = () => versionAction("delete");
    el("editSave").onclick = () => versionAction("save");
    el("editLoad").onclick = () => versionAction("load");
    el("editDownload").onclick = () => {
      try {
        checkPage();
        const data = {
          version: chrome.runtime.getManifest?.().version ?? null,
          formato: "folio-edicion",
          blocks: blocks.map((b) => ({
            original: b.text,
            originalRevisado: b.proof ?? b.text,
            traduccionInicial: b.initial ?? null,
            traduccionRevisada: b.edited ?? b.initial ?? null,
          })),
          changes: history43,
          cursor: cursor43,
        };
        const a = document.createElement("a");
        a.href = URL.createObjectURL(
          new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
        );
        a.download =
          "folio-edicion-" +
          (chrome.runtime.getManifest?.().version ?? "") +
          "-" +
          new Date().toISOString().slice(0, 10) +
          ".json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      } catch (e) {
        el("editNote").textContent = e.message;
      }
    };
  }
  async function noteProposal(p) {
    const b = blocks[p.index];
    try {
      const r = await send({
        type: "reportSave",
        kind: "ai",
        note: `Auditoría IA${p.unverified ? ", cita no literal" : ""} (${editLabels[p.type] || p.type || "?"}): «${p.quote}» → «${p.replacement || "(eliminar)"}». Motivo: ${p.reason || "—"}`,
        source: b.text,
        translation: b.translated?.textContent || "",
      });
      p.noted = true;
      el("editProgress").textContent = `Anotada (${r.count} anotaciones en total).`;
      return true;
    } catch (e) {
      el("editProgress").textContent = "No se anotó: " + (e.message || e);
      return false;
    }
  }
  function editorialRender() {
    const box = el("editResults");
    box.replaceChildren();
    editControls();
    for (const report of editorialReports) {
      const title = document.createElement("strong");
      title.textContent = report.title;
      box.append(title);
      const details = document.createElement("pre");
      details.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;font:inherit";
      details.textContent = report.text;
      box.append(details);
      const pending = (report.proposals || []).filter((x) => x.kind === "audit" && !x.noted);
      if (pending.length) {
        const all = document.createElement("button");
        all.textContent = `Anotar las ${pending.length} propuestas (sin coste)`;
        all.onclick = async () => {
          all.disabled = true;
          for (const x of pending) if (!(await noteProposal(x))) break;
          editorialRender();
        };
        box.append(all);
      }
      for (const proposal of report.proposals || []) {
        const { kind, index, quote, replacement } = proposal,
          b = blocks[index];
        const value = kind === "source" ? (b.proof ?? b.text) : (b.edited ?? b.initial);
        const line = document.createElement("p"),
          accept = document.createElement("button"),
          reject = document.createElement("button");
        line.textContent =
          (proposal.unverified ? "Sin verificar · " : "") +
          (proposal.overlap ? "Alternativas " + proposal.overlap + " · elige una · " : "") +
          "Bloque " +
          (index + 1) +
          " · " +
          quote +
          " → " +
          (replacement || "(eliminar)") +
          " ";
        accept.textContent = kind === "source" ? "Aplicar a copia" : "Aplicar a traducción";
        accept.disabled =
          (!!proposal.local && proposal.base !== value) ||
          !!proposal.rejected ||
          (!!proposal.overlap && proposal.base !== value) ||
          history43
            .slice(0, cursor43)
            .some(
              (c) =>
                c.kind === kind &&
                c.index === index &&
                c.quote === quote &&
                c.replacement === replacement,
            ) ||
          !value?.includes(quote) ||
          value.indexOf(quote) !== value.lastIndexOf(quote);
        accept.onclick = () =>
          editAction(() => {
            if (
              history43.length > cursor43 &&
              !confirm("Esta corrección reemplazará la rama de cambios deshechos. ¿Continuar?")
            )
              throw Error("Sin cambios.");
            const current = kind === "source" ? (b.proof ?? b.text) : (b.edited ?? b.initial);
            if (current !== value || (proposal.local && current !== proposal.base))
              throw Error("Propuesta desactualizada.");
            showVersion(
              [
                ...history43.slice(0, cursor43),
                { kind, index, quote, replacement, before: current },
              ],
              cursor43 + 1,
            );
          });
        reject.textContent = proposal.rejected ? "Recuperar propuesta" : "Descartar";
        reject.onclick = () => {
          proposal.rejected = !proposal.rejected;
          editorialRender();
        };
        // Unverified findings can be noted for review but never applied.
        line.append(...(proposal.unverified ? [] : [accept]), reject);
        if (kind === "audit") {
          const note = document.createElement("button");
          note.textContent = proposal.noted ? "Anotada" : "Anotar";
          note.disabled = !!proposal.noted;
          note.onclick = async () => {
            note.disabled = true;
            await noteProposal(proposal);
            editorialRender();
          };
          line.append(note);
        }
        box.append(line);
      }
    }
    el("editExport").disabled = !editorialReports.length;
  }
  function checkTeachingTitles(rows) {
    const seen = { male: null, female: null },
      notes = [];
    for (const [i, b] of rows.entries()) {
      const t = b.translated?.textContent || "";
      const match = t.match(
        /\b(?:el (?:docente|profesor|tutor)|la (?:docente|profesora|tutora))\b/iu,
      );
      if (!match || !/(?:\bteacher\b|\bprofessor\b|\bacademic advis[oe]r\b)/iu.test(b.text))
        continue;
      const male = /^el /iu.test(match[0]),
        other = seen[male ? "female" : "male"];
      if (other)
        notes.push(
          "Bloques " +
            other.i +
            " y " +
            (i + 1) +
            " · «" +
            other.text +
            "» y «" +
            match[0] +
            "». Comprueba si se trata de la misma persona y revisa la concordancia.",
        );
      seen[male ? "male" : "female"] = { i: i + 1, text: match[0] };
      if (notes.length === 3) break;
    }
    return notes;
  }
  // Only offer literal, unique spans. Each change goes through the regular history.
  function checkIdioms(source, target, index, lines, proposals) {
    const suggest = (pattern, replacement, why) => {
      const m = target.match(pattern);
      if (!m) return;
      const quote = m[0],
        next = typeof replacement === "function" ? replacement(m) : replacement;
      lines.push("Bloque " + (index + 1) + " · " + why + " «" + quote + "» → «" + next + "».");
      if (target.indexOf(quote) === target.lastIndexOf(quote))
        proposals.push({
          kind: "audit",
          index,
          quote,
          replacement: next,
          base: target,
          local: true,
        });
      else lines.push("Cita repetida. Revisa el bloque manualmente.");
    };
    if (/\bcombat power (?:was|is) (?:absurdly )?broken\b/i.test(source))
      suggest(
        /\bpoder de combate (estaba|está) (absurdamente )?roto\b/u,
        (m) =>
          "poder de combate " + (m[1] === "estaba" ? "era" : "es") + " " + (m[2] || "") + "alto",
        "En la jerga de juegos, «broken» puede indicar una ventaja excesiva.",
      );
    if (
      /\bsustain\b/i.test(source) &&
      /\b(?:burst damage|lifesteal|combat skills?)\b/i.test(source)
    )
      suggest(
        /\bsostenibilidad\b/u,
        "capacidad de mantenerse en combate",
        "Comprueba si «sustain» alude a resistir o recuperarse durante la pelea.",
      );
    if (/\bcrew\b/i.test(source) && /\bstandard assignments\b/i.test(source))
      suggest(
        /\beran asignaciones estándar\b/u,
        "formaban parte de la dotación habitual",
        "Comprueba si se refiere al personal habitual del barco.",
      );
    if (/\b(?:pulse|heart) skipped a beat\b/i.test(source))
      suggest(
        /\bEl pulso de ([\p{Lu}][\p{L}’'-]*(?: [\p{Lu}][\p{L}’'-]*){0,3}) se saltó un latido\b/u,
        (m) => "A " + m[1] + " le dio un vuelco el corazón",
        "Comprueba si expresa una reacción emocional.",
      );
    if (
      /\bclosing the gate to beat the dog\b/i.test(source) &&
      /cerrar la puerta para golpear al perro/i.test(target)
    )
      lines.push(
        "Bloque " +
          (index + 1) +
          " · El título podría aludir a encerrar al enemigo para atacarlo. Comprueba si conviene conservar la imagen del perro.",
      );
  }
  // 0.4.23: a short narration beat before the dialogue («Li Feng smiled thinly. "…"») that is
  // missing from a translation starting straight with the dialogue. Returns the beat or "".
  function missingBeat(source, target) {
    // 0.4.25: también puntuación y comillas chinas (。！？，：；「『“).
    const m = String(source)
      .trim()
      .match(/^([^"“”«»「」『』\n]{2,200}?[.!?…,:;。！？，：；])\s*["“«「『]/u);
    if (!m || !/\p{L}/u.test(m[1])) return "";
    const t = String(target).trim();
    if (!/^[—–«"“]/u.test(t)) return "";
    // A second dash or a line of narration means the beat was moved, not dropped.
    if ((t.match(/[—–]/gu) || []).length > 1 || /\n\s*[^—–«"“\s]/u.test(t)) return "";
    return m[1].trim();
  }
  function editorialLocal() {
    if (busy) return;
    if (!counts()) {
      el("editHint").textContent = "Traduce al menos un bloque antes de comprobar su formato.";
      return;
    }
    const { lines, proposals } = localFindings();
    editorialReports = editorialReports.filter((r) => !r.local);
    editorialReports.push({
      local: true,
      proposals,
      title: "Comprobación local (sin API)",
      text:
        (lines.length ? lines.join("\n") : "No se detectaron indicios con estas reglas.") +
        "\nSon avisos heurísticos, no una auditoría de fidelidad.",
    });
    editorialRender();
  }
  // Comprobaciones locales y gratuitas sobre los bloques traducidos. Las usan «Comprobar formato
  // gratis» y el diario de traducción (0.4.26).
  function localFindings() {
    const proposals = [],
      lines = checkTeachingTitles(blocks);
    for (const [i, b] of blocks.entries()) {
      const t = b.translated?.textContent;
      if (!t) continue;
      checkIdioms(b.text, t, i, lines, proposals);
      const beat = missingBeat(b.text, t);
      if (beat)
        lines.push(
          `Bloque ${i + 1} · Posible narración omitida antes del diálogo: «${beat.length > 80 ? beat.slice(0, 80) + "…" : beat}».`,
        );
      if (
        /\b(?:his|her|their|my|our|your) first (?:real )?kill\b/i.test(b.text) &&
        /\b(?:su|mi|tu|nuestra) primera muerte\b/i.test(t)
      )
        lines.push(
          "Bloque " +
            (i + 1) +
            " · Revisa «primera muerte». El original habla de matar por primera vez. Comprueba quién realizó la acción.",
        );
      const nums = (x) =>
        [...x.matchAll(/\b\d+(?:[.,]\d+)*\b/g)]
          .map((m) => m[0])
          .sort()
          .join("|");
      if (
        /\b(?:esas|estas|las|unas|aquellas)\s+(?:(?:\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|veinte|treinta|cien|mil)\s+)?(?:taeles|pesos|euros|dólares|kilómetros|metros|litros)\b|\b(?:esos|estos|los|unos|aquellos)\s+(?:(?:\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|veinte|treinta|cien|mil)\s+)?(?:monedas|libras|horas|semanas)\b/iu.test(
          t,
        )
      )
        lines.push("Bloque " + (i + 1) + " · Revisa la concordancia de la cantidad con su unidad.");
      if (nums(b.text) !== nums(t))
        lines.push(`Bloque ${i + 1}: cifras distintas; comprobar equivalencias y formato.`);
      for (const [a, z] of [
        ["¿", "?"],
        ["¡", "!"],
        ["«", "»"],
      ])
        if (t.split(a).length !== t.split(z).length)
          lines.push(`Bloque ${i + 1}: signos ${a} ${z} no equilibrados; revisar contexto.`);
      if (/ {2,}|\s+[,.!?;:]/u.test(t))
        lines.push(`Bloque ${i + 1}: posible espaciado incorrecto.`);
    }
    return { lines, proposals };
  }
  // --- Diario de traducción (0.4.26) --------------------------------------------------------
  // Al terminar cada tanda se guarda un registro local: coste, errores, avisos, hallazgos de las
  // comprobaciones gratuitas y fragmentos de muestra (todos los que tienen aviso, hasta 15, y 3
  // más al azar). Se descarga desde el panel o desde Configuración.
  function journalSnapshot() {
    return {
      calls: totals.calls,
      ok: totals.okCalls,
      cached: totals.cached,
      mem: totals.memCalls,
      memTokens: totals.memTokens,
      edit: totals.editCalls,
      cost: totals.cost,
      issues: totals.issues.length,
      known: { ...totals.known },
    };
  }
  function journalRecord(kind, snap, extra = {}) {
    let findings = [];
    try {
      findings = counts() ? localFindings().lines : [];
    } catch {}
    const why = new Map();
    const flag = (n, reason) => {
      if (!(n >= 1 && n <= blocks.length) || !blocks[n - 1].translated) return;
      why.set(n, [...(why.get(n) || []), reason]);
    };
    for (const line of findings) {
      const n = Number(line.match(/^Bloque (\d+)/)?.[1]);
      flag(n, line.replace(/^Bloque \d+\s*[·:]\s*/, ""));
    }
    for (const b of totals.stale) flag(blocks.indexOf(b) + 1, "No usa el glosario actual");
    for (const n of totals.joined) flag(n, "Línea de diálogo unida a la siguiente");
    const flagged = [...why.keys()].slice(0, 15);
    const rest = blocks
      .map((b, i) => i + 1)
      .filter((n) => blocks[n - 1].translated && !why.has(n));
    for (let k = 0; k < 3 && rest.length; k++) {
      const n = rest.splice(Math.floor(Math.random() * rest.length), 1)[0];
      flagged.push(n);
      why.set(n, ["Muestra al azar"]);
    }
    const u = totals.known;
    return {
      kind,
      url: jobUrl || liveUrl(),
      chapter: (() => {
        try {
          return chapterLabel(jobUrl || liveUrl());
        } catch {
          return null;
        }
      })(),
      title: blocks.find((b) => /^\s*(?:chapter|cap[ií]tulo|ch\.?)\s*\d+/i.test(b.text))?.text.slice(0, 160) ?? blocks[0]?.text.slice(0, 160) ?? null,
      result: {
        state: extra.state ?? null,
        blocks: blocks.length,
        translated: counts(),
        chars: blocks.reduce((n, b) => n + b.text.length, 0),
        seconds: extra.seconds ?? null,
        selection: selectionMode,
      },
      settings: extra.settings || {},
      usage: {
        calls: totals.calls - snap.calls,
        valid: totals.okCalls - snap.ok,
        cached: totals.cached - snap.cached,
        input: u.input - snap.known.input,
        output: u.output - snap.known.output,
        reasoning: u.reasoning - snap.known.reasoning,
        total: u.total - snap.known.total,
        memoryCalls: totals.memCalls - snap.mem,
        memoryTokens: totals.memTokens - snap.memTokens,
        editorialCalls: totals.editCalls - snap.edit,
        editorialTokens: extra.editorialTokens ?? 0,
        cost: totals.costKnown ? Number((totals.cost - snap.cost).toFixed(6)) : null,
      },
      errors: [...(extra.errors || []), ...totals.issues.slice(snap.issues)].filter(Boolean),
      warnings: (extra.warnings || []).filter(Boolean),
      findings: findings.slice(0, 40),
      memory: extra.memory ?? null,
      editorial: extra.editorial ?? null,
      samples: flagged.map((n) => ({
        n,
        why: why.get(n),
        source: blocks[n - 1].text,
        translation: blocks[n - 1].edited ?? blocks[n - 1].initial ?? blocks[n - 1].translated?.textContent ?? "",
      })),
    };
  }
  function journalSave(record) {
    // Nunca bloquea ni interrumpe la lectura: si falla, el diario simplemente no tiene esa tanda.
    send({ type: "journalAdd", record }).catch(() => {});
  }
  async function journalDownload() {
    const button = el("journalDownload");
    button.disabled = true;
    try {
      const data = await send({ type: "journalExport", days: 1 });
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `folio-diario-${data.periodo?.hasta || "hoy"}.json`;
      document.documentElement.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      el("journalInfo").textContent = data.resumen?.tandas
        ? `Diario descargado: ${data.resumen.tandas} ${data.resumen.tandas === 1 ? "tanda" : "tandas"}, ${data.resumen.anotaciones} ${data.resumen.anotaciones === 1 ? "anotación" : "anotaciones"}.`
        : "Hoy todavía no hay tandas registradas. Se descargó el archivo vacío.";
    } catch (e) {
      el("journalInfo").textContent = "No se pudo descargar el diario: " + e.message;
    } finally {
      button.disabled = false;
    }
  }
  async function editorialRun() {
    if (busy || writing43) return;
    const kind = el("editKind").value,
      group = editorialBatches(kind)[Number(el("editBatch").value)];
    if (!group || (kind === "audit" && counts() !== blocks.length)) return;
    const size = group.reduce(
      (n, b) => n + b.source.length + (kind === "audit" ? b.target.length : 0),
      0,
    );
    if (size > 8000) {
      el("editHint").textContent =
        "Este bloque y su traducción superan 8.000 caracteres; la auditoría bilingüe no está disponible para él. La corrección del original sí lo revisa por partes.";
      return;
    }
    if (
      !confirm(
        `Enviar ${group.length} bloques a Venice para ${kind === "source" ? "corregir el original" : "auditar la traducción"}. Máximo 1 llamada adicional con posible coste. No se aplicarán cambios automáticamente.`,
      )
    )
      return;
    const url = jobUrl;
    let token;
    busy = true;
    el("start").disabled = true;
    el("remember").disabled = true;
    el("close").disabled = true;
    el("editRun").disabled = true;
    el("editLocal").disabled = true;
    el("editHint").textContent = "Revisión editorial en curso…";
    el("mini").dataset.state = "memory";
    el("mini").textContent = "Folio · Revisando";
    const snap = journalSnapshot();
    let journalOn = false,
      editTokens = 0,
      editResult = null,
      editError = "";
    try {
      verify(blocks.map((b) => ({ b })));
      const j = await send({ type: "begin", editorial: true, selection: selectionMode });
      token = j.token;
      journalOn = j.journal !== false;
      rates = { input: j.inputRate ?? null, output: j.outputRate ?? null };
      const r = await send({
        type: "editorial",
        token,
        kind,
        items: group.map(({ source, target }) => ({ source, target })),
      });
      if (r.attempted) {
        totals.editCalls++;
        addCost(r.usage);
        editTokens = r.usage?.total ?? 0;
      }
      editResult = r;
      if (liveUrl() !== url)
        throw Error("Capítulo cambiado; informe no asociado al nuevo capítulo.");
      if (r.failed || r.limit)
        throw Error(
          (r.error || "Límite alcanzado") + " · tokens informados: " + (r.usage?.total ?? "—"),
        );
      const text = (r.issues || [])
        .map(
          (x) =>
            `Bloque ${group[x.id].index + 1} · ${editLabels[x.type] || x.type}${x.overlap ? " · Alternativas " + x.overlap : ""}\nAntes: ${x.quote}\nPropuesta: ${x.replacement || "(eliminar cita)"}\nMotivo: ${x.reason}`,
        )
        .join("\n\n");
      const loose = (r.unverified || []).filter((x) => group[x.id]),
        looseText = loose
          .map(
            (x) =>
              `Bloque ${group[x.id].index + 1} · ${editLabels[x.type] || x.type} · sin verificar\nCita: ${x.quote}\nPropuesta: ${x.replacement || "—"}\nMotivo: ${x.reason}`,
          )
          .join("\n\n");
      verify(blocks.map((b) => ({ b })));
      editorialReports.push({
        proposals: [
          ...r.issues,
          ...(kind === "audit" ? loose.map((x) => ({ ...x, unverified: true })) : []),
        ].map((x) => ({
          unverified: !!x.unverified,
          kind,
          index: group[x.id].index,
          quote: x.quote,
          replacement: x.replacement,
          overlap: x.overlap,
          type: x.type,
          reason: x.reason,
          base: kind === "source" ? group[x.id].source : group[x.id].target,
        })),
        title: `${kind === "source" ? "Corrección del original" : "Auditoría bilingüe"} · bloques ${group[0].index + 1}–${group.at(-1).index + 1}`,
        text: `${r.issues.length} propuestas verificadas literalmente · ${r.discarded} descartadas\nTokens: ${r.usage?.total ?? "—"} · razonamiento: ${r.usage?.reasoning ?? "—"}\n${r.diagnostics || ""}\n\n${text || "Sin propuestas válidas; esto no garantiza ausencia de errores."}${looseText ? "\n\nDescartadas porque la cita no coincide literalmente (puedes anotarlas para revisión):\n\n" + looseText : ""}`,
      });
      editorialRender();
      el("mini").textContent = "Folio · Revisión lista";
      el("mini").dataset.state = "done";
    } catch (e) {
      editError = e.message;
      editorialReports.push({
        title: `Revisión no completada · bloques ${group[0].index + 1}–${group.at(-1).index + 1}`,
        text: e.message + "\nNo se aplicaron cambios ni se reintentó automáticamente.",
      });
      editorialRender();
      el("mini").textContent = "Folio · Error editorial";
      el("mini").dataset.state = "error";
    } finally {
      if (journalOn && (totals.editCalls > snap.edit || editError))
        journalSave(
          journalRecord("editorial", snap, {
            state: editError || "Revisión completada",
            editorialTokens: editTokens,
            errors: [editError],
            warnings: [],
            settings: { kind, blocks: `${group[0].index + 1}-${group.at(-1).index + 1}` },
            editorial: editResult
              ? `${editResult.issues?.length ?? 0} propuestas verificadas · ${editResult.discarded ?? 0} descartadas · ${(editResult.unverified || []).length} sin verificar`
              : null,
          }),
        );
      if (token)
        try {
          await send({ type: "finish", token });
        } catch {}
      busy = false;
      el("close").disabled = false;
      el("start").disabled = counts() === blocks.length;
      el("remember").disabled =
        !memoryAvailable ||
        counts() !== blocks.length ||
        blocks.some((b) => b.edited != null && b.edited !== b.initial);
      el("editLocal").disabled = false;
      editorialRefresh();
      if (navPending) checkNavigation();
    }
  }
  function editorialExport() {
    const report = [
      `Folio Translate AI · Informe editorial\n${jobUrl ? chapterKey(jobUrl) : ""}\n`,
      ...editorialReports.map((r) => r.title + "\n" + r.text),
    ].join("\n\n");
    const u = URL.createObjectURL(new Blob([report], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = u;
    a.download = "folio-informe-editorial.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  }
  // 0.4.25: detectar párrafos que la página añade después de abrir el panel (carga diferida).
  // Antes el capítulo se daba por completo y la memoria se generaba con el texto parcial.
  const ours = (n) =>
    !!(n.nodeType === 1 ? n : n.parentElement)?.closest?.(
      ".folio-translation-v01,.folio-source-line,#folio-panel-v01",
    );
  function watch(root) {
    observer?.disconnect();
    grew = false;
    watchRoot = root;
    if (!root) return;
    observer ??= new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (!ours(n) && !ours(r.target) && /\p{L}/u.test(n.textContent || "")) {
            grew = true;
            return;
          }
    });
    observer.observe(root, { childList: true, subtree: true });
  }
  function growth() {
    grew = false;
    grewCheck = Date.now();
    let next;
    try {
      next = collect(false);
    } catch {
      return;
    }
    const known = new Map(blocks.map((b) => [b.e, b]));
    const merged = next.items.map((x) => {
      const b = known.get(x.e);
      return b && b.text === x.text ? b : x;
    });
    const added = merged.filter((b) => !blocks.includes(b));
    if (!added.length) return;
    // Solo se amplía si los bloques ya leídos siguen ahí y en el mismo orden.
    const kept = merged.filter((b) => blocks.includes(b));
    if (kept.length !== blocks.length || kept.some((b, i) => b !== blocks[i])) return;
    const appended = merged.slice(0, blocks.length).every((b, i) => b === blocks[i]);
    if (history43.length && !appended) {
      status("La página añadió texto en medio del capítulo. Guarda la edición y vuelve a abrir el panel.");
      return;
    }
    blocks = merged;
    const byEl = new Map(merged.map((b) => [b.e, b]));
    sequence = (next.sequence || merged).map((x) => byEl.get(x.e) || x);
    originalLayout = next.originalLayout;
    el("progress").max = blocks.length;
    el("progress").value = counts();
    el("start").disabled = busy;
    el("remember").disabled = true;
    const note =
      memoryState === "done"
        ? " La memoria de este capítulo se generó antes de que terminara de cargar; revísala en la biblioteca."
        : "";
    status(
      `El capítulo creció: ${added.length} ${added.length === 1 ? "bloque nuevo" : "bloques nuevos"}. Pulsa Iniciar para traducirlos.${note}`,
    );
    el("mini").dataset.state = "paused";
    el("mini").textContent = `Folio · ${counts()}/${blocks.length}`;
    editorialRefresh();
  }
  function open(selection, fromNav = false, prepared = null) {
    if (busy) {
      host.style.display = "block";
      toggleMin(false);
      return;
    }
    const next =
      prepared ||
      (() => {
        for (const b of blocks) b.e.classList.remove("folio-hidden-v01");
        try {
          return collect(selection);
        } finally {
          render();
        }
      })();
    if (
      !selection &&
      !fromNav &&
      host &&
      blocks.length &&
      !selectionMode &&
      jobUrl === liveUrl() &&
      next.items.length === blocks.length &&
      blocks.every((b, i) => b.e === next.items[i].e && b.text === next.items[i].text)
    ) {
      host.style.display = "block";
      toggleMin(false);
      return;
    }
    if (!selection && !ready(next.items))
      throw Error("El capítulo todavía no tiene narración visible. Espera a que cargue.");
    if (!next.items.length)
      throw Error("No se detectó texto compatible. Prueba seleccionando párrafos.");
    if (next.items.length > 1500)
      throw Error("Demasiados bloques detectados. Selecciona una sección más pequeña.");
    reset();
    editorialReports = [];
    cleanEdits();
    cancelPick();
    reportPicked = null;
    totals = newTotals();
    selectionMode = !!selection;
    memoryAvailable = false;
    blocks = next.items;
    sequence = next.sequence || next.items;
    originalLayout = next.originalLayout;
    jobUrl = liveUrl();
    watch(selection ? null : next.root);
    if (!fromNav) mode = "bilingual";
    if (!host) {
      host = document.createElement("div");
      host.id = "folio-panel-v01";
      host.style.cssText =
        "all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;width:min(355px,calc(100vw - 32px));display:block";
      shadow = host.attachShadow({ mode: "closed" });
      shadow.innerHTML = `<style>:host{color-scheme:light dark}*{box-sizing:border-box}[hidden]{display:none!important}#mini{box-shadow:0 4px 18px #0005;background:#2858a3;border-radius:24px;padding:10px 15px}#mini[data-state=memory]{background:#6b4a95}#mini[data-state=error]{background:#a83232}#mini[data-state=recovering]{background:#805b16}#mini[data-state=done]{background:#21774b}#mini[data-state=paused]{background:#536074}section{max-height:calc(100vh - 32px);overflow:auto;font:13px/1.45 system-ui,sans-serif;background:#182438;color:#eef4ff;border:1px solid #52627d;border-radius:12px;box-shadow:0 8px 30px #0005;padding:13px}header{display:flex;align-items:center;justify-content:space-between;gap:6px}strong{font-size:16px}button{font:inherit;font-weight:600;background:#2b3c58;color:#fff;border:1px solid #546687;border-radius:6px;padding:7px 9px;cursor:pointer}button:disabled{opacity:.45;cursor:default}button[aria-pressed=true],#start{background:#2858a3}#close{padding:3px 8px}p{margin:8px 0;white-space:pre-wrap;overflow-wrap:anywhere}small{color:#b9c7df}div.row{display:flex;gap:5px;margin:8px 0}div.row button{flex:1}progress{width:100%;height:10px;accent-color:#87b4ff}textarea,select{width:100%;font:inherit;background:#0f1828;color:inherit;border:1px solid #546687;border-radius:6px;padding:6px}label{display:block;margin-top:6px}</style><button id="mini" hidden title="Abrir panel">Folio</button><section id="panel" aria-label="Folio Translate AI"><header><strong>Folio Translate AI</strong><button id="min" title="Minimizar">−</button><button id="close" title="Restaurar original y cerrar">×</button></header><p id="info"></p><div class="row"><button data-mode="original">Original</button><button data-mode="bilingual">Bilingüe</button><button data-mode="translated">Traducido</button></div><progress id="progress" value="0"></progress><p id="status" role="status"></p><details id="statsBox"><summary>Detalles técnicos</summary><p id="statsProfile"></p><p id="stats"></p></details><details id="attempts" hidden><summary id="attemptCount"></summary><p id="attemptList"></p></details><div class="row"><button id="start">Iniciar / continuar</button><button id="stop" disabled>Detener</button></div><div class="row"><button id="remember" disabled>Generar memoria (+1 llamada)</button></div><div class="row"><button id="refreshStale" hidden>Retraducir con el glosario</button></div><p id="memoryInfo"></p><button id="autoNext" hidden>Autorizar próximos 3 capítulos</button><p id="navInfo"></p><div class="row"><button id="journalDownload" title="Coste, errores, avisos y fragmentos de muestra de hoy, para revisarlos">Descargar diario de hoy</button></div><p id="journalInfo"></p><details id="reportPanel"><summary>Anotar error (sin coste)</summary><label for="reportKind">Tipo</label><select id="reportKind" style="width:100%"><option value="odd">Suena raro o no se entiende</option><option value="translation">Sé cuál es el error</option><option value="format">Formato o diálogo</option><option value="bug">Fallo de la extensión</option></select><div class="row"><button id="reportPick">Elegir párrafo</button></div><p id="reportBlock"><small>Ningún párrafo elegido.</small></p><label for="reportNote">Nota (opcional; obligatoria si es un fallo)</label><textarea id="reportNote" rows="3" maxlength="1500"></textarea><div class="row"><button id="reportSave">Guardar anotación</button></div><p id="reportStatus" role="status"></p></details><details id="editorialPanel"><summary>Revisión editorial (opcional)</summary><p><small>Cada propuesta se aplica solo si la aceptas. Las correcciones no actualizan la memoria automáticamente.</small></p><div class="row"><button id="editLocal">Comprobar formato gratis</button></div><label for="editKind">Tipo de revisión</label><select id="editKind" style="width:100%"><option value="source">Corrección del original</option><option value="audit">Auditoría bilingüe</option></select><label for="editBatch">Lote</label><select id="editBatch" style="width:100%"></select><p id="editHint"></p><div class="row"><button id="editRun">Revisar con IA (+1)</button><button id="editExport" disabled>Exportar informe</button></div><p id="editProgress"></p><div class="row"><button id="editUndo">Deshacer</button><button id="editRedo">Rehacer</button><button id="editRestore">Restaurar</button></div>
<div class="row"><button id="editSave">Guardar versión</button><button id="editLoad">Cargar versión</button></div>
<small>El original se revisa en una copia. La traducción corregida se muestra aquí y en la página. Guarda antes de avanzar. La descarga contiene el texto de lectura.</small>
<p id="editNote" role="status"></p><button id="editDownload">Descargar edición JSON</button> <button id="editDelete">Borrar versión local</button>
<details><summary>Historial y original revisado</summary><div id="editHistory"></div><p id="editPreview"></p></details>
<div id="editResults"  aria-live="polite"></div></details><small>La IA puede generar cargos. Solo se envía texto al iniciar. Detener espera las solicitudes activas. Los intentos fallidos pueden generar cargos.</small></section>`;
      document.documentElement.append(host);
      bindEdits();
      el("start").onclick = () => run(false);
      el("refreshStale").onclick = refreshStale;
      el("journalDownload").onclick = journalDownload;
      el("reportPick").onclick = reportPick;
      el("reportSave").onclick = () => void reportSave();
      el("editKind").onchange = editorialRefresh;
      el("editorialPanel").ontoggle = editorialRefresh;
      el("editRun").onclick = () => void editorialRun();
      el("editLocal").onclick = editorialLocal;
      el("editExport").onclick = editorialExport;
      el("remember").onclick = () => {
        if (
          confirm(
            "Enviar original y traducción a Venice para generar memoria. Máximo una llamada adicional; puede generar cargos.",
          )
        )
          void run(false, true);
      };
      el("min").onclick = () => toggleMin(true);
      el("mini").onclick = () => toggleMin(false);
      el("stop").onclick = () => {
        autoRemaining = 0;
        updateAuto();
        stop = true;
        el("stop").disabled = true;
        status("Deteniendo después de las solicitudes activas…");
      };
      el("close").onclick = () => {
        autoRemaining = 0;
        navPending = null;
        navStable = null;
        cancelPick();
        reset();
        watch(null);
        unwrapLines();
        sequence = [];
        host.style.display = "none";
        void send({ type: "disarm" }).catch(() => {});
      };
      el("autoNext").onclick = () => {
        if (autoRemaining) {
          autoRemaining = 0;
          updateAuto();
          return;
        }
        if (
          confirm(
            "Autorizar traducción automática de hasta 3 capítulos siguientes en esta pestaña, con el límite de solicitudes por tanda configurado y, si está activada, 1 llamada de memoria por capítulo. Puede generar cargos. Se cancela al cerrar, detener o recargar.",
          )
        ) {
          autoScope = scopeOf(jobUrl);
          if (autoScope) {
            autoRemaining = 3;
            updateAuto();
          }
        }
      };
      for (const x of shadow.querySelectorAll("[data-mode]"))
        x.onclick = () => {
          mode = x.dataset.mode;
          render();
        };
    }
    host.style.display = "block";
    toggleMin(fromNav ? minimized : false);
    el("info").textContent =
      `${blocks.length} bloques · ${blocks.reduce((n, b) => n + b.text.length, 0).toLocaleString("es")} caracteres.\n${selection ? "Se traducirán los bloques completos que contienen la selección." : "Detección automática; puede incluir texto ajeno al capítulo."}`;
    el("progress").max = blocks.length;
    el("progress").value = 0;
    el("reportBlock").textContent = "Ningún párrafo elegido.";
    editorialRender();
    editorialRefresh();
    el("start").disabled = false;
    el("stop").disabled = true;
    el("mini").dataset.state = "idle";
    el("mini").textContent = "Folio";
    status("Buscando traducciones locales sin coste…");
    render();
    el("navInfo").textContent = fromNav ? "Nuevo capítulo detectado." : " ";
    if (!watchTimer) watchTimer = setInterval(checkNavigation, 250);
    void run(true).then(() => {
      if (
        fromNav &&
        navigation === "auto" &&
        autoRemaining > 0 &&
        autoScope === scopeOf(jobUrl) &&
        !navPending &&
        liveUrl() === jobUrl &&
        el("mini").dataset.state !== "error"
      ) {
        autoRemaining--;
        updateAuto();
        if (counts() !== blocks.length || (memoryAvailable && memoryState === "new"))
          void run(false);
      }
    });
  }
  function updateAuto() {
    if (!shadow) return;
    el("autoNext").textContent = autoRemaining
      ? `Desactivar automático (${autoRemaining} capítulos restantes)`
      : "Autorizar próximos 3 capítulos";
  }
  function ready(items) {
    const body = items.filter((b) => !/^H[1-6]$/.test(b.e.tagName));
    return (
      body.length > 0 &&
      !body.some(
        (b) =>
          /^(?:loading(?: chapter| content)?|cargando(?: capítulo| contenido)?|please wait|正在加载|加载中)[. …!！]*$/iu.test(
            b.text,
          ) || b.e.closest("[aria-busy=true]"),
      )
    );
  }
  function checkNavigation() {
    if (!chrome.runtime?.id) {
      clearInterval(watchTimer);
      watch(null);
      cancelPick();
      reset();
      unwrapLines();
      host?.remove();
      style.remove();
      return;
    }
    if (!host || host.style.display === "none" || selectionMode) return;
    if (navigation === "manual") {
      if (grew && !busy && !writing43 && !navPending && Date.now() - grewCheck > 900) growth();
      return;
    }
    const url = liveUrl();
    if (
      !navPending &&
      url === jobUrl &&
      !blocks.some((b) => !b.e.isConnected || b.e.textContent !== b.raw)
    ) {
      if (grew && !busy && !writing43 && !selectionMode && Date.now() - grewCheck > 900) growth();
      return;
    }
    if (
      !navPending &&
      url !== jobUrl &&
      chapterKey(url) === chapterKey(jobUrl) &&
      !blocks.some(changed) &&
      !busy
    ) {
      jobUrl = url;
      return;
    }
    if (autoRemaining && (!consecutive(jobUrl, url) || scopeOf(url) !== autoScope)) {
      autoRemaining = 0;
      updateAuto();
    }
    if (!navPending || navPending.url !== url) {
      navPending = { url, old: fingerprint(blocks), at: Date.now() };
      navStable = null;
      if (busy) {
        stop = true;
        return;
      }
      reset();
      watch(null);
      cancelPick();
      reportPicked = null;
      unwrapLines();
      el("start").disabled = true;
      el("remember").disabled = true;
      el("progress").value = 0;
      status("Esperando contenido del nuevo capítulo…");
      el("mini").textContent = "Folio · cambiando capítulo";
    }
    if (busy) return;
    // Old translated nodes may remain in an SPA if it reused headings/paragraphs.
    if (blocks.length) reset();
    if (!host.isConnected) document.documentElement.append(host);
    let next;
    try {
      next = collect(false);
    } catch {
      return;
    }
    const sig = fingerprint(next.items);
    if (!ready(next.items) || sig === "[]" || (sig === navPending.old && jobUrl !== url)) {
      navStable = null;
      return;
    }
    if (navStable?.sig !== sig) {
      navStable = { sig, at: Date.now() };
      return;
    }
    if (Date.now() - navStable.at < 500) return;
    navPending = null;
    navStable = null;
    try {
      open(false, true, next);
    } catch (e) {
      status(e.message);
    }
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!["folio-open", "folio-resume"].includes(m.type) || sender.id !== chrome.runtime.id) return;
    try {
      if (m.type === "folio-resume" && host && host.style.display !== "none") {
        reply({ ok: true });
        return;
      }
      open(m.selection);
      reply({ ok: true });
    } catch (e) {
      reply({ ok: false, error: e.message });
    }
  });
})();
