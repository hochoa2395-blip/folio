// Servicio de Folio (0.4.27): la lógica que hasta la 0.4.26 vivía en worker.js (biblioteca,
// memoria, caché, traducción por fragmentos, revisión editorial, versiones de edición,
// anotaciones y diario), sin ninguna API de Chrome. La comparten la extensión y la app web.
//
// Cada plataforma aporta sus adaptadores a createService():
//   local      almacenamiento persistente con la forma de chrome.storage.local:
//              get(clave | [claves] | null) → objeto, set(objeto), remove(clave | [claves]);
//              opcionales: getBytesInUse(null) y QUOTA_BYTES.
//   session    datos de la sesión de lectura, misma forma (puede vivir solo en memoria).
//   transport  async ({ path, key, body, timeoutMs }) → respuesta de Venice ya leída
//              (engine/network.js hace la llamada; la extensión la pasa por un worker).
//   cache      opcional: get, put(clave, valor, claveQueBorrar?), count, clear. Por defecto,
//              IndexedDB «folio-cache», la misma base de datos de siempre.
//   ready      promesa: true si la plataforma protegió el almacenamiento (si no, lockMessage).
//   version    versión de la app; unlimited: sin cuota de almacenamiento.
//
// handle(mensaje, origen) recibe el origen ya comprobado por la plataforma:
//   trusted  Configuración u otra página propia de Folio;
//   page     el lector de un capítulo;
//   tab      identificador del lector (en la extensión, la pestaña);
//   url      dirección del capítulo según la plataforma (nunca la del mensaje).
import { STRICT_MEMORY as MEMORY_PROMPT } from "./memory-prompt.js";
import { editorialBody, parseEditorial, validateEditorialInput, remapEdit } from "./editorial.js";
import {
  priorCharacters,
  chapterOrder,
  modelCatalog,
  novelKey,
  chapterKey,
  legacyChapterKey,
  cleanEntry,
  contextualMemory,
  parseMemory,
  validateLibrary,
  memoryState,
  mergeReport,
  validateGlossary,
  countLiteral,
  priorSummaries,
  mergeLibrary,
  newImportReport,
  MAX_CHAPTERS,
  MAX_ATTEMPTS,
} from "./memory.js";
import {
  TEST_MODEL,
  DEFAULTS,
  normalizeSettings,
  parseTranslation,
  parseTranslationInfo,
  cacheKey,
  completionBody,
  serialByKey,
  usageTotals,
  reasoningParams,
  parsePartial,
  memoryOutputLimit,
  requestDiagnostics,
  TRANSLATION_RULES,
} from "./core.js";

// Caché de traducciones en IndexedDB. 0.4.25: la conexión se descarta si falla o se cierra, y se
// reintenta una vez. Antes una conexión rota quedaba memorizada y bloqueaba toda traducción
// hasta reiniciar el worker.
export function indexedDbCache(name = "folio-cache") {
  let dbPromise;
  function db() {
    return (dbPromise ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore("translations");
      r.onsuccess = () => {
        const d = r.result;
        d.onclose = () => (dbPromise = null);
        d.onversionchange = () => {
          d.close();
          dbPromise = null;
        };
        resolve(d);
      };
      r.onerror = () => {
        dbPromise = null;
        reject(r.error);
      };
    }));
  }
  async function store(mode, fn, retry = true) {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        const t = d.transaction("translations", mode),
          q = fn(t.objectStore("translations"));
        t.oncomplete = () => resolve(q.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || Error("Caché interrumpida"));
      });
    } catch (e) {
      dbPromise = null;
      if (retry) return store(mode, fn, false);
      throw e;
    }
  }
  return {
    get: (key) => store("readonly", (o) => o.get(key)),
    // Con `drop`, borra esa clave en la misma transacción (el resultado parcial que sustituye).
    put: (key, value, drop) =>
      store("readwrite", (o) => {
        if (drop) o.delete?.(drop);
        return o.put(value, key);
      }),
    count: () => store("readonly", (o) => o.count()),
    clear: () => store("readwrite", (o) => o.clear()),
  };
}
const LOCKED =
  "No se pudo proteger el almacenamiento. Recarga Folio.";
export function createService({
  local,
  session,
  transport,
  cache = indexedDbCache(),
  ready = Promise.resolve(true),
  lockMessage = LOCKED,
  version = null,
  unlimited = false,
}) {
  const serial = serialByKey(),
    running = new Map(),
    inflight = new Set(),
    memoryInflight = new Set();
  async function settings() {
    if (!(await ready)) throw Error(lockMessage);
    return normalizeSettings((await local.get("settings")).settings || DEFAULTS);
  }
  // Lectura de caché que nunca bloquea la traducción: un fallo cuenta como «no está».
  async function cacheGet(key) {
    try {
      return await cache.get(key);
    } catch {
      return undefined;
    }
  }
  // Peticiones de traducción en curso, compartidas entre pestañas (0.4.25, F14).
  const shared = new Map();
  async function request(path, s, body, kind = "translation") {
    const timeoutMs =
      (path === "/models?type=text"
        ? 30
        : kind === "memory"
          ? s.memoryTimeout
          : s.translationTimeout) * 1000;
    const payload =
      body && s.stream ? { ...body, stream: true, stream_options: { include_usage: true } } : body;
    return transport({ path, key: s.apiKey, body: payload, timeoutMs });
  }
  async function library() {
    return (await local.get("novelLibrary")).novelLibrary || {};
  }
  // En la extensión, el almacenamiento local tiene una cuota (10 MiB sin unlimitedStorage). Se comprueba el espacio
  // antes de escribir y se deja una reserva para que los ajustes siempre puedan guardarse.
  const QUOTA_MESSAGE =
    "Sin espacio en el almacenamiento de la extensión. Borra versiones de edición o novelas antiguas en Configuración. No se guardó ningún cambio.";
  const SPACE_RESERVE = 64 * 1024;
  // 0.4.24: con el permiso unlimitedStorage Chrome no aplica la cuota de 10 MiB, aunque
  // QUOTA_BYTES siga informando ese valor. Sin el permiso se mantiene la comprobación. La
  // plataforma lo indica con `unlimited`.
  // 0.4.25 (N3): antes 26.000 caracteres (≈2.000 palabras en inglés con su traducción).
  const MEMORY_LIMIT = 60000;
  const jsonBytes = (x) => (x === undefined ? 0 : new Blob([JSON.stringify(x)]).size);
  // Errores anotados por el usuario (0.4.20). Sin llamadas a la API. La URL sale del remitente
  // (la plataforma), nunca del mensaje; el contexto (modelo, razonamiento, huella del prompt) permite
  // reproducir el error con tools/eval/.
  const REPORT_LIMIT = 300;
  const REPORT_KINDS = ["odd", "translation", "format", "bug", "ai"];
  async function saveReport(m, ctx) {
    const text = (v, max) => {
      if (v != null && typeof v !== "string") throw Error("Anotación no válida.");
      return (v || "").trim().slice(0, max);
    };
    if (!REPORT_KINDS.includes(m.kind)) throw Error("Tipo de anotación no válido.");
    const source = text(m.source, 4000),
      translation = text(m.translation, 4000),
      note = text(m.note, 1500);
    if (!note && !source && !translation) throw Error("La anotación está vacía.");
    const reports = (await local.get("folioReports")).folioReports || [];
    if (reports.length >= REPORT_LIMIT)
      throw Error(
        `Ya hay ${REPORT_LIMIT} anotaciones. Descárgalas y bórralas en Configuración → Biblioteca.`,
      );
    const s = await settings();
    let novel = null,
      entry = null;
    try {
      novel = novelKey(ctx.url);
      entry = (await library())[novel] || null;
    } catch {}
    const prompt = (entry?.prompt || s.prompt) + TRANSLATION_RULES;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prompt));
    const record = {
      at: Date.now(),
      kind: m.kind,
      // 0.4.25 (F17): sin parámetros de seguimiento ni de vista, ni la posición en la página.
      url: (() => {
        try {
          return chapterKey(ctx.url);
        } catch {
          return null;
        }
      })(),
      novel,
      chapter: (() => {
        try {
          return chapterKey(ctx.url);
        } catch {
          return null;
        }
      })(),
      source,
      translation,
      note,
      model: s.model,
      thinking: s.thinking,
      novelPrompt: !!entry?.prompt,
      prompt: Array.from(new Uint8Array(digest).slice(0, 6), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join(""),
      version,
    };
    const next = [...reports, record];
    await ensureSpace(jsonBytes(next) - jsonBytes(reports));
    await saveLocal({ folioReports: next });
    return { count: next.length };
  }
  // Busca una versión de edición guardada para el mismo capítulo (o anterior a la 0.4.24, sin
  // capítulo) cuyos bloques editados sigan presentes en la página, aunque el resto haya cambiado.
  // Se devuelve como versión 0: al guardarla queda asociada al texto actual.
  async function findEditVersion(chapter, keyText, auditText) {
    const all = Object.entries(await local.get(null)).filter(
      ([k, v]) => k.startsWith("folioEdit:") && Array.isArray(v?.changes) && v.changes.length,
    );
    const candidates = all
      .filter(([, v]) => v.chapter === chapter || !v.chapter)
      .sort(
        ([, a], [, b]) =>
          (b.chapter === chapter) - (a.chapter === chapter) ||
          (b.at || 0) - (a.at || 0) ||
          (b.version || 0) - (a.version || 0),
      );
    for (const [key, v] of candidates) {
      const mapped = remapEdit(v.changes, keyText, auditText);
      // Sin capítulo registrado se exige más texto coincidente para no confundir capítulos.
      if (!mapped || (v.chapter !== chapter && mapped.matched < 80)) continue;
      const cursor = Number.isInteger(v.cursor) ? Math.min(Math.max(v.cursor, 0), v.changes.length) : v.changes.length;
      return { version: 0, changes: mapped.changes, cursor, recoveredFrom: key };
    }
    return null;
  }
  // --- Diario de traducción (0.4.26) ------------------------------------------------------------
  // Un registro por tanda (traducción, memoria o revisión editorial) con coste, errores, avisos,
  // hallazgos locales y fragmentos de muestra. Se guarda solo en este navegador, 7 días como
  // mucho, y nunca incluye la clave API.
  const JOURNAL_DAYS = 7,
    JOURNAL_RECORDS = 600,
    JOURNAL_BYTES = 4000000,
    RECORD_BYTES = 60000;
  function localDay(t) {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function dayStart(t) {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function cleanJournalRecord(r) {
    if (!r || typeof r !== "object" || Array.isArray(r)) throw Error("Registro de diario inválido.");
    const text = (x, n) => (typeof x === "string" ? x.slice(0, n) : null);
    const list = (x, n, len = 600) =>
      Array.isArray(x)
        ? x
            .filter((v) => typeof v === "string" && v.trim())
            .slice(0, n)
            .map((v) => v.slice(0, len))
        : [];
    const flat = (x) =>
      Object.fromEntries(
        Object.entries(x && typeof x === "object" && !Array.isArray(x) ? x : {})
          .filter(([, v]) => v === null || ["string", "number", "boolean"].includes(typeof v))
          .slice(0, 30)
          .map(([k, v]) => [k.slice(0, 40), typeof v === "string" ? v.slice(0, 300) : v]),
      );
    let url = null;
    try {
      url = chapterKey(r.url);
    } catch {}
    const at = Date.now();
    const out = {
      at,
      day: localDay(at),
      kind: ["translation", "memory", "editorial"].includes(r.kind) ? r.kind : "translation",
      url,
      novel: url ? novelKey(url) : null,
      chapter: text(r.chapter, 200),
      title: text(r.title, 160),
      result: flat(r.result),
      settings: flat(r.settings),
      usage: flat(r.usage),
      errors: list(r.errors, 20),
      warnings: list(r.warnings, 20),
      findings: list(r.findings, 40, 300),
      memory: text(r.memory, 1500),
      editorial: text(r.editorial, 1500),
      samples: (Array.isArray(r.samples) ? r.samples : []).slice(0, 18).map((x) => ({
        n: Number.isInteger(x?.n) ? x.n : null,
        why: list(x?.why, 6, 200),
        source: String(x?.source ?? "").slice(0, 1500),
        translation: String(x?.translation ?? "").slice(0, 1500),
      })),
    };
    while (jsonBytes(out) > RECORD_BYTES && out.samples.length) out.samples.pop();
    return out;
  }
  async function journalAdd(record) {
    if (!(await settings()).journal) return { skipped: true };
    const clean = cleanJournalRecord(record);
    const limit = dayStart(Date.now()) - JOURNAL_DAYS * 86400000;
    const list = ((await local.get("folioJournal")).folioJournal || []).filter(
      (r) => r?.at >= limit,
    );
    list.push(clean);
    while (list.length > JOURNAL_RECORDS || (list.length > 1 && jsonBytes(list) > JOURNAL_BYTES)) list.shift();
    await saveLocal({ folioJournal: list });
    return { added: true, records: list.length };
  }
  async function journalExport(days) {
    const now = Date.now(),
      since = dayStart(now) - (days - 1) * 86400000;
    const saved = await local.get(["folioJournal", "folioReports"]);
    const records = (saved.folioJournal || []).filter((r) => r?.at >= since);
    const reports = (saved.folioReports || []).filter((r) => r?.at >= since);
    const sum = (k) => records.reduce((n, r) => n + (Number.isFinite(r.usage?.[k]) ? r.usage[k] : 0), 0);
    const costs = records.map((r) => r.usage?.cost).filter((x) => Number.isFinite(x));
    return {
      formato: "folio-diario",
      version: 1,
      app: version,
      generado: new Date(now).toISOString(),
      zonaHoraria: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      periodo: { desde: localDay(since), hasta: localDay(now), dias: days },
      nota: "Contiene fragmentos de novelas para revisión de calidad. No contiene la clave API.",
      resumen: {
        tandas: records.length,
        capitulos: new Set(records.map((r) => r.url).filter(Boolean)).size,
        novelas: new Set(records.map((r) => r.novel).filter(Boolean)).size,
        llamadas: sum("calls") + sum("memoryCalls") + sum("editorialCalls"),
        tokens: sum("total") + sum("memoryTokens") + sum("editorialTokens"),
        razonamiento: sum("reasoning"),
        costeUSD: costs.length ? Number(costs.reduce((a, b) => a + b, 0).toFixed(5)) : null,
        tandasConError: records.filter((r) => r.errors?.length).length,
        tandasConAviso: records.filter((r) => r.warnings?.length || r.findings?.length).length,
        anotaciones: reports.length,
      },
      tandas: records,
      anotaciones: reports,
    };
  }
  async function ensureSpace(extraBytes) {
    const storage = local;
    if (unlimited || !storage.getBytesInUse || !storage.QUOTA_BYTES || extraBytes <= 0) return;
    const free = storage.QUOTA_BYTES - (await storage.getBytesInUse(null));
    if (extraBytes > free - SPACE_RESERVE) throw Error(QUOTA_MESSAGE);
  }
  async function saveLocal(items) {
    try {
      await local.set(items);
    } catch (e) {
      if (/quota/i.test(String(e?.message || e))) throw Error(QUOTA_MESSAGE);
      throw e;
    }
  }
  async function handle(m, ctx = {}) {
    const trusted = ctx.trusted === true,
      page = ctx.page === true;
    if (!m || typeof m !== "object" || Array.isArray(m)) throw Error("Mensaje inválido.");
    if (m.type === "testTranslation" && trusted) {
      const s = await settings();
      if (!s.apiKey || s.model !== TEST_MODEL)
        throw Error("Guarda la clave y el modelo " + TEST_MODEL + " antes de la prueba.");
      const config = { ...s, prompt: "Traduce al español neutro.", thinking: "off", stream: false };
      const body = completionBody(config, ["The rain stopped at dawn."], "");
      body.max_tokens = 256;
      const start = Date.now();
      const result = await request("/chat/completions", config, body);
      const choice = result.choices?.[0];
      if (choice?.finish_reason !== "stop")
        throw Error("Prueba incompleta. Puede haber consumo. No se reintentó.");
      if (result.model && result.model !== TEST_MODEL)
        throw Error("El identificador devuelto no coincide con el modelo solicitado.");
      const [sample] = parseTranslation(choice.message?.content, 1);
      return { model: TEST_MODEL, sample, usage: usageTotals(result.usage), ms: Date.now() - start };
    }
    if (m.type === "models" && trusted) {
      const s = await settings();
      if (!s.apiKey) throw Error("Guarda primero la clave API.");
      const r = await request("/models?type=text", s);
      const catalog = modelCatalog(r.data);
      await local.set({ modelCatalog: catalog });
      return { models: catalog.map((x) => x.id), catalog };
    }
    if (m.type === "library" && trusted)
      return { library: validateLibrary(await library()) };
    if (m.type === "librarySave" && trusted)
      return serial("library", async () => {
        const lib = await library();
        if (!Object.hasOwn(lib, m.key)) throw Error("Novela inexistente.");
        // Misma vista que recibe Configuración (validateLibrary filtra datos de otras novelas).
        const shown = validateLibrary({ [m.key]: lib[m.key] })[m.key];
        if (!shown) throw Error("Novela inexistente.");
        if (
          (m.expectedTerms && JSON.stringify(shown.terms) !== JSON.stringify(m.expectedTerms)) ||
          (m.expectedPrompt != null && (lib[m.key].prompt || "") !== m.expectedPrompt)
        )
          throw Error("El glosario cambió. Actualiza la biblioteca antes de guardar.");
        if (m.expectedIgnored && JSON.stringify(shown.ignored) !== JSON.stringify(m.expectedIgnored))
          throw Error("La lista de ignorados cambió. Actualiza la biblioteca.");
        const e = cleanEntry({
          ...shown,
          prompt: m.prompt,
          terms: validateGlossary(m.terms),
          ignored: m.ignored ?? shown.ignored,
        });
        await ensureSpace(jsonBytes(e) - jsonBytes(lib[m.key]));
        lib[m.key] = e;
        await saveLocal({ novelLibrary: lib });
        return {};
      });
    if (m.type === "libraryImport" && trusted)
      return serial("library", async () => {
        if (new Blob([JSON.stringify(m.library)]).size > 60000000)
          throw Error("Copia demasiado grande (más de 60 MB de biblioteca).");
        // 0.4.24: se valida que cada dato pertenezca a su novela, se fusiona con las novelas
        // existentes y se informa de todo lo descartado.
        const checks = newImportReport(),
          incoming = validateLibrary(m.library, checks),
          stored = await library(),
          current = validateLibrary(stored);
        const { library: next, report } = mergeLibrary(current, incoming);
        const before = jsonBytes(stored);
        if (report.added || report.merged) {
          await ensureSpace(jsonBytes(next) - before);
          await saveLocal({ novelLibrary: next });
        }
        return {
          ...report,
          invalidKeys: checks.invalidKeys,
          foreignItems: checks.foreignItems,
          droppedTerms: report.droppedTerms + checks.droppedTerms,
          count: Object.keys(next).length,
        };
      });
    if (m.type === "libraryDelete" && trusted)
      return serial("library", async () => {
        const lib = await library();
        delete lib[m.key];
        await local.set({ novelLibrary: lib });
        return {};
      });
    if (m.type === "cacheStats" && trusted)
      return { count: await cache.count() };
    if (m.type === "clearCache" && trusted) {
      await cache.clear();
      return {};
    }
    if (m.type === "storageInfo" && trusted) {
      const storage = local;
      const edits = Object.entries(await storage.get(null)).filter(([k]) =>
        k.startsWith("folioEdit:"),
      );
      return {
        quota: unlimited ? null : (storage.QUOTA_BYTES ?? null),
        used: storage.getBytesInUse ? await storage.getBytesInUse(null) : null,
        editVersions: edits.length,
        editBytes: edits.reduce((n, [k, v]) => n + k.length + jsonBytes(v), 0),
      };
    }
    if (m.type === "editVersionsClear" && trusted) {
      const keys = Object.keys(await local.get(null)).filter((k) =>
        k.startsWith("folioEdit:"),
      );
      if (keys.length) await local.remove(keys);
      return { removed: keys.length };
    }
    // Copia completa (0.4.24): versiones de edición y anotaciones. Lo local manda: solo se
    // añade lo que falta o una versión de edición más reciente del mismo texto.
    if (m.type === "editImport" && trusted) {
      if (!m.edits || typeof m.edits !== "object" || Array.isArray(m.edits))
        throw Error("Versiones de edición inválidas.");
      const stored = await local.get(null),
        add = {};
      let skipped = 0,
        invalid = 0;
      for (const [id, v] of Object.entries(m.edits)) {
        const ok =
          /^folioEdit:[0-9a-f]{64}$/.test(id) &&
          Number.isInteger(v?.version) &&
          v.version > 0 &&
          Array.isArray(v.changes) &&
          v.changes.length <= 500 &&
          Number.isInteger(v.cursor) &&
          v.cursor >= 0 &&
          v.cursor <= v.changes.length &&
          v.changes.every(
            (c) =>
              ["source", "audit"].includes(c?.kind) &&
              Number.isInteger(c.index) &&
              c.index >= 0 &&
              typeof c.quote === "string" &&
              typeof c.replacement === "string" &&
              typeof c.before === "string" &&
              c.before.includes(c.quote),
          ) &&
          jsonBytes(v) <= 500000;
        if (!ok) {
          invalid++;
          continue;
        }
        if ((stored[id]?.version || 0) >= v.version) {
          skipped++;
          continue;
        }
        add[id] = {
          version: v.version,
          changes: v.changes.map(({ kind, index, quote, replacement, before }) => ({
            kind,
            index,
            quote,
            replacement,
            before,
          })),
          cursor: v.cursor,
          ...(typeof v.chapter === "string" && v.chapter.length <= 2000 ? { chapter: v.chapter } : {}),
          ...(Number.isFinite(v.at) ? { at: v.at } : {}),
        };
      }
      if (Object.keys(add).length) {
        await ensureSpace(jsonBytes(add));
        await saveLocal(add);
      }
      return { added: Object.keys(add).length, skipped, invalid };
    }
    if (m.type === "reportImport" && trusted)
      return serial("reports", async () => {
        if (!Array.isArray(m.reports)) throw Error("Anotaciones inválidas.");
        const reports = (await local.get("folioReports")).folioReports || [];
        const key = (r) => JSON.stringify([r.at, r.kind, r.url, r.source, r.translation, r.note]);
        const seen = new Set(reports.map(key));
        let added = 0,
          skipped = 0;
        for (const r of m.reports) {
          const valid =
            r &&
            typeof r === "object" &&
            REPORT_KINDS.includes(r.kind) &&
            Number.isFinite(r.at) &&
            ["source", "translation", "note"].every((f) => r[f] == null || typeof r[f] === "string");
          if (!valid || seen.has(key(r)) || reports.length >= REPORT_LIMIT) {
            skipped++;
            continue;
          }
          const clean = {};
          for (const f of ["at", "kind", "url", "novel", "chapter", "source", "translation", "note", "model", "thinking", "novelPrompt", "prompt", "version"])
            if (r[f] !== undefined) clean[f] = typeof r[f] === "string" ? r[f].slice(0, 4000) : r[f];
          reports.push(clean);
          seen.add(key(r));
          added++;
        }
        if (added) await saveLocal({ folioReports: reports });
        return { added, skipped };
      });
    if (m.type === "reportList" && trusted)
      return { reports: (await local.get("folioReports")).folioReports || [] };
    if (m.type === "reportClear" && trusted) {
      const n = ((await local.get("folioReports")).folioReports || []).length;
      await local.remove("folioReports");
      return { removed: n };
    }
    // Diario de traducción (0.4.26): el lector añade registros y descarga; Configuración también
    // descarga, consulta y borra.
    if (m.type === "journalAdd" && page) return serial("journal", () => journalAdd(m.record));
    if (m.type === "journalExport" && (page || trusted))
      return journalExport(m.days === 7 ? 7 : 1);
    if (m.type === "journalInfo" && trusted) {
      const list = (await local.get("folioJournal")).folioJournal || [];
      return { records: list.length, days: [...new Set(list.map((r) => r.day))].sort() };
    }
    if (m.type === "journalClear" && trusted)
      return serial("journal", async () => {
        await local.remove("folioJournal");
        return { cleared: true };
      });
    if (!page) throw Error("Origen no autorizado.");
    // 0.4.24: en cola, para que dos pestañas que guardan a la vez no se pisen la lista.
    if (m.type === "reportSave") return serial("reports", () => saveReport(m, ctx));
    const tab = ctx.tab,
      k = "job:" + tab;
    // La URL del mensaje viene del lector (en la extensión, el content script aislado, nunca la
    // página). ctx.url puede quedar atrasada tras pushState; se exige el mismo origen.
    const live = typeof m.url === "string" ? m.url : ctx.url;
    let parsed;
    try {
      parsed = new URL(live);
      if (parsed.origin !== new URL(ctx.url).origin || !/^https?:$/.test(parsed.protocol))
        throw Error();
    } catch {
      throw Error("URL del capítulo no autorizada.");
    }
    if (m.type === "editVersion") {
      if (!(await ready)) throw Error(lockMessage);
      if (
        !Array.isArray(m.keyText) ||
        !m.keyText.length ||
        m.keyText.length > 1500 ||
        m.keyText.some((x) => typeof x !== "string")
      )
        throw Error("Texto de edición inválido.");
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([chapterKey(live), m.keyText])),
      );
      const id =
        "folioEdit:" +
        Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join("");
      const auditText =
        Array.isArray(m.auditText) &&
        m.auditText.length === m.keyText.length &&
        m.auditText.every((x) => x === null || typeof x === "string")
          ? m.auditText
          : [];
      const chapter = chapterKey(live);
      return serial(id, async () => {
        const old = (await local.get(id))[id];
        if (m.action === "load") {
          if (old) return { record: old };
          const found = await findEditVersion(chapter, m.keyText, auditText);
          return found ? { record: found, recovered: true } : { record: null };
        }
        if (m.action === "delete") {
          if (!old || m.expected !== old.version)
            throw Error("Carga primero la última versión guardada.");
          await local.remove(id);
          return { record: { version: 0 } };
        }
        if (
          m.action !== "save" ||
          !Array.isArray(m.changes) ||
          m.changes.length > 500 ||
          !Number.isInteger(m.cursor) ||
          m.cursor < 0 ||
          m.cursor > m.changes.length
        )
          throw Error("Historial inválido o superior a 500 cambios.");
        if (m.expected !== (old?.version || 0))
          throw Error("Hay otra versión guardada. Exporta tus cambios antes de cargarla.");
        const changes = m.changes.map(({ kind, index, quote, replacement, before }) => {
          if (
            !["source", "audit"].includes(kind) ||
            !Number.isInteger(index) ||
            index < 0 ||
            index >= m.keyText.length ||
            typeof before !== "string" ||
            typeof quote !== "string" ||
            !quote.trim() ||
            quote.length > 2000 ||
            typeof replacement !== "string" ||
            replacement.length > 3000 ||
            !before.includes(quote) ||
            before.indexOf(quote) !== before.lastIndexOf(quote)
          )
            throw Error("La corrección no corresponde a una cita única.");
          return { kind, index, quote, replacement, before };
        });
        // 0.4.24: el capítulo y la fecha permiten recuperar la versión si cambia el texto.
        const record = {
          version: m.expected + 1,
          changes,
          cursor: m.cursor,
          chapter,
          at: Date.now(),
        };
        if (new Blob([JSON.stringify(record)]).size > 500000)
          throw Error("Historial superior a 500 KB. Descarga la edición para conservarla.");
        await ensureSpace(jsonBytes(record) - jsonBytes(old) + (old ? 0 : id.length));
        await saveLocal({ [id]: record });
        return { record };
      });
    }
    if (m.type === "disarm") {
      await session.remove("armed:" + tab);
      return {};
    }

    const getJob = async () => {
      const job = (await session.get(k))[k];
      if (!job || job.token !== m.token || job.url !== live)
        throw Error("Sesión inválida. Inicia de nuevo.");
      return job;
    };
    if (m.type === "begin")
      return serial(tab, async () => {
        if (running.get(tab)) throw Error("Hay solicitudes en curso.");
        const s = await settings();
        const current = chapterKey(live),
          key = m.selection || current.length > 2000 ? null : novelKey(live);
        let entry = null;
        if (s.memory && key) {
          entry = await serial("library", async () => {
            const lib = await library();
            if (!Object.hasOwn(lib, key)) {
              if (Object.keys(lib).length >= 100) return null;
              // 0.4.25 (N9): preparar o reabrir sin coste ya no crea novelas vacías en la
              // biblioteca; se crean al traducir o al guardar la primera memoria.
              if (m.cacheOnly === true) return cleanEntry();
              lib[key] = cleanEntry();
              await saveLocal({ novelLibrary: lib });
            }
            return validateLibrary({ [key]: lib[key] })[key];
          });
          if (entry?.prompt) s.prompt = entry.prompt;
        }
        const catalog = (await local.get("modelCatalog")).modelCatalog || [],
          cap = catalog.find((x) => x.id === s.model) || null;
        if (!m.selection && s.navigation !== "manual")
          await session.set({ ["armed:" + tab]: { origin: parsed.origin } });
        else await session.remove("armed:" + tab);
        const token = crypto.randomUUID();
        await session.set({
          [k]: {
            token,
            remaining: s.maxRequests,
            settings: s,
            url: live,
            cacheOnly: m.cacheOnly === true,
            key,
            current,
            entry: entry
              ? {
                  terms: entry.terms.map(
                    ({
                      source,
                      target,
                      note,
                      category,
                      gender,
                      genderConflict,
                      aliases,
                      translationManual,
                      origin,
                      history,
                    }) => ({
                      source,
                      target,
                      note,
                      category,
                      gender,
                      genderConflict,
                      aliases,
                      translationManual,
                      origin,
                      recurrence: history?.length || 0,
                    }),
                  ),
                  // Solo los resúmenes que usa la traducción: con miles de capítulos, la
                  // biblioteca entera no cabría en session.
                  chapters: priorSummaries(entry.chapters, current),
                }
              : null,
            cap,
            memoryRemaining: 1,
            editorialOnly: m.editorial === true,
            editorialRemaining: m.editorial === true ? 1 : 0,
          },
        });
        return {
          token,
          chunkSize: s.chunkSize,
          maxRequests: s.maxRequests,
          concurrency: s.concurrency,
          legacyChunkSize: s.legacyChunkSize,
          autoMinimize: s.autoMinimize,
          inputRate: s.inputRate,
          outputRate: s.outputRate,
          cache: s.cache,
          thinking: s.thinking,
          memoryThinking: s.memoryThinking,
          translationTimeout: s.translationTimeout,
          memoryTimeout: s.memoryTimeout,
          stream: s.stream,
          recover: s.recover,
          partial: s.partial,
          model: s.model,
          journal: s.journal,
          memory: !!entry,
          memoryNotice:
            s.memory && !m.selection
              ? !key
                ? "Ruta de novela no reconocida."
                : !entry
                  ? "Biblioteca llena (100 novelas)."
                  : chapterOrder(current) == null
                    ? "Orden incierto. Se omiten resúmenes anteriores."
                    : ""
              : "",
          autoMemory: s.autoMemory,
          memoryKey: entry ? key : null,
          memoryDone: memoryState(entry, current) === "done",
          memoryState: memoryState(entry, current),
          chapterKey: current,
          navigation: s.navigation,
        };
      });
    if (m.type === "finish")
      return serial(tab, async () => {
        if (running.get(tab)) throw Error("Aún hay solicitudes activas.");
        const job = (await session.get(k))[k];
        if (job?.token === m.token) await session.remove(k);
        return {};
      });
    if (m.type === "editorial") {
      const job = await getJob(),
        s = job.settings;
      if (job.cacheOnly || !job.editorialOnly)
        throw Error("Se requiere autorización editorial independiente.");
      const items = validateEditorialInput(m.kind, m.items);
      if (!s.apiKey || !s.model) throw Error("Configura Venice.");
      const context = contextualMemory(
          job.entry,
          items.map((x) => x.source),
          "",
          job.current,
        ),
        body = editorialBody(s, job.cap, m.kind, items, context);
      const reserved = await serial(tab, async () => {
        const j = await getJob();
        if (!j.editorialRemaining || running.get(tab)) return false;
        j.editorialRemaining = 0;
        await session.set({ [k]: j });
        running.set(tab, 1);
        return true;
      });
      if (!reserved) return { limit: true };
      let usage = {};
      try {
        const r = await request("/chat/completions", s, body, "memory");
        usage = usageTotals(r.usage);
        const c = r.choices?.[0];
        if (!c || c.finish_reason !== "stop")
          throw Error("Informe incompleto: " + requestDiagnostics(body, c?.finish_reason, usage));
        return {
          attempted: true,
          ...parseEditorial(c.message?.content, m.kind, items),
          usage,
          diagnostics: requestDiagnostics(body, c.finish_reason, usage),
        };
      } catch (e) {
        return { attempted: true, failed: true, error: String(e.message || e), usage };
      } finally {
        running.delete(tab);
      }
    }
    if ((m.type === "remember" || m.type === "translate") && (await getJob()).editorialOnly)
      throw Error("Sesión exclusiva de revisión editorial.");
    if (m.type === "remember") {
      const job = await getJob(),
        s = job.settings;
      if (job.cacheOnly || !job.entry || !job.key || !s.memory)
        throw Error("Memoria no habilitada para esta página.");
      const source = m.source,
        translation = m.translation;
      if (
        typeof source !== "string" ||
        typeof translation !== "string" ||
        !source.trim() ||
        !translation.trim() ||
        source.length + translation.length > MEMORY_LIMIT
      )
        throw Error(
          "Memoria: capítulo demasiado grande (máximo 60.000 caracteres entre original y traducción).",
        );
      // Con capacidades conocidas, se comprueba que la entrada quepa en el contexto del modelo
      // (estimación prudente: 3 caracteres por token más el prompt y la salida).
      if (job.cap?.contextLimit) {
        const needed =
          Math.ceil((source.length + translation.length + MEMORY_PROMPT.length) / 3) +
          memoryOutputLimit(s, job.cap, source.length + translation.length);
        if (needed > job.cap.contextLimit)
          throw Error(
            `Memoria: el capítulo no cabe en el contexto del modelo (≈${needed.toLocaleString("es")} de ${job.cap.contextLimit.toLocaleString("es")} tokens). No se envió la solicitud.`,
          );
      }
      if (!s.apiKey || !s.model) throw Error("Configura Venice.");
      const params = reasoningParams(s.memoryThinking, job.cap);
      const memKey = job.key + "\n" + job.current;
      const reserved = await serial(tab, async () => {
        const j = await getJob();
        if (!j.memoryRemaining || running.get(tab)) return false;
        const ok = await serial("library", async () => {
          const lib = await library();
          if (!lib[j.key] && Object.keys(lib).length >= 100)
            throw Error("Biblioteca llena (100 novelas). No se envió la solicitud.");
          const e = lib[j.key] || cleanEntry();
          if (memoryInflight.has(memKey)) return false;
          const clean = cleanEntry(e),
            state = memoryState(clean, j.current);
          if (state === "done" || (state === "failed" && m.retry !== true)) return false;
          clean.attempts = [...new Set([...clean.attempts, j.current])].slice(-MAX_ATTEMPTS);
          clean.chapters = clean.chapters.filter((c) => c.url !== j.current); // Reserve space before making a paid request. Attempts alone mark unfinished work.
          const storage = local;
          if (!unlimited && storage.getBytesInUse && storage.QUOTA_BYTES) {
            const free = storage.QUOTA_BYTES - (await storage.getBytesInUse(null));
            const reserve = 160000 + (clean.terms.length + 40) * (new Blob([j.current]).size + 100);
            if (free < reserve)
              throw Error(
                "Espacio insuficiente para memoria. Exporta y libera espacio antes de continuar. No se envió la solicitud.",
              );
          }
          lib[j.key] = cleanEntry(clean);
          await saveLocal({ novelLibrary: lib });
          memoryInflight.add(memKey);
          return true;
        });
        if (!ok) return false;
        j.memoryRemaining = 0;
        try {
          await session.set({ [k]: j });
        } catch (e) {
          memoryInflight.delete(memKey);
          throw e;
        }
        running.set(tab, 1);
        return true;
      });
      if (!reserved)
        return {
          skipped: true,
          state: memoryState(cleanEntry((await library())[job.key]), job.current),
        };
      let usage = {};
      try {
        const prior = priorCharacters((await library())[job.key], source, job.current);
        const r = await request(
          "/chat/completions",
          s,
          {
            model: s.model,
            messages: [
              { role: "system", content: MEMORY_PROMPT },
              {
                role: "user",
                content: JSON.stringify({
                  original: source,
                  traduccion: translation,
                  ...(prior.length ? { personajesPrevios: prior } : {}),
                }),
              },
            ],
            temperature: 0.1,
            max_tokens: memoryOutputLimit(s, job.cap, source.length + translation.length),
            stream: false,
            ...params,
          },
          "memory",
        );
        usage = usageTotals(r.usage);
        const c = r.choices?.[0];
        if (!c || c.finish_reason !== "stop")
          throw Error(
            "Memoria incompleta · finalización: " +
              (c?.finish_reason || "ausente") +
              " · límite: " +
              memoryOutputLimit(s, job.cap, source.length + translation.length) +
              " · razonamiento solicitado: " +
              s.memoryThinking +
              " · tokens de razonamiento: " +
              (usage.reasoning ?? "no informados"),
          );
        const result = parseMemory(c.message?.content, source, translation);
        const report = await serial("library", async () => {
          const lib = await library();
          if (!lib[job.key]) throw Error("La novela fue eliminada durante la generación.");
          const report = mergeReport(lib[job.key], result, job.current);
          lib[job.key] = report.entry;
          await saveLocal({ novelLibrary: lib });
          const verified = cleanEntry((await library())[job.key]);
          if (
            JSON.stringify(verified.terms) !== JSON.stringify(report.entry.terms) ||
            !verified.chapters.some((c) =>
              result.review
                ? c.url === job.current && c.state === "failed"
                : c.url === job.current && c.state === "done" && c.summary === result.summary,
            )
          )
            throw Error("No se pudo verificar el guardado del resumen.");
          return {
            added: report.added,
            existing: report.existing,
            discarded: report.discarded,
            total: report.total,
            summaries: report.summaries,
          };
        });
        if (result.review)
          return {
            failed: true,
            attempted: true,
            usage,
            error:
              "Resumen descartado por afirmaciones contradictorias (" +
              (result.warnings.join(" ") || "sin detalle") +
              "). El glosario sí se actualizó. Revisa el capítulo y reintenta.",
            ...report,
          };
        return {
          remembered: true,
          usage,
          attempted: true,
          terms: result.candidates,
          ...report,
          chapterKey: job.current,
        };
      } catch (e) {
        try {
          await serial("library", async () => {
            const lib = await library();
            if (!lib[job.key]) return;
            const entry = cleanEntry(lib[job.key]);
            if (memoryState(entry, job.current) === "done") return;
            entry.chapters = entry.chapters.filter((c) => c.url !== job.current);
            if (entry.chapters.length < MAX_CHAPTERS)
              entry.chapters.push({
                url: job.current,
                state: "failed",
                summary: "",
                facts: "",
                error: String(e.message || e),
                at: Date.now(),
              });
            lib[job.key] = cleanEntry(entry);
            await local.set({ novelLibrary: lib });
          });
        } catch {}
        return { failed: true, attempted: true, usage, error: String(e.message || e) };
      } finally {
        running.delete(tab);
        memoryInflight.delete(memKey);
      }
    }
    if (m.type !== "translate") throw Error("Operación desconocida.");
    const job = await getJob(),
      s = job.settings,
      texts = m.texts,
      context = m.context;
    if (
      !Array.isArray(texts) ||
      texts.length < 1 ||
      texts.length > 40 ||
      texts.some((t) => typeof t !== "string" || !t.trim()) ||
      texts.reduce((n, t) => n + t.length, 0) > Math.max(s.chunkSize, 4000) ||
      typeof context !== "string" ||
      context.length > 900
    )
      throw Error("Fragmento inválido o demasiado grande.");
    const memory = contextualMemory(job.entry, texts, context, job.current); // Preserve paid translations across memory and reasoning updates; prompt/model still distinguish caches.
    const scope = job.key || novelKey(live) || chapterKey(live);
    const hash = await cacheKey(s, texts, context, scope);
    const usable = (saved) =>
      Array.isArray(saved) &&
      saved.length === texts.length &&
      saved.every((t) => typeof t === "string" && t.trim());
    // 0.4.25 (F18): una traducción guardada puede ser anterior a un cambio manual del glosario.
    // No se invalida (está pagada), pero se avisa con los términos afectados.
    const staleTerms = (translations) => {
      const out = [],
        text = translations.join("\n");
      for (const t of job.entry?.terms || []) {
        if (!t.translationManual && t.origin !== "manual") continue;
        if (t.source === t.target && !countLiteral(texts.join("\n"), t.source)) continue;
        if (countLiteral(texts.join("\n"), t.source) && !countLiteral(text, t.target))
          out.push(t.source + " → " + t.target);
        if (out.length >= 5) break;
      }
      return out;
    };
    const fromCache = (translations) => {
      const stale = staleTerms(translations);
      return { translations, cached: true, ...(stale.length ? { stale } : {}) };
    };
    if (s.cache && m.fresh !== true) {
      const saved = await cacheGet(hash);
      if (usable(saved)) return fromCache(saved);
      // 0.4.24: las páginas sin ruta de novela usaban la identidad antigua del capítulo como
      // ámbito de caché. Se busca también ahí para no volver a pagar traducciones ya hechas.
      const legacy = !job.key && !novelKey(live) ? legacyChapterKey(live) : scope;
      if (legacy !== scope) {
        const oldHash = await cacheKey(s, texts, context, legacy);
        const previous = await cacheGet(oldHash);
        if (usable(previous)) {
          try {
            await cache.put(hash, previous);
          } catch {}
          return fromCache(previous);
        }
      }
    }
    if (job.cacheOnly || m.cacheOnly === true) {
      if (s.partial && s.cache) {
        const p = await cacheGet("partial:" + hash);
        if (Array.isArray(p) && p.length === texts.length && p.some(Boolean))
          return { partial: p, cached: true };
      }
      return { miss: true };
    }
    if (texts.reduce((n, t) => n + t.length, 0) > s.chunkSize)
      throw Error("Fragmento supera el tamaño configurado.");
    if (!s.apiKey || !s.model) throw Error("Configura y guarda tu clave y modelo de Venice.");
    // Reserve each paid attempt atomically before fetch; never retry automatically.
    const body = completionBody(s, texts, context, memory, job.cap);
    if (typeof m.reference === "string" && m.reference.length > 0 && m.reference.length <= 900) {
      const payload = JSON.parse(body.messages[1].content);
      payload.traduccion_previa = m.reference;
      body.messages[1].content = JSON.stringify(payload);
    }
    // F14: si otra pestaña ya está pagando exactamente este fragmento (mismo texto, contexto,
    // modelo, prompt y novela), se espera su resultado en lugar de pagar dos veces.
    for (let i = 0; i < 3 && shared.has(hash); i++) {
      const other = await shared.get(hash);
      if (other?.translations && usable(other.translations))
        return { translations: other.translations, cached: false, shared: true };
    }
    let settle;
    const mine = new Promise((resolve) => (settle = resolve));
    shared.set(hash, mine);
    try {
      return await paidTranslation();
    } finally {
      if (shared.get(hash) === mine) shared.delete(hash);
      settle(null);
    }
    async function paidTranslation() {
    const attemptKey = tab + ":" + hash;
    const reserved = await serial(tab, async () => {
      const j = await getJob();
      if (j.cacheOnly) throw Error("Sesión de solo caché.");
      if (inflight.has(attemptKey)) throw Error("Este fragmento ya se está traduciendo.");
      if (j.remaining <= 0) return false;
      if ((running.get(tab) || 0) >= s.concurrency) throw Error("Concurrencia máxima alcanzada.");
      j.remaining--;
      await session.set({ [k]: j });
      running.set(tab, (running.get(tab) || 0) + 1);
      inflight.add(attemptKey);
      return true;
    });
    if (!reserved) return { limit: true };
    let usage = {},
      recoverable = false,
      cause = "other";
    try {
      const r = await request("/chat/completions", s, body);
      usage = usageTotals(r.usage);
      const c = r.choices?.[0];
      if (!c || c.finish_reason === "length") {
        recoverable = true;
        cause = c ? "length" : "empty";
        throw Error(
          "Respuesta incompleta (length). No se guardó como traducción ni se envió a memoria.",
        );
      }
      if (c.finish_reason !== "stop")
        throw Error("Venice terminó sin una respuesta utilizable: " + c.finish_reason);
      let translations,
        joined = [];
      try {
        const parsed = parseTranslationInfo(c.message?.content, texts.length, texts);
        translations = parsed.out;
        joined = parsed.joined;
      } catch (e) {
        recoverable = true;
        cause = "format";
        const partial = s.partial ? parsePartial(c.message?.content, texts.length, texts) : null;
        if (partial) {
          if (s.cache)
            try {
              await cache.put("partial:" + hash, partial);
            } catch {}
          return {
            partial,
            attempted: true,
            usage,
            recoverable: true,
            error: "Respuesta parcial: se conservaron identificadores únicos válidos.",
          };
        }
        throw e;
      }
      let warning = "";
      if (s.cache)
        try {
          await cache.put(hash, translations, "partial:" + hash);
        } catch {
          warning = "No se pudo guardar la caché.";
        }
      settle({ translations });
      return {
        translations,
        cached: false,
        attempted: true,
        usage,
        warning,
        ...(joined.length ? { joined } : {}),
        diagnostics: requestDiagnostics(body, c.finish_reason, usage),
      };
    } catch (e) {
      return {
        failed: true,
        attempted: true,
        usage,
        recoverable,
        cause,
        error:
          e instanceof SyntaxError
            ? "La IA no devolvió JSON válido. No se aplicó la respuesta."
            : String(e.message || e),
      };
    } finally {
      inflight.delete(attemptKey);
      const n = (running.get(tab) || 1) - 1;
      if (n) running.set(tab, n);
      else running.delete(tab);
    }
    }
  }

  // Al cerrar el lector (en la extensión, la pestaña) se olvida su sesión.
  function forgetTab(tab) {
    return serial(tab, async () => {
      await session.remove("job:" + tab);
      await session.remove("armed:" + tab);
    });
  }
  return { handle, settings, forgetTab };
}
