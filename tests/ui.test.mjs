// Pruebas de la 0.4.24 en Chromium real: cd tests && npm install && node ui.test.mjs
// Reutiliza chrome-sim.js de la auditoría de la 0.4.23 (mensajería y storage simulados; DOM,
// IndexedDB y Worker reales). Cubre la copia completa (N7), la recuperación de ediciones (N6),
// la caché antigua tras cambiar la identidad de capítulo (F03), la sesión (F01) y Chrome < 140 (N1).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { chromium } from "playwright-core";
import binary from "@sparticuz/chromium";
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] || path.join(here, ".."));
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const C = await import(path.join(root, "engine", "core.js"));
const origin = "https://folio.test",
  novel = origin + "/novel/demo";
const browser = await chromium.launch({
  executablePath: process.env.FOLIO_CHROMIUM || (await binary.executablePath()),
  headless: true,
  args: ["--disable-gpu"],
});
let p,
  log = [],
  calls = 0,
  faults = [],
  ok = 0,
  failed = 0;
function t(id, name, actual, expected) {
  const pass = same(actual, expected);
  pass ? ok++ : failed++;
  console.log(id, pass ? "OK   " : "FALLO", name, pass ? "" : JSON.stringify({ actual, expected }).slice(0, 500));
}
const get = (fn, arg) => p.evaluate(fn, arg);
async function setup({ html = "<p>Alice returned.</p>", url = novel + "/chapter-1", file = null, stored = {}, opts = {}, noLock = false, open = false } = {}) {
  if (p) await p.context().close();
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: true });
  p = await context.newPage();
  p.setDefaultTimeout(6000);
  calls = 0;
  log = [];
  p.on("pageerror", (e) => faults.push(e.message));
  const local = {
    settings: { ...C.DEFAULTS, apiKey: "simulada", model: C.TEST_MODEL, thinking: "off", concurrency: 1, ...opts },
    ...stored,
  };
  await context.route("**/*", async (r) => {
    const req = r.request(),
      u = new URL(req.url());
    if (u.origin === origin) {
      if (req.isNavigationRequest()) {
        const body = file
          ? read(file).replace(/<script type="module" src="([^"]+)"><\/script>/g, "")
          : '<!doctype html><html><head><meta charset="utf-8"></head><body><article id="chapter-content">' + html + "</article></body></html>";
        return r.fulfill({ contentType: "text/html; charset=utf-8", body });
      }
      if (/\.(js|css|png)$/.test(u.pathname)) return r.fulfill({ path: path.join(root, u.pathname) });
    }
    if (u.origin === "https://api.venice.ai") {
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type" };
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers });
      calls++;
      const sent = req.postDataJSON();
      log.push(sent);
      const data = JSON.parse(sent.messages[1].content);
      const result = sent.messages[0].content.includes('{"issues"')
        ? { issues: [] }
        : data.fragmentos
          ? data.fragmentos.map(({ id, text }) => ({ id, text: "ES " + text }))
          : { summary: "Resumen.", facts: "", terms: [] };
      return r.fulfill({
        status: 200,
        headers,
        json: { choices: [{ message: { content: JSON.stringify(result) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
      });
    }
    return r.abort();
  });
  await p.goto(file ? origin + "/" + file : url);
  await p.addScriptTag({ path: path.join(here, "chrome-sim.js") });
  await p.evaluate((x) => setupFolio(x), { options: !!file, local, manifest });
  if (noLock) await p.evaluate(() => delete chrome.storage.local.setAccessLevel);
  await p.evaluate(async (file) => {
    await import("/worker.js");
    await import("/offscreen.js");
    if (!file) await import("/content.js");
    else await import("/" + file.replace(".html", ".js"));
  }, file);
  if (file === "options.html")
    await p.waitForFunction(() => document.querySelector("#libraryState").textContent.includes("términos"));
  if (open) {
    const r = await p.evaluate(() => openFolio(false));
    if (!r?.ok) throw Error(r?.error || "No se abrió el panel");
    await p.waitForFunction(() => events.some((e) => e.type === "finish"));
  }
}
const seedCache = (entries) =>
  get(async (entries) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("folio-cache", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("translations");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction("translations", "readwrite");
      for (const [k, v] of entries) tx.objectStore("translations").put(v, k);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, entries);
const readCache = () =>
  get(async () => {
    const db = await new Promise((res) => {
      const r = indexedDB.open("folio-cache", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("translations");
      r.onsuccess = () => res(r.result);
    });
    const all = await new Promise((res) => {
      const out = [];
      const q = db.transaction("translations").objectStore("translations").openCursor();
      q.onsuccess = () => (q.result ? (out.push([q.result.key, q.result.value]), q.result.continue()) : res(out));
    });
    db.close();
    return all;
  });

try {
  // N1 · Chrome < 140: el worker carga y el lector recibe un aviso claro.
  await setup({ noLock: true });
  const begin = await get(() => callFolio({ type: "begin" }));
  t("U01", "Sin setAccessLevel no hay error de carga y se avisa", [faults.length, begin.ok, /Chrome 140/.test(begin.error || "")], [0, false, true]);

  // F01 · La sesión solo guarda los dos resúmenes anteriores aunque haya 300.
  const chapters = Array.from({ length: 300 }, (_, i) => ({ url: `${novel}/chapter-${i + 1}`, summary: "R" + (i + 1), state: "done", at: 1 }));
  await setup({ url: novel + "/chapter-301", opts: { memory: true }, stored: { novelLibrary: { [novel]: { chapters, terms: [] } } } });
  await get(() => callFolio({ type: "begin" }));
  const job = await get(() => Object.values(dbSession).find((x) => x?.token));
  t("U02", "La sesión contiene 2 resúmenes, no 300", job?.entry?.chapters?.map((c) => c.summary), ["R300", "R299"]);

  // F03 · Una página sin ruta de novela recupera la traducción pagada con la clave antigua.
  const legacyUrl = origin + "/read.php?id=5&page=1";
  await setup({ url: legacyUrl, file: null });
  const legacyHash = await get(async (u) => {
    const C = await import("/engine/core.js"),
      M = await import("/engine/memory.js");
    const s = C.normalizeSettings(dbLocal.settings);
    return C.cacheKey(s, ["Alice returned."], "", M.legacyChapterKey(u));
  }, legacyUrl);
  await seedCache([[legacyHash, ["Alicia volvió (pagada antes)."]]]);
  // Misma página en un contexto nuevo: se siembra la caché antes de abrir el panel.
  await setup({ url: legacyUrl });
  await seedCache([[legacyHash, ["Alicia volvió (pagada antes)."]]]);
  await get(() => openFolio(false));
  await p.waitForFunction(() => document.querySelector(".folio-translation-v01"));
  t(
    "U03",
    "La caché antigua se reutiliza sin pagar",
    [calls, await get(() => document.querySelector(".folio-translation-v01").textContent)],
    [0, "Alicia volvió (pagada antes)."],
  );

  // N6 · Una edición guardada se recupera aunque cambie otro bloque de la página.
  const legacyEdit = {
    version: 3,
    cursor: 1,
    changes: [{ kind: "source", index: 0, quote: "returned", replacement: "came back", before: "Alice returned to the old house by the river, where the willows still leaned over the water." }],
  };
  await setup({
    html: "<p>Views: 1,235</p><p>Alice returned to the old house by the river, where the willows still leaned over the water.</p>",
    stored: { ["folioEdit:" + "a".repeat(64)]: legacyEdit },
  });
  const loaded = await get(() =>
    callFolio({ type: "editVersion", action: "load", keyText: ["Views: 1,235", "Alice returned to the old house by the river, where the willows still leaned over the water."], auditText: [null, null] }),
  );
  t("U04", "Versión anterior recuperada y reubicada", [loaded.recovered, loaded.record?.version, loaded.record?.changes[0].index], [true, 0, 1]);
  const saved = await get(() =>
    callFolio({
      type: "editVersion",
      action: "save",
      keyText: ["Views: 1,235", "Alice returned to the old house by the river, where the willows still leaned over the water."],
      changes: [{ kind: "source", index: 1, quote: "returned", replacement: "came back", before: "Alice returned to the old house by the river, where the willows still leaned over the water." }],
      cursor: 1,
      expected: 0,
    }),
  );
  t("U05", "Al guardarla queda asociada al capítulo", [saved.ok, saved.record?.chapter], [true, novel + "/chapter-1"]);
  const short = await get(() =>
    callFolio({ type: "editVersion", action: "load", keyText: ["Other page.", "She smiled."], auditText: [null, null] }),
  );
  t("U06", "Sin el bloque editado no se inventa una versión", [short.ok, short.record], [true, null]);

  // N7 · Copia completa: exportar, importar en un perfil vacío y reimportar sin duplicar.
  const library = {
    [novel]: {
      terms: [{ source: "Alice", target: "Alicia", category: "character" }],
      chapters: [{ url: novel + "/chapter-1", summary: "Alicia vuelve.", state: "done", at: 1 }],
    },
  };
  const edit = { version: 2, cursor: 1, changes: legacyEdit.changes, chapter: novel + "/chapter-1", at: 5 };
  const report = { at: 1, kind: "odd", url: novel + "/chapter-1", source: "x", translation: "y", note: "z" };
  await setup({ file: "options.html", stored: { novelLibrary: library, ["folioEdit:" + "b".repeat(64)]: edit, folioReports: [report] } });
  await seedCache([["k1", ["Uno."]], ["k2", ["Dos.", "Tres."]]]);
  let dl = p.waitForEvent("download");
  await get(() => document.querySelector("#backupExport").click());
  const backupBytes = fs.readFileSync(await (await dl).path());
  const backup = JSON.parse(backupBytes.toString("utf8"));
  t(
    "U07",
    "La copia incluye memoria, caché, ediciones y anotaciones, sin clave",
    [backup.format, Object.keys(backup.library).length, backup.cache.length, Object.keys(backup.edits).length, backup.reports.length, JSON.stringify(backup).includes("simulada")],
    ["folio-copia-completa", 1, 2, 1, 1, false],
  );
  await setup({ file: "options.html", stored: { novelLibrary: {} } });
  const importFile = async () => {
    await get(() => (document.querySelector("#status").textContent = ""));
    await p.locator("#libraryImport").setInputFiles({ name: "copia.json", mimeType: "application/json", buffer: backupBytes });
    await p.waitForFunction(() => document.querySelector("#status").textContent.includes("Importación finalizada"));
    return get(() => document.querySelector("#status").textContent);
  };
  const first = await importFile();
  t(
    "U08",
    "Perfil vacío: se restaura todo",
    [
      (await readCache()).length,
      await get(() => Object.keys(dbLocal).filter((k) => k.startsWith("folioEdit:")).length),
      await get(() => (dbLocal.folioReports || []).length),
      await get((n) => dbLocal.novelLibrary[n]?.chapters?.[0]?.summary, novel),
    ],
    [2, 1, 1, "Alicia vuelve."],
  );
  await get((n) => (dbLocal.novelLibrary[n].chapters[0].summary = "Editado aquí."), novel);
  const second = await importFile();
  t(
    "U09",
    "Reimportar no duplica ni sobrescribe",
    [
      (await readCache()).length,
      await get(() => (dbLocal.folioReports || []).length),
      await get((n) => dbLocal.novelLibrary[n].chapters[0].summary, novel),
      /0 lotes añadidos/.test(second),
    ],
    [2, 1, "Editado aquí.", true],
  );
  console.log("Mensaje de importación:", first);

  // --- 0.4.25 ---------------------------------------------------------------------------------
  // N9 · Preparar una novela nueva sin traducir no la añade a la biblioteca.
  await setup({ opts: { memory: true }, open: true });
  t("U11", "Preparar sin coste no crea novelas vacías", await get(() => Object.keys(dbLocal.novelLibrary || {})), []);

  // F13 · Un párrafo de 8.400 caracteres se revisa por partes (la llamada es asíncrona).
  await setup({ html: "<p>" + "story ".repeat(1400) + "</p>", open: true });
  await get(() => clickPanel("editRun"));
  await p.waitForFunction(() => !panel("editRun").disabled, null, { timeout: 4000 }).catch(() => {});
  t(
    "U12",
    "Revisión del original de un párrafo largo: una llamada de ≤ 8.000 caracteres",
    [calls, log.length ? JSON.stringify(JSON.parse(log[0].messages[1].content).fragmentos).length <= 8200 : null],
    [1, true],
  );

  // N8 · En páginas con React/Next no se envuelven nodos; en las demás, se deshace al cerrar.
  const brHtml = "<div>Line one of the chapter.<br>Line two of the chapter.<br>Line three of the chapter.</div><p>A normal paragraph that is long enough to count.</p>";
  await setup({ html: '<div id="__next">' + brHtml + "</div>", open: true });
  t(
    "U13",
    "Página gestionada por un framework: ningún nodo de texto movido",
    [await get(() => document.querySelectorAll(".folio-source-line").length), await get(() => panel("progress").max > 0)],
    [0, true],
  );
  await setup({ html: brHtml, open: true });
  const before = await get(() => document.querySelectorAll(".folio-source-line").length);
  await get(() => clickPanel("close"));
  t(
    "U14",
    "Página normal: las líneas se envuelven y se restauran al cerrar",
    [before > 0, await get(() => document.querySelectorAll(".folio-source-line").length), await get(() => document.querySelector("article div").innerHTML)],
    [true, 0, "Line one of the chapter.<br>Line two of the chapter.<br>Line three of the chapter."],
  );

  // F18 · Tras fijar «Alice → Alice» en el glosario, la traducción guardada se avisa y se puede rehacer.
  await setup({ opts: { memory: true }, open: true });
  await get(() => clickPanel("start"));
  await p.waitForFunction(() => document.querySelector(".folio-translation-v01"));
  await p.waitForFunction(() => !panel("close").disabled);
  await get(() => clickPanel("close"));
  await get((n) =>
    callOptions({ type: "librarySave", key: n, prompt: "", terms: [{ source: "Alice", target: "Alice", translationManual: true }] }),
  novel);
  // La traducción simulada («ES Alice returned.») ya contiene «Alice»; se cambia la caché para simular una antigua.
  await get(async () => {
    const db = await new Promise((r) => {
      const q = indexedDB.open("folio-cache", 1);
      q.onsuccess = () => r(q.result);
    });
    await new Promise((r) => {
      const tx = db.transaction("translations", "readwrite"),
        o = tx.objectStore("translations");
      const c = o.openCursor();
      c.onsuccess = () => {
        if (c.result) {
          if (Array.isArray(c.result.value)) c.result.update(["Alicia volvió."]);
          c.result.continue();
        }
      };
      tx.oncomplete = r;
    });
    db.close();
  });
  const callsBefore = calls;
  await get(() => openFolio(false));
  await p.waitForFunction(() => /glosario/.test(panel("status").textContent));
  const warned = await get(() => [!panel("refreshStale").hidden, document.querySelector(".folio-translation-v01").textContent]);
  await get(() => clickPanel("refreshStale"));
  await p.waitForFunction(() => document.querySelector(".folio-translation-v01")?.textContent.startsWith("ES "));
  t(
    "U15",
    "Aviso de glosario y retraducción solo de lo obsoleto",
    [warned, calls - callsBefore, JSON.parse(log.at(-1).messages[1].content).fragmentos.length],
    [[true, "Alicia volvió."], 1, 1],
  );

  // --- 0.4.26 · Diario de traducción ------------------------------------------------------------
  const five = ["One", "Two", "Three", "Four", "Five"].map((w) => `<p>${w} said the long sentence about the old house.</p>`).join("");
  await setup({ html: five, open: true });
  await get(() => clickPanel("start"));
  await p.waitForFunction(() => panel("status").textContent.includes("Traducción terminada"));
  await p.waitForFunction(() => (dbLocal.folioJournal || []).length > 0);
  const rec = await get(() => dbLocal.folioJournal[0]);
  t(
    "U16",
    "Cada tanda queda en el diario con coste, estado y 3 muestras",
    [rec.kind, rec.usage.calls >= 1, rec.result.translated, rec.samples.length, rec.samples.every((x) => x.translation.startsWith("ES "))],
    ["translation", true, 5, 3, true],
  );
  dl = p.waitForEvent("download");
  await get(() => clickPanel("journalDownload"));
  const day = JSON.parse(fs.readFileSync(await (await dl).path(), "utf8"));
  t(
    "U17",
    "El panel descarga el diario del día sin la clave API",
    [day.formato, day.resumen.tandas, day.resumen.capitulos, JSON.stringify(day).includes("simulada")],
    ["folio-diario", 1, 1, false],
  );
  await setup({ html: five, open: true, opts: { journal: false } });
  await get(() => clickPanel("start"));
  await p.waitForFunction(() => panel("status").textContent.includes("Traducción terminada"));
  await p.waitForTimeout(300);
  t("U18", "Con el diario desactivado no se registra nada", await get(() => (dbLocal.folioJournal || []).length), 0);
  const old = { at: Date.now() - 10 * 86400000, day: "2000-01-01", kind: "translation", usage: {}, samples: [] };
  await setup({ file: "options.html", stored: { folioJournal: [old, { ...old, at: Date.now() - 3600000, day: "hoy" }] } });
  await p.waitForFunction(() => document.querySelector("#journalInfo").textContent.length > 0);
  dl = p.waitForEvent("download");
  await get(() => document.querySelector("#journalWeek").click());
  const week = JSON.parse(fs.readFileSync(await (await dl).path(), "utf8"));
  t("U19", "Configuración descarga los últimos 7 días", [week.periodo.dias, week.resumen.tandas], [7, 1]);
} finally {
  t("U10", "Sin errores de página", faults, []);
  await browser.close();
}
console.log({ total: ok + failed, ok, failed });
process.exit(failed ? 1 : 0);
