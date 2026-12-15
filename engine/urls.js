// Reglas de direcciones de Folio (0.4.25). Un solo archivo para el service worker, Configuración
// y el lector: memory.js lo importa como módulo y el lector lo inyecta antes de content.js como
// script clásico. La app web lo usa igual (0.4.27). Hasta la 0.4.24 content.js llevaba una copia a mano de estas funciones.
//
// - novelKey: a qué novela pertenece una página (null si no se reconoce).
// - chapterKey: identidad estable de un capítulo (sin parámetros de seguimiento ni de vista).
// - chapterNumber: número de capítulo cuando la dirección lo dice; solo este permite el modo
//   automático, que exige capítulos consecutivos.
// - chapterOrder: número o, si el sitio usa identificadores crecientes (Royal Road, AO3,
//   Scribble Hub, Kakuyomu…), ese identificador. Sirve para ordenar resúmenes, no para avanzar.
globalThis.FolioUrls ??= (() => {
  // Parámetros que no cambian el capítulo: seguimiento, sesión, recomendación y presentación.
  // `sid` se conserva a propósito: en los archivos eFiction identifica la historia.
  const DROPPED = new Set([
    "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "igshid", "twclid",
    "mc_cid", "mc_eid", "_ga", "_gl", "_hsenc", "_hsmi", "ref", "ref_src", "ref_url", "referrer",
    "referer", "share", "shared", "si", "spm", "scm", "ved", "ei", "sessionid", "session_id",
    "phpsessid", "jsessionid", "from", "via", "source", "src", "s_cid", "trk",
    "view", "vista", "mode", "theme", "layout", "font", "fontsize", "font_size", "dark",
    "darkmode", "night", "amp",
  ]);
  // Primer segmento de ruta que suele preceder al identificador de la obra.
  const ROOTS = new Set([
    "book", "books", "novel", "novels", "story", "stories", "works", "read", "fiction",
    "fictions", "b", "txt",
  ]);
  // Último segmento con aspecto de capítulo: chapter-12, ch_3, ri-chapter-1, capitulo-5, ep12.
  const CHAPTER_SEGMENT =
    /(?:^|[-_])(?:chapter|chap|ch|cap[ií]tulo|episode|ep)[-_ ]?(\d+(?:\.\d+)?)(?=$|[-_ .])/i;
  const host = (u) => u.hostname.replace(/^(?:www|m)\./, "");
  const segments = (u) =>
    u.pathname
      .split("/")
      .filter(Boolean)
      .map((x) => {
        try {
          return decodeURIComponent(x);
        } catch {
          return x;
        }
      });
  function parse(url) {
    try {
      const u = new URL(url);
      return /^https?:$/.test(u.protocol) ? u : null;
    } catch {
      return null;
    }
  }
  function novelKey(url) {
    const u = parse(url);
    if (!u) return null;
    const h = host(u),
      p = u.pathname.split("/").filter(Boolean);
    // FanFiction.net y FictionPress: /s/{historia}/{capítulo}/{título}
    if (/^(?:fanfiction\.net|fictionpress\.com)$/.test(h) && p[0] === "s" && /^\d+$/.test(p[1] || ""))
      return p.length >= 3 ? u.origin + "/s/" + p[1] : null;
    // Syosetu: /{código}/{capítulo}/
    if (/(?:^|\.)syosetu\.com$/.test(h) && /^n\d+[a-z]+$/i.test(p[0] || ""))
      return p.length >= 2 ? u.origin + "/" + p[0] : null;
    if (ROOTS.has(p[0]) && p[1] && p.length >= 3) return u.origin + "/" + p.slice(0, 2).join("/");
    // Genérico: /{obra}/chapter-12, /{obra}/{sub}/capitulo-3.html…
    const last = segments(u).at(-1) || "";
    if (p.length >= 2 && CHAPTER_SEGMENT.test(last.replace(/\.html?$/i, "")))
      return u.origin + "/" + p.slice(0, -1).join("/");
    return null;
  }
  function chapterKey(url) {
    const u = new URL(url);
    u.hash = "";
    const kept = [...u.searchParams].filter(([k]) => {
      const name = k.toLowerCase();
      return !name.startsWith("utm_") && !DROPPED.has(name);
    });
    kept.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0));
    u.search = new URLSearchParams(kept).toString();
    u.pathname = u.pathname.replace(/\/$/, "");
    return u.href;
  }
  // Clave anterior a la 0.4.24. Solo se usa para encontrar traducciones ya pagadas en la caché.
  function legacyChapterKey(url) {
    const u = new URL(url);
    u.hash = "";
    const q = new URLSearchParams();
    for (const k of [
      "volume",
      "vol",
      "volume_id",
      "part",
      "book_id",
      "chapter",
      "chapter_id",
      "chapterId",
      "ch",
      "episode",
    ])
      if (u.searchParams.has(k)) q.set(k, u.searchParams.get(k));
    u.search = q.toString();
    u.pathname = u.pathname.replace(/\/$/, "");
    return u.href;
  }
  // Sitios cuyo «/chapter/{n}» es un identificador interno, no el número del capítulo.
  const ID_SITES = /^(?:royalroad\.com|scribblehub\.com)$/;
  function chapterNumber(url) {
    const u = parse(url);
    if (!u) return null;
    for (const k of ["chapter", "ch", "episode"]) {
      const v = u.searchParams.get(k);
      if (v) return /^\d+(?:\.\d+)?$/.test(v) ? Number(v) : null;
    }
    const h = host(u),
      p = segments(u);
    if (/^(?:fanfiction\.net|fictionpress\.com)$/.test(h) && p[0] === "s")
      return /^\d+$/.test(p[2] || "") ? Number(p[2]) : null;
    if (/(?:^|\.)syosetu\.com$/.test(h) && /^n\d+[a-z]+$/i.test(p[0] || ""))
      return /^\d+$/.test(p[1] || "") ? Number(p[1]) : null;
    if (ID_SITES.test(h)) return null;
    const last = (p.at(-1) || "").replace(/\.html?$/i, "");
    const own = last.match(CHAPTER_SEGMENT);
    if (own) return Number(own[1]);
    const path = "/" + p.join("/").replace(/\.html?$/i, "");
    const m = path.match(/\/(?:chapter|capitulo|capítulo|chap|episode|ch)[-_/ ]*(\d+(?:\.\d+)?)(?=$|[-_ ])/i);
    return m ? Number(m[1]) : null;
  }
  // Identificadores crecientes de cada sitio: ordenan, pero no dicen cuál es el siguiente.
  function siteOrder(u) {
    const h = host(u),
      p = segments(u);
    const after = (name) => {
      const i = p.indexOf(name);
      return i >= 0 && /^\d+$/.test(p[i + 1] || "") ? Number(p[i + 1]) : null;
    };
    if (h === "royalroad.com" || h === "scribblehub.com") return after("chapter");
    if (h === "archiveofourown.org") return after("chapters");
    if (h === "kakuyomu.jp") return after("episodes");
    if (p[0] === "txt" && p.length >= 3 && /^\d+$/.test(p[2].replace(/\.html?$/i, "")))
      return Number(p[2].replace(/\.html?$/i, ""));
    return null;
  }
  function chapterOrder(url) {
    const n = chapterNumber(url);
    if (n !== null) return n;
    const u = parse(url);
    return u ? siteOrder(u) : null;
  }
  function axisValue(url, name) {
    const u = parse(url);
    if (!u) return null;
    const keys = name === "vol" ? ["volume", "vol", "volume_id"] : ["part"];
    return (
      keys.map((k) => u.searchParams.get(k)).find((x) => x !== null) ??
      u.pathname.match(name === "vol" ? /\/(?:vol(?:ume)?)[-_ ]*([^/]+)/i : /\/part[-_ ]*([^/]+)/i)?.[1] ??
      null
    );
  }
  function axis(url, name) {
    const value = axisValue(url, name);
    return value == null ? null : /^\d+$/.test(value) ? Number(value) : NaN;
  }
  function compareChapters(a, b) {
    if (chapterOrder(a) == null || chapterOrder(b) == null) return NaN;
    for (const [x, y] of [
      [axis(a, "vol"), axis(b, "vol")],
      [chapterOrder(a), chapterOrder(b)],
      [axis(a, "part"), axis(b, "part")],
    ]) {
      if (x === y) continue;
      return x == null || y == null ? NaN : x - y;
    }
    return 0;
  }
  // Etiqueta legible. Incluye volumen y parte para que «cap. 1» de dos volúmenes no se confunda.
  function chapterLabel(url) {
    const n = chapterNumber(url);
    if (n !== null) {
      const vol = axisValue(url, "vol"),
        part = axisValue(url, "part");
      return (vol != null ? "vol. " + vol + " · " : "") + "cap. " + n + (part != null ? " · parte " + part : "");
    }
    try {
      const u = new URL(url);
      return decodeURIComponent(u.pathname.split("/").filter(Boolean).at(-1)) + (u.search || "");
    } catch {
      return url || "Sin registro";
    }
  }
  return Object.freeze({
    novelKey,
    chapterKey,
    legacyChapterKey,
    chapterNumber,
    chapterOrder,
    axis,
    compareChapters,
    chapterLabel,
  });
})();
