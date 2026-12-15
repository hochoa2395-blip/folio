// Pruebas de la 0.4.24 sin navegador: node tests/unit.test.mjs
// Cubren el arranque en Chrome < 140 (N1), la identidad de capítulos (F03), el límite de
// resúmenes (F01), la validación y fusión de copias (F04) y la recuperación de ediciones (N6).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (f) => import(pathToFileURL(path.join(root, f)).href);
const M = await load("engine/memory.js"),
  E = await load("engine/editorial.js");
let ok = 0,
  failed = 0;
function t(id, name, actual, expected) {
  const pass = same(actual, expected);
  pass ? ok++ : failed++;
  console.log(id, pass ? "OK   " : "FALLO", name, pass ? "" : JSON.stringify({ actual, expected }).slice(0, 400));
}
const novel = "https://x.test/novel/demo",
  ch = (n) => `${novel}/chapter-${n}`;

// --- N1: Chrome 116–139 no tiene storage.local.setAccessLevel ---------------------------------
{
  const listeners = [];
  const area = () => {
    const data = {};
    return {
      QUOTA_BYTES: 10485760,
      get: async (k) => (k == null ? { ...data } : Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, data[x]]))),
      set: async (o) => Object.assign(data, o),
      remove: async () => {},
    };
  };
  const local = area(),
    session = { ...area(), setAccessLevel: async () => {} };
  globalThis.chrome = {
    storage: { local, session, onChanged: { addListener() {} } },
    runtime: {
      id: "x",
      getURL: (p) => "chrome-extension://x/" + p,
      getManifest: () => JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")),
      onMessage: { addListener: (f) => listeners.push(f) },
      onInstalled: { addListener() {} },
    },
    tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  let loaded = true;
  try {
    await import(pathToFileURL(path.join(root, "worker.js")).href + "?n1");
  } catch {
    loaded = false;
  }
  t("N1a", "El service worker carga sin setAccessLevel", loaded, true);
  const reply = await new Promise((resolve) =>
    listeners[0](
      { type: "begin", token: "", url: ch(1) },
      { id: "x", frameId: 0, tab: { id: 3 }, url: ch(1) },
      resolve,
    ),
  );
  t("N1b", "Responde con un aviso de versión de Chrome", [reply.ok, /Chrome 140/.test(reply.error)], [false, true]);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  t("N1c", "El manifiesto declara Chrome 140", manifest.minimum_chrome_version, "140");
}

// --- F03: identidad de capítulo --------------------------------------------------------------
t("F03a", "?id=1 y ?id=2 son capítulos distintos", M.chapterKey(novel + "/view?id=1") !== M.chapterKey(novel + "/view?id=2"), true);
t(
  "F03b",
  "Se descartan parámetros de seguimiento y el fragmento",
  M.chapterKey(ch(3) + "/?utm_source=x&fbclid=y&ref=z#top"),
  ch(3),
);
t("F03c", "El orden de los parámetros no cambia la clave", M.chapterKey(novel + "/r?b=2&a=1"), M.chapterKey(novel + "/r?a=1&b=2"));
t("F03d", "sid (identificador de historia en eFiction) se conserva", M.chapterKey("https://x.test/viewstory.php?sid=12&chapter=3"), "https://x.test/viewstory.php?chapter=3&sid=12");
t("F03e", "La clave antigua se mantiene para la caché", M.legacyChapterKey(novel + "/view?id=1&chapter=2"), novel + "/view?chapter=2");
t(
  "F03f",
  "content.js ya no lleva copia propia de las reglas de direcciones",
  /function (?:chapterKey|novelKey|chapterNumber)\(/.test(fs.readFileSync(path.join(root, "content.js"), "utf8")),
  false,
);

// --- F01: sin tope de 80 resúmenes ------------------------------------------------------------
{
  let e = M.cleanEntry();
  for (let i = 1; i <= 300; i++)
    e = M.mergeMemory(e, { terms: [], summary: "R" + i, facts: "", warnings: [], source: "" }, ch(i));
  t("F01a", "Se conservan los 300 resúmenes", e.chapters.length, 300);
  t("F01b", "El capítulo 1 sigue completado", M.memoryState(e, ch(1)), "done");
  t(
    "F01c",
    "La sesión solo recibe los dos resúmenes anteriores",
    M.priorSummaries(e.chapters, ch(150)).map((c) => c.summary),
    ["R149", "R148"],
  );
  const bigAttempts = M.cleanEntry({ attempts: Array.from({ length: 2500 }, (_, i) => ch(i + 1)) });
  t("F01d", "Más de 2.000 intentos no se pierden", bigAttempts.attempts.length, 2500);
}

// --- F04: validación y fusión de copias -------------------------------------------------------
{
  const report = M.newImportReport();
  const lib = M.validateLibrary(
    {
      [novel]: {
        chapters: [
          { url: "https://x.test/novel/otra/chapter-5", summary: "DE OTRA", state: "done" },
          { url: ch(5), summary: "Propio", state: "done" },
        ],
        terms: Array.from({ length: 401 }, (_, i) => ({ source: "T" + i, target: "S" + i })),
      },
      [novel + "/mal"]: {},
    },
    report,
  );
  t("F04a", "Un resumen de otra novela no entra", lib[novel].chapters.map((c) => c.summary), ["Propio"]);
  t("F04b", "Se informa de lo descartado", report, { invalidKeys: 1, foreignItems: 1, droppedTerms: 1 });
  t("F04c", "El contexto de A no usa datos de B", M.contextualMemory(lib[novel], ["x"], "", ch(6)).includes("DE OTRA"), false);

  const local = M.validateLibrary({
    [novel]: {
      terms: [{ source: "Alice", target: "Alicia" }],
      chapters: [
        { url: ch(2), summary: "Local 2", state: "done" },
        { url: ch(3), state: "failed", error: "x" },
      ],
    },
  });
  const backup = M.validateLibrary({
    [novel]: {
      terms: [
        { source: "Alice", target: "OTRA", history: [{ url: ch(1), count: 2 }] },
        { source: "Bob", target: "Roberto" },
      ],
      chapters: [
        { url: ch(1), summary: "Copia 1", state: "done" },
        { url: ch(2), summary: "Copia 2", state: "done" },
        { url: ch(3), summary: "Copia 3", state: "done" },
      ],
    },
    "https://x.test/novel/nueva": { chapters: [{ url: "https://x.test/novel/nueva/chapter-1", summary: "N", state: "done" }] },
  });
  const { library: merged, report: r } = M.mergeLibrary(local, backup);
  const byUrl = Object.fromEntries(merged[novel].chapters.map((c) => [c.url, c.summary]));
  t("F04d", "La copia restaura resúmenes en una novela existente", [byUrl[ch(1)], byUrl[ch(3)]], ["Copia 1", "Copia 3"]);
  t("F04e", "Lo local no se sobrescribe", [byUrl[ch(2)], merged[novel].terms.find((x) => x.source === "Alice").target], ["Local 2", "Alicia"]);
  t("F04f", "Se añaden términos nuevos e historial que faltaba", [
    merged[novel].terms.map((x) => x.source),
    merged[novel].terms[0].history.map((h) => h.url),
  ], [["Alice", "Bob"], [ch(1)]]);
  t("F04g", "Informe de la fusión", [r.added, r.merged, r.summaries, r.terms], [1, 1, 3, 1]);
  const again = M.mergeLibrary(merged, backup).report;
  t("F04h", "Importar dos veces no cambia nada", [again.added, again.merged, again.unchanged], [0, 0, 2]);
}

// --- N6: recuperación de ediciones -----------------------------------------------------------
{
  const changes = [
    { kind: "source", index: 1, quote: "smiled", replacement: "grinned", before: "She smiled." },
    { kind: "audit", index: 1, quote: "sonrió", replacement: "sonreía", before: "Ella sonrió." },
  ];
  const now = ["Views: 1,235", "Alice returned.", "She smiled."];
  const audits = ["Vistas: 1.235", "Alicia volvió.", "Ella sonrió."];
  const r = E.remapEdit(changes, now, audits);
  t("N6a", "El bloque editado se reubica aunque cambie otro bloque", r?.changes.map((c) => c.index), [2, 2]);
  t("N6b", "Sin el bloque editado no se recupera", E.remapEdit(changes, ["Alice returned."], ["Alicia volvió."]), null);
}

// --- 0.4.25 ---------------------------------------------------------------------------------
const C = await load("engine/core.js"),
  V = await load("tools/eval/eval-core.js"),
  { corpus } = await load("tools/eval/corpus.js");
{
  const sites = {
    "https://www.royalroad.com/fiction/21220/mother-of-learning/chapter/301778/1-good-morning-brother": ["https://www.royalroad.com/fiction/21220", null, 301778],
    "https://www.fanfiction.net/s/1234567/2/Some-Title": ["https://www.fanfiction.net/s/1234567", 2, 2],
    "https://novelbin.com/b/shadow-slave/chapter-12-nightmare": ["https://novelbin.com/b/shadow-slave", 12, 12],
    "https://novelfull.com/shadow-slave/chapter-3-x.html": ["https://novelfull.com/shadow-slave", 3, 3],
    "https://www.wuxiaworld.com/novel/renegade-immortal/ri-chapter-7": ["https://www.wuxiaworld.com/novel/renegade-immortal", 7, 7],
    "https://ncode.syosetu.com/n9669bk/5/": ["https://ncode.syosetu.com/n9669bk", 5, 5],
    "https://archiveofourown.org/works/12345/chapters/67890": ["https://archiveofourown.org/works/12345", null, 67890],
    "https://www.69shu.com/txt/12345/67890": ["https://www.69shu.com/txt/12345", null, 67890],
    "https://www.scribblehub.com/read/123456-title/chapter/234567/": ["https://www.scribblehub.com/read/123456-title", null, 234567],
    "https://www.wattpad.com/123456789-title-chapter-one": [null, null, null],
  };
  const got = Object.keys(sites).map((u) => [M.novelKey(u), M.chapterNumber(u), M.chapterOrder(u)]);
  t("N2a", "Novela, número y orden en 10 sitios", got, Object.values(sites));
  const keys = Object.values(sites).map((x) => x[0]).filter(Boolean);
  t("N2b", "Las claves nuevas superan la validación de la biblioteca", Object.keys(M.validateLibrary(Object.fromEntries(keys.map((k) => [k, {}])))), keys);
  const rr = (id) => `https://www.royalroad.com/fiction/21220/x/chapter/${id}/slug`;
  const ent = M.cleanEntry({ chapters: [300, 301, 305].map((id) => ({ url: rr(id), summary: "R" + id, state: "done" })) });
  t("N2c", "Royal Road ordena resúmenes por identificador", M.priorSummaries(ent.chapters, rr(306)).map((c) => c.summary), ["R305", "R301"]);
  t("F08a", "Etiquetas con volumen", [M.chapterLabel(novel + "/volume-1/chapter-1"), M.chapterLabel(novel + "/volume-2/chapter-1")], ["vol. 1 · cap. 1", "vol. 2 · cap. 1"]);
  t("F17a", "La clave descarta parámetros de vista", M.chapterKey(ch(1) + "?ref=x&vista=movil#p"), ch(1));
}
{
  t("N5a", "«will» y «Will» no son lo mismo", M.countLiteral("I will go. Will smiled. You will see.", "Will"), 1);
  t("N5b", "«ANN» sigue contando como «Ann»", M.countLiteral("Ann Annette ANN", "Ann"), 2);
  t("N5c", "Términos comunes siguen sin distinguir mayúsculas", M.countLiteral("Qi flowed. The qi was thin.", "qi"), 2);
  const gender = (src) =>
    M.parseMemory(JSON.stringify({ summary: "x", facts: "", terms: [{ source: "Alex", target: "Alex", category: "character", gender: "female", genderEvidence: src }] }), src, "Alex.").terms[0]?.gender;
  t("F07a", "«Alex saw her.» no hace mujer a Alex", gender("Alex saw her."), "unknown");
  t("F07b", "El posesivo sí cuenta («Alex brushed her hair.»)", gender("Alex brushed her hair."), "female");
  const bad = M.parseMemory(
    JSON.stringify({ summary: "Alex debe diez monedas.", facts: "Alex exige diez monedas.", terms: [{ source: "Alex", target: "Alex", category: "character" }] }),
    "Alex pays.",
    "Alex paga.",
  );
  const merged = M.mergeMemory({}, bad, ch(1));
  t("F09a", "Un resumen descartado queda pendiente, no completado", [M.memoryState(merged, ch(1)), merged.chapters[0].summary], ["failed", ""]);
  t("F09b", "Y no se usa como contexto", M.contextualMemory(merged, ["X"], "", ch(2)), "");
}
{
  const raw = (text) => JSON.stringify([{ id: 0, text }]);
  const narr = C.parseTranslationInfo(raw("—No —dijo ella—.\nEl silencio llenó la sala."), 1, ['"No," she said. The silence filled the room.']);
  const speech = C.parseTranslationInfo(raw("—No —dijo ella—.\nVete."), 1, ['"No," she said. "Go away."']);
  t("N11a", "No une narración a un diálogo", [narr.out[0], narr.joined], ["—No —dijo ella—.\nEl silencio llenó la sala.", []]);
  t("N11b", "Sí une la continuación de la misma intervención", [speech.out[0], speech.joined], ["—No —dijo ella—. Vete.", [0]]);
}
{
  t("F19a", "Un texto ajeno no puntúa en el modismo chino", V.scoreTranslations(corpus, ["", "", "El cielo está azul."])[2].passed, 0);
  t("N13a", "Prueba de Fisher: 197/205 frente a 200/205 no es significativo", V.fisherExact(197, 205, 200, 205) > 0.05, true);
  t("N13b", "Prueba de Fisher: 55/60 frente a 100/100 sí lo es", V.fisherExact(55, 60, 100, 100) < 0.05, true);
}

// --- 0.4.27: el motor funciona sin Chrome (base de la app web) ------------------------------
{
  const dir = path.join(root, "engine");
  const offenders = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".js"))
    .filter((f) =>
      fs
        .readFileSync(path.join(dir, f), "utf8")
        .split("\n")
        .some((line) => !line.trim().startsWith("//") && /\bchrome\.|\bdocument\.|\bwindow\./.test(line)),
    );
  t("E01", "Ningún archivo de engine/ usa chrome.*, document ni window", offenders, []);
  const S = await load("engine/service.js");
  const area = (data = {}) => ({
    get: async (k) =>
      structuredClone(k == null ? data : Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, data[x]]))),
    set: async (o) => void Object.assign(data, structuredClone(o)),
    remove: async (k) => {
      for (const x of [k].flat()) delete data[x];
    },
  });
  const memoryCache = () => {
    const m = new Map();
    return {
      get: async (k) => m.get(k),
      put: async (k, v, drop) => {
        if (drop) m.delete(drop);
        m.set(k, v);
      },
      count: async () => m.size,
      clear: async () => m.clear(),
    };
  };
  const sent = [];
  const transport = async ({ path: p, key, body }) => {
    sent.push([p, key]);
    const data = JSON.parse(body.messages[1].content);
    const content = data.fragmentos
      ? JSON.stringify(data.fragmentos.map(({ id, text }) => ({ id, text: "ES " + text })))
      : JSON.stringify({ summary: "Alicia vuelve a casa.", facts: "", terms: [] });
    return { choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
  };
  const local = area({ settings: { ...C.DEFAULTS, apiKey: "simulada", model: C.TEST_MODEL, thinking: "off", memory: true } });
  const svc = S.createService({ local, session: area(), transport, cache: memoryCache() });
  // Un capítulo pegado o importado recibe una dirección interna que las reglas ya entienden.
  const url = "https://folio.invalid/books/demo/capitulo-1",
    ctx = { page: true, tab: "lector", url };
  const begun = await svc.handle({ type: "begin", url }, ctx);
  const ask = () => svc.handle({ type: "translate", token: begun.token, url, texts: ["Alice returned."], context: "" }, ctx);
  const first = await ask(),
    second = await ask();
  t(
    "E02",
    "Traduce sin Chrome y la segunda vez sale de la caché",
    [first.translations, second.cached, sent],
    [["ES Alice returned."], true, [["/chat/completions", "simulada"]]],
  );
  const mem = await svc.handle(
    { type: "remember", token: begun.token, url, source: "Alice returned.", translation: "Alicia volvió." },
    ctx,
  );
  const lib = (await local.get("novelLibrary")).novelLibrary;
  t(
    "E03",
    "La memoria se guarda en la novela de la dirección interna",
    [mem.remembered, Object.keys(lib), lib["https://folio.invalid/books/demo"]?.chapters?.[0]?.summary],
    [true, ["https://folio.invalid/books/demo"], "Alicia vuelve a casa."],
  );
  t(
    "E04",
    "Un capítulo pegado tiene novela, número y etiqueta",
    [M.novelKey(url), M.chapterNumber(url), M.chapterLabel(url)],
    ["https://folio.invalid/books/demo", 1, "cap. 1"],
  );
  const outsider = await svc.handle({ type: "library" }, {}).catch((e) => e.message);
  t("E05", "Sin origen indicado no se entrega la biblioteca", outsider, "Origen no autorizado.");
}

console.log({ total: ok + failed, ok, failed });
process.exit(failed ? 1 : 0);
