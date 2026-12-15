import {
  relevance,
  EFFORTS,
  CATEGORIES,
  GENDERS,
  chapterLabel,
  chapterOrder as chapterNumber,
  termKey,
  mergeGlossary,
  validateGlossary,
} from "./engine/memory.js";
import {
  TEST_MODEL,
  DEFAULTS,
  DEFAULT_PROMPT,
  LITERARY_PROMPT,
  normalizeSettings,
} from "./engine/core.js";
const $ = (id) => document.getElementById(id),
  status = (t) => ($("status").textContent = t);
const manifest = chrome.runtime.getManifest?.();
if (manifest) $("version").textContent = "V" + manifest.version;
try {
  if (typeof chrome.storage.local.setAccessLevel !== "function") throw Error("old");
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
} catch (e) {
  document.body.textContent =
    e?.message === "old"
      ? "Folio necesita Chrome 140 o posterior para proteger la clave API. Actualiza el navegador."
      : "No se pudo proteger el almacenamiento. Recarga la extensión antes de configurar la clave.";
  throw Error("Acceso bloqueado");
}
const savedSettings = (await chrome.storage.local.get("settings")).settings;
const s = normalizeSettings(savedSettings || DEFAULTS);
let catalog = (await chrome.storage.local.get("modelCatalog")).modelCatalog || [];
let lib = {},
  dirty = false,
  conflict = false,
  draft = [],
  lastNovel = "",
  selected = new Set(),
  tabMode = "all",
  visibleIndices = [];
$("translationTimeout").value = s.translationTimeout;
$("memoryTimeout").value = s.memoryTimeout;
$("memoryMaxTokens").value = s.memoryMaxTokens;
$("stream").checked = s.stream;
$("navigation").value = s.navigation;
$("memory").checked = s.memory;
$("autoMemory").checked = s.autoMemory;
$("partial").checked = s.partial;
$("recover").checked = s.recover;
$("key").value = s.apiKey;
$("model").value = s.model || TEST_MODEL;
$("prompt").value = s.prompt;
$("chunk").value = s.chunkSize;
$("limit").value = s.maxRequests;
$("cache").checked = s.cache;
$("concurrency").value = s.concurrency;
$("autoMinimize").checked = s.autoMinimize;
$("journal").checked = s.journal !== false;
$("inputRate").value = s.inputRate ?? "";
$("outputRate").value = s.outputRate ?? "";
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
let storedProfile = s;
function showProfile() {
  const a = $("thinking").value,
    b = $("memoryThinking").value,
    n = $("concurrency").value;
  const label = (x, y, z) => profileName(x, y) + " · " + x + " / " + y + " · simultáneas " + z;
  const last = label(
    storedProfile.thinking,
    storedProfile.memoryThinking,
    storedProfile.concurrency,
  );
  const draftLabel = label(a, b, n);
  $("profileState").textContent =
    "Guardado · " +
    last +
    (draftLabel === last ? "" : "\nSin guardar · " + draftLabel) +
    "\nLos cambios se aplican a la próxima tanda.";
}
bind("saveHere", save);
for (const id of ["thinking", "memoryThinking", "concurrency"])
  $(id).addEventListener("change", showProfile);
async function save() {
  if (/^VENICE[-_]ADMIN[-_]KEY[-_]/i.test($("key").value.trim()))
    throw Error("Usa una clave de inferencia. Folio no necesita permisos de administrador.");
  const x = normalizeSettings({
    translationTimeout: $("translationTimeout").value,
    memoryTimeout: $("memoryTimeout").value,
    memoryMaxTokens: $("memoryMaxTokens").value,
    stream: $("stream").checked,
    navigation: $("navigation").value,
    memory: $("memory").checked,
    autoMemory: $("autoMemory").checked,
    partial: $("partial").checked,
    memoryThinking: $("memoryThinking").value,
    thinking: $("thinking").value,
    recover: $("recover").checked,
    apiKey: $("key").value,
    model: $("model").value,
    prompt: $("prompt").value,
    chunkSize: $("chunk").value,
    maxRequests: $("limit").value,
    cache: $("cache").checked,
    concurrency: $("concurrency").value,
    legacyChunkSize: s.legacyChunkSize,
    autoMinimize: $("autoMinimize").checked,
    journal: $("journal").checked,
    inputRate: $("inputRate").value,
    outputRate: $("outputRate").value,
  });
  await chrome.storage.local.set({ settings: x });
  for (const k of ["translationTimeout", "memoryTimeout", "memoryMaxTokens", "concurrency"])
    $(k).value = x[k];
  $("chunk").value = x.chunkSize;
  $("limit").value = x.maxRequests;
  storedProfile = x;
  showProfile();
  status("Configuración guardada.");
  return x;
}
async function send(m) {
  const r = await chrome.runtime.sendMessage(m);
  if (!r?.ok) throw Error(r?.error || "Sin respuesta.");
  return r;
}
function bind(id, fn) {
  $(id).onclick = async () => {
    $(id).disabled = true;
    try {
      await fn();
    } catch (e) {
      status(e.message);
    } finally {
      $(id).disabled = false;
    }
  };
}
bind("testTranslation", async () => {
  const report = $("testReport");
  report.textContent = "";
  if ($("model").value.trim() !== TEST_MODEL || !$("key").value.trim()) {
    report.textContent = "Indica la clave y el modelo " + TEST_MODEL + ". No se realizó la prueba.";
    return;
  }
  if (
    !confirm(
      "¿Guardar la configuración y enviar “The rain stopped at dawn.” a " +
        TEST_MODEL +
        "? Una solicitud de pago, máximo 256 tokens de salida y sin reintentos. El límite de USD 2 debe estar configurado en Venice.",
    )
  )
    return;
  try {
    await save();
    report.textContent = "Esperando la traducción…";
    const r = await send({ type: "testTranslation" });
    report.textContent = [
      r.model,
      "The rain stopped at dawn.",
      r.sample,
      (r.ms / 1000).toFixed(1) +
        " s · Tokens de entrada " +
        (r.usage.input ?? "—") +
        " · salida " +
        (r.usage.output ?? "—") +
        " · total " +
        (r.usage.total ?? "—"),
    ].join("\n");
  } catch (e) {
    report.textContent = "Prueba sin completar. " + e.message;
  }
});
bind("save", save);
bind("list", async () => {
  await save();
  status("Consultando Venice…");
  const r = await send({ type: "models" });
  catalog = r.catalog || [];
  refreshCapabilities();
  $("models").replaceChildren(
    ...r.models.map((x) => {
      const o = document.createElement("option");
      o.value = x;
      return o;
    }),
  );
  if (!$("model").value && r.models.length === 1) {
    $("model").value = r.models[0];
    refreshCapabilities();
    await save();
  }
  status(
    `Conexión correcta. ${r.models.length} modelos encontrados. Escribe o elige un ID en el campo y guarda.`,
  );
});
bind("remove", async () => {
  $("key").value = "";
  await save();
  status(
    "Clave eliminada de la configuración. Una tanda ya iniciada conserva su configuración hasta finalizar.",
  );
});
bind("stats", async () => status(`${(await send({ type: "cacheStats" })).count} lotes en caché.`));
bind("clear", async () => {
  if (confirm("¿Eliminar todas las traducciones locales?")) {
    await send({ type: "clearCache" });
    status("Caché eliminada.");
  }
});
const megabytes = (n) => (n / 1048576).toFixed(1).replace(".", ",") + " MB";
async function showStorage() {
  const r = await send({ type: "storageInfo" });
  const used =
    r.used != null && r.quota
      ? `Espacio usado: ${megabytes(r.used)} de ${megabytes(r.quota)} (${Math.round((r.used / r.quota) * 100)} %). `
      : r.used != null
        ? `Espacio usado: ${megabytes(r.used)} (sin límite fijo). `
        : "";
  $("storageInfo").textContent =
    used + `Versiones de edición guardadas: ${r.editVersions} (${megabytes(r.editBytes)}).`;
  return r;
}
bind("storageCheck", showStorage);
bind("editVersionsClear", async () => {
  const r = await showStorage();
  if (!r.editVersions) {
    status("No hay versiones de edición guardadas.");
    return;
  }
  if (
    confirm(
      `¿Borrar las ${r.editVersions} versiones de edición guardadas? Las traducciones, la caché y la biblioteca no se tocan. Descarga antes las ediciones que quieras conservar.`,
    )
  ) {
    const done = await send({ type: "editVersionsClear" });
    await showStorage();
    status(`${done.removed} versiones de edición borradas.`);
  }
});
$("reset").onclick = () => {
  $("prompt").value = DEFAULT_PROMPT;
  status("Prompt restaurado. Guarda los cambios.");
};

// Perfil recomendado según la evaluación del 14-12-2026: el razonamiento bajo subió la calidad
// del 70 % al 92 % con unas 4 veces más tokens de salida (tools/eval/baselines/).
$("optimize").onclick = () => {
  $("chunk").value = 3500;
  $("concurrency").value = 2;
  $("recover").checked = true;
  profile("hybrid");
  showProfile();
  status(
    $("thinking").value === "low"
      ? "Perfil recomendado aplicado: razonamiento bajo para traducir (más calidad, más tokens) y desactivado para la memoria. Tu límite de solicitudes no cambió. Guarda para confirmar."
      : "Aplicados el tamaño de lote, las solicitudes simultáneas y la recuperación. Para el razonamiento bajo recomendado, pulsa antes «Consultar modelos». Guarda para confirmar.",
  );
};

$("literary").onclick = () => {
  $("prompt").value = LITERARY_PROMPT;
  status(
    "Prompt V0.2 preparado. Guarda para confirmar. La caché del prompt anterior seguirá almacenada.",
  );
};

const labels = {
  auto: "Automático",
  off: "Solicitar desactivación",
  none: "Ninguno (nivel none)",
  minimal: "Mínimo",
  low: "Bajo",
  medium: "Medio",
  high: "Alto",
  xhigh: "Extra alto",
  max: "Máximo",
};
function refreshCapabilities(initial = false) {
  const cap = catalog.find((c) => c.id === $("model").value.trim());
  for (const [id, prior] of [
    ["thinking", s.thinking],
    ["memoryThinking", s.memoryThinking],
  ]) {
    const e = $(id);
    let old = initial ? prior : e.value;
    // 0.4.25 (F15): en un perfil nuevo sin capacidades consultadas, «bajo» no está confirmado y
    // la primera traducción fallaba. Se propone automático hasta consultar los modelos.
    if (!savedSettings && id === "thinking" && old === "low" && !cap?.options.includes("low"))
      old = "auto";
    const allowed = ["auto", "off", ...(cap?.options || [])];
    e.replaceChildren(...allowed.map((v) => new Option(labels[v], v)));
    if (!allowed.includes(old) && old && EFFORTS.includes(old)) {
      const o = new Option(labels[old] + " (no confirmado; consulta modelos)", old);
      o.disabled = true;
      e.add(o);
      e.value = old;
    } else e.value = allowed.includes(old) ? old : "auto";
  }
  showProfile();
  $("capInfo").textContent = cap
    ? `Niveles declarados: ${cap.options.join(", ") || "ninguno"} · predeterminado: ${cap.default || "no declarado"}. Desactivación solicitada, no garantizada.`
    : "Capacidades no consultadas. Automático o solicitar desactivación; consulta modelos para niveles específicos.";
}
refreshCapabilities(true);
$("models").replaceChildren(...catalog.map((x) => new Option(x.id, x.id)));
$("model").addEventListener("input", () => refreshCapabilities());
function profile(kind) {
  const cap = catalog.find((c) => c.id === $("model").value.trim());
  const desired =
    kind === "fast"
      ? "off"
      : kind === "editorial"
        ? cap?.options.includes("medium")
          ? "medium"
          : "high"
        : "low";
  if (
    desired !== "off" &&
    (!cap?.options.includes(desired) || (kind === "balanced" && !cap.options.includes("low")))
  ) {
    status(
      "Consulta los modelos. El catálogo actual no confirma este perfil. Se conserva la selección anterior.",
    );
    return;
  }
  $("thinking").value = desired;
  $("memoryThinking").value = kind === "balanced" ? "low" : "off";
  showProfile();
  status(
    "Perfil preparado. Traducción " +
      desired +
      " · memoria " +
      $("memoryThinking").value +
      ". Se mantienen recuperación y presupuestos. Guarda para confirmar.",
  );
}
for (const id of ["fast", "balanced", "editorial", "hybrid"]) $(id).onclick = () => profile(id);
function node(tag, text) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  return n;
}
function markDirty() {
  dirty = true;
  $("libraryState").textContent = conflict
    ? "La biblioteca cambió. Actualiza antes de guardar."
    : "Cambios sin guardar. Pulsa Guardar glosario y prompt.";
}
const categoryLabels = {
  character: "Personaje",
  place: "Lugar",
  group: "Grupo",
  object: "Objeto",
  ability: "Habilidad",
  title: "Título / rango",
  organization: "Organización",
  species: "Especie / raza",
  technology: "Tecnología",
  treatment: "Tratamiento",
  cultivation: "Nivel de cultivo",
  other: "Otro",
  unknown: "Sin clasificar",
};
const genderLabels = {
  unknown: "Desconocido",
  male: "Masculino",
  female: "Femenino",
  nonbinary: "No binario",
  variable: "Variable",
  other: "Otro",
};
// 0.4.25 (F16): el JSON del glosario se regenera como mucho cada 300 ms al escribir; antes se
// serializaban los 400 términos con su historial en cada pulsación.
let draftTimer = null;
function flushDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  $("terms").value = JSON.stringify(draft, null, 2);
}
function updateDraft() {
  markDirty();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(flushDraft, 300);
}
function selectField(values, labels, value, aria, change) {
  const select = node("select");
  select.setAttribute("aria-label", aria);
  select.replaceChildren(...values.map((v) => new Option(labels[v], v)));
  select.value = values.includes(value) ? value : "unknown";
  select.onchange = () => change(select.value);
  return select;
}
function renderFilters() {
  const filter = $("termChapter"),
    old = filter.value,
    urls = new Set();
  for (const t of draft) {
    if (t.firstDetected) urls.add(t.firstDetected);
    for (const h of t.history || []) urls.add(h.url);
  }
  filter.replaceChildren(
    new Option("Todos los capítulos", ""),
    ...Array.from(urls)
      .sort((a, b) => chapterLabel(a).localeCompare(chapterLabel(b), undefined, { numeric: true }))
      .map((u) => new Option(chapterLabel(u), u)),
  );
  filter.value = urls.has(old) ? old : "";
}
function teachingHints(terms) {
  const names = terms.filter(
    (t) =>
      ["character", "treatment", "title"].includes(t.category) &&
      /^(?:teacher|professor|prof\.)\s+\p{Lu}/u.test(
        t.source.replace(/^\w+/, (w) => w.toLowerCase()),
      ),
  );
  const hints = new Set();
  for (const brief of names)
    for (const full of names) {
      if (full.source.toLowerCase().startsWith(brief.source.toLowerCase() + " "))
        hints.add(brief.source + " / " + full.source);
      if (hints.size >= 4) return [...hints];
    }
  return [...hints];
}
// Texto de búsqueda de cada término; las etiquetas de capítulo del historial son lo costoso.
const labelCache = new Map();
const cachedLabel = (url) => {
  let v = labelCache.get(url);
  if (v === undefined) labelCache.set(url, (v = chapterLabel(url)));
  return v;
};
function haystack(t) {
  return [
    t.source,
    t.target,
    t.note,
    ...(t.aliases || []).flatMap((a) => [a.source, a.target]),
    categoryLabels[t.category],
    genderLabels[t.gender],
    ...(t.history || []).map((h) => cachedLabel(h.url)),
  ]
    .join(" ")
    .toLowerCase();
}
function renderTerms() {
  const hints = teachingHints(draft);
  $("nameHints").hidden = !hints.length;
  $("nameHints").textContent = hints.length
    ? "Revisa posibles variantes de nombre · " +
      hints.join(" · ") +
      ". Comprueba las citas antes de cambiar categorías o fusionar entradas."
    : "";
  const catField = $("termCategory");
  for (const o of catField.options)
    o.disabled =
      !!o.value &&
      ((tabMode === "characters" && o.value !== "character") ||
        (tabMode === "terms" && o.value === "character"));
  if (catField.selectedOptions[0]?.disabled) catField.value = "";
  $("genderFilter").hidden = tabMode !== "characters";
  if (tabMode !== "characters") $("termGender").value = "";
  const active = $("termSelect").checked;
  $("bulkTools").hidden = !active;
  visibleIndices = [];
  $("tabAll").textContent = `Todos (${draft.length})`;
  $("tabCharacters").textContent =
    `Personajes (${draft.filter((t) => t.category === "character").length})`;
  $("tabTerms").textContent =
    `Términos (${draft.filter((t) => t.category !== "character").length})`;
  for (const [id, v] of [
    ["tabAll", "all"],
    ["tabCharacters", "characters"],
    ["tabTerms", "terms"],
  ])
    $(id).setAttribute("aria-pressed", String(tabMode === v));
  $("categoryCounts").textContent = CATEGORIES.map((c) => [
    categoryLabels[c],
    draft.filter((t) => (t.category || "unknown") === c).length,
  ])
    .filter(([, n]) => n)
    .map(([c, n]) => `${c}: ${n}`)
    .join(" · ");
  const q = $("termSearch").value.trim().toLowerCase(),
    category = $("termCategory").value,
    chapter = $("termChapter").value,
    onlyNew = $("termNew").checked,
    rows = $("termRows");
  rows.replaceChildren();
  let visible = 0;
  const sort = $("termSort").value,
    indices = draft.map((_, i) => i);
  const first = (t) => chapterNumber(t.firstDetected) ?? Infinity,
    recent = (t) =>
      Math.max(
        -1,
        ...(t.history || []).map((h) => chapterNumber(h.url) ?? -1),
        chapterNumber(t.firstDetected) ?? -1,
      ),
    frequency = (t) => (t.history || []).reduce((n, h) => n + h.count, 0);
  if (sort !== "original")
    indices.sort((i, j) => {
      const a = draft[i],
        b = draft[j];
      return sort === "alpha"
        ? a.source.localeCompare(b.source)
        : sort === "recent"
          ? recent(b) - recent(a)
          : sort === "old"
            ? first(a) - first(b)
            : frequency(b) - frequency(a);
    });
  indices.forEach((i) => {
    const t = draft[i],
      history = t.history || [];
    if (t.source && t.target) {
      if (
        (tabMode === "characters" && t.category !== "character") ||
        (tabMode === "terms" && t.category === "character")
      )
        return;
      if ($("termGender").value && (t.gender || "unknown") !== $("termGender").value) return;
      if ($("termConflicts").checked && !t.genderConflict && !t.translationConflicts?.length)
        return;
      if (q && !haystack(t).includes(q)) return;
      if (category && (t.category || "unknown") !== category) return;
      if (
        chapter &&
        (onlyNew
          ? t.firstDetected !== chapter
          : !history.some((h) => h.url === chapter) && t.firstDetected !== chapter)
      )
        return;
      if (onlyNew && !chapter && !t.firstDetected) return;
    }
    visible++;
    visibleIndices.push(i);
    const row = node("tr");
    row.dataset.index = i;
    for (const field of ["source", "target", "note"]) {
      const td = node("td"),
        input = node("input");
      input.value = t[field] || "";
      input.maxLength = field === "note" ? 160 : 100;
      input.setAttribute(
        "aria-label",
        field === "source" ? "Original" : field === "target" ? "Traducción" : "Nota",
      );
      const prior = t[field] || "";
      input.oninput = () => {
        draft[i][field] = input.value;
        if (field === "target") t.translationManual = true;
        updateDraft();
      };
      if (field === "source")
        input.onchange = () => {
          if (
            prior.normalize("NFC").trim().toLowerCase() !==
            input.value.normalize("NFC").trim().toLowerCase()
          ) {
            if (
              t.history?.length &&
              !confirm("Cambiar el original reinicia su historial de detección. ¿Continuar?")
            ) {
              t.source = prior;
              input.value = prior;
            } else {
              t.history = [];
              t.firstDetected = "";
              t.translationConflicts = [];
              t.historyMerged = false;
              t.historyTruncated = false;
              t.origin = "manual";
              t.genderEvidence = "";
              t.genderChapter = "";
              if (!t.genderManual) {
                t.gender = "unknown";
                t.genderConflict = false;
              }
            }
            updateDraft();
            renderFilters();
            renderTerms();
          }
        };
      td.append(input);
      row.append(td);
    }
    const metadata = node("td");
    metadata.append(node("small", relevance(t)));
    metadata.append(
      selectField(CATEGORIES, categoryLabels, t.category, "Categoría", (v) => {
        t.category = v;
        if (v !== "character") {
          t.gender = "unknown";
          t.genderManual = false;
          t.genderConflict = false;
          t.genderEvidence = "";
          t.genderChapter = "";
        }
        updateDraft();
        renderTerms();
      }),
    );
    if (t.category === "character") {
      metadata.append(
        selectField(GENDERS, genderLabels, t.gender, "Género del personaje", (v) => {
          t.gender = v;
          t.genderManual = true;
          t.genderConflict = false;
          t.genderEvidence = "";
          t.genderChapter = "";
          updateDraft();
          renderTerms();
        }),
      );
      const lock = node("label");
      const check = node("input");
      check.type = "checkbox";
      check.checked = !!t.genderManual;
      check.onchange = () => {
        t.genderManual = check.checked;
        if (check.checked) t.genderConflict = false;
        updateDraft();
        renderTerms();
      };
      lock.append(check, document.createTextNode(" Género manual"));
      metadata.append(lock);
      if (t.genderConflict) metadata.append(node("small", "Evidencia contradictoria: revisar."));
      if (t.genderEvidence)
        metadata.append(
          node("small", "Cita: " + t.genderEvidence + " · " + chapterLabel(t.genderChapter)),
        );
    }
    const protect = node("label"),
      protectBox = node("input");
    protectBox.type = "checkbox";
    protectBox.checked = !!t.translationManual;
    protectBox.onchange = () => {
      t.translationManual = protectBox.checked;
      updateDraft();
    };
    protect.append(protectBox, document.createTextNode(" Traducción protegida"));
    metadata.append(protect);
    if (t.translationConflicts?.length) {
      const d = node("details");
      d.append(node("summary", `${t.translationConflicts.length} variantes propuestas`));
      for (const c of t.translationConflicts)
        d.append(node("p", `${c.source || t.source} → ${c.target} · ${chapterLabel(c.url)}`));
      const clear = node("button", "Resolver: conservar mi versión");
      clear.onclick = () => {
        t.translationConflicts = [];
        t.translationManual = true;
        updateDraft();
        renderTerms();
      };
      d.append(clear);
      metadata.append(d);
    }
    row.append(metadata);
    const hist = node("td");
    hist.append(
      node(
        "strong",
        t.firstDetected ? "Detectado: " + chapterLabel(t.firstDetected) : "Origen sin registro",
      ),
    );
    if (history.length) {
      const recent = history.at(-1);
      hist.append(node("small", "Último registrado: " + chapterLabel(recent.url)));
      const details = node("details"),
        sum = node(
          "summary",
          `${history.length} capítulos · ${history.reduce((n, h) => n + h.count, 0)} coincidencias`,
        );
      details.append(sum);
      for (const h of history) {
        const line = node("p", `${chapterLabel(h.url)} · ${h.count} coincidencias`);
        line.title = h.url;
        details.append(line);
      }
      if (t.historyMerged)
        details.append(
          node(
            "small",
            "Historial fusionado: los recuentos antiguos compartidos son mínimos, no totales exactos.",
          ),
        );
      if (t.historyTruncated)
        details.append(node("small", "Historial limitado a 1.000 capítulos por término."));
      hist.append(details);
    } else hist.append(node("small", "Sin apariciones verificadas todavía."));
    hist.append(
      node(
        "small",
        t.origin === "manual"
          ? "Añadido manualmente"
          : t.origin === "ai"
            ? "Añadido por IA"
            : "Registro anterior",
      ),
    );
    row.append(hist);
    const td = node("td");
    if (active) {
      const check = node("input");
      check.type = "checkbox";
      check.checked = selected.has(i);
      check.setAttribute("aria-label", "Seleccionar " + t.source);
      check.onchange = () => {
        if (check.checked) selected.add(i);
        else selected.delete(i);
        $("selectionCount").textContent = `${selected.size} seleccionados`;
      };
      td.append(check);
    }
    const del = node("button", "Eliminar");
    del.onclick = () => {
      if (!confirm("¿Eliminar esta entrada?")) return;
      draft.splice(i, 1);
      selected.clear();
      updateDraft();
      renderFilters();
      renderTerms();
    };
    td.append(del);
    const alias = node("details");
    alias.append(node("summary", `Alias (${t.aliases?.length || 0})`));
    for (const [ai, a] of (t.aliases || []).entries()) {
      const pair = node("div");
      pair.className = "aliasPair";
      const original = node("input"),
        target = node("input");
      original.value = a.source;
      target.value = a.target;
      original.maxLength = target.maxLength = 100;
      original.setAttribute("aria-label", "Original del alias");
      target.setAttribute("aria-label", "Traducción del alias");
      original.onchange = () => {
        const old = a.source;
        a.source = original.value.trim();
        try {
          validateGlossary(draft);
          if (
            !a.source ||
            termKey(a.source) === termKey(t.source) ||
            (t.aliases || []).some(
              (other, j) => j !== ai && termKey(other.source) === termKey(a.source),
            )
          )
            throw Error("Alias duplicado o vacío.");
        } catch (e) {
          a.source = old;
          original.value = old;
          status(e.message);
          return;
        }
        updateDraft();
      };
      target.onchange = () => {
        if (!target.value.trim()) {
          target.value = a.target;
          return;
        }
        a.target = target.value.trim();
        t.translationManual = true;
        updateDraft();
      };
      const remove = node("button", "Quitar alias");
      remove.onclick = () => {
        t.aliases.splice(ai, 1);
        updateDraft();
        renderTerms();
      };
      pair.append(original, target, remove);
      alias.append(pair);
    }
    const add = node("button", "Añadir alias");
    add.onclick = () => {
      const source = prompt("Original del alias:")?.trim();
      if (!source) return;
      const target = prompt("Traducción del alias:", source)?.trim();
      if (!target) return;
      t.aliases ??= [];
      if (
        t.aliases.length >= 16 ||
        termKey(source) === termKey(t.source) ||
        t.aliases.some((a) => termKey(a.source) === termKey(source))
      ) {
        status("Alias duplicado o límite de 16 alcanzado.");
        return;
      }
      const owner = draft.find(
        (x) =>
          x !== t &&
          [x.source, ...(x.aliases || []).map((a) => a.source)].some(
            (v) => termKey(v) === termKey(source),
          ),
      );
      if (owner) {
        if (
          confirm(
            `«${source}» ya pertenece a «${owner.source}». ¿Son la misma identidad? Fusionar con «${t.source}» conservando las traducciones existentes. Debes guardar después.`,
          )
        ) {
          try {
            draft = mergeGlossary(draft, t.source, [owner.source]);
            selected.clear();
            updateDraft();
            renderFilters();
            renderTerms();
            status("Fusión preparada. Revisa los alias y guarda el glosario.");
          } catch (e) {
            status(e.message);
          }
        }
        return;
      }
      t.aliases.push({ source, target });
      try {
        validateGlossary(draft);
      } catch (e) {
        t.aliases.pop();
        status(e.message);
        return;
      }
      updateDraft();
      renderTerms();
    };
    alias.append(add);
    td.append(alias);
    row.append(td);
    rows.append(row);
  });
  $("termCount").textContent = `${visible} de ${draft.length} entradas`;
  $("selectionCount").textContent = `${selected.size} seleccionados`;
}
function showNovel() {
  const e = lib[$("novel").value];
  dirty = false;
  conflict = false;
  selected.clear();
  lastNovel = $("novel").value;
  $("librarySave").disabled = !e;
  $("novelPrompt").value = e?.prompt || "";
  draft = structuredClone(e?.terms || []);
  $("ignoredTerms").value = (e?.ignored || []).join("\n");
  $("terms").value = JSON.stringify(draft, null, 2);
  $("chapterList").value = JSON.stringify(e?.chapters || [], null, 2);
  $("libraryState").textContent =
    `${draft.length} términos · ${(e?.chapters || []).filter((c) => c.state === "done" && c.summary).length} resúmenes guardados`;
  renderFilters();
  renderTerms();
  const cards = $("chapterCards");
  cards.replaceChildren();
  for (const c of e?.chapters || []) {
    const card = node("article");
    card.className = "memoryCard";
    let title;
    try {
      const u = new URL(c.url);
      const slug = decodeURIComponent(u.pathname.split("/").filter(Boolean).at(-1) || "");
      const n = chapterNumber(c.url),
        m = slug.match(
          /^(?:chapter|capitulo|capítulo|chap|episode)[-_ ]*(\d+(?:\.\d+)?)(?:[-_ ]+|$)(.*)$/i,
        );
      let rest = m?.[2] || "";
      if (n !== null)
        rest = rest
          .replace(new RegExp("^" + String(n).replace(".", "\\.") + "(?:[-_ ]+|$)"), "")
          .replace(/[-_]+/g, " ");
      title =
        n === null
          ? slug + (u.search || "")
          : "Capítulo " + n + (rest ? " — " + rest[0].toUpperCase() + rest.slice(1) : "");
    } catch {
      title = c.url;
    }
    card.append(
      node("h3", title),
      node(
        "small",
        c.state === "done" && c.summary
          ? "Resumen guardado"
          : c.state === "pending"
            ? "Pendiente / intento interrumpido"
            : "Intento fallido · reintento manual",
      ),
    );
    if (c.summary) card.append(node("p", c.summary));
    if (c.review) card.append(node("p", "⚠ " + c.review));
    if (c.facts) card.append(node("p", "Continuidad: " + c.facts));
    if (c.error) card.append(node("p", c.error));
    cards.append(card);
  }
  if (!cards.children.length) cards.append(node("p", "Aún no hay resúmenes guardados."));
}
async function refreshLibrary(force = false) {
  if (dirty && !force) {
    conflict = true;
    $("librarySave").disabled = true;
    $("libraryState").textContent =
      "La biblioteca cambió mientras editabas. Copia tus cambios si los necesitas y pulsa Actualizar biblioteca antes de guardar.";
    return;
  }
  const old = $("novel").value;
  lib = (await send({ type: "library" })).library;
  $("novel").replaceChildren(
    ...Object.keys(lib)
      .sort()
      .map((k) => new Option(k, k)),
  );
  if (Object.hasOwn(lib, old)) $("novel").value = old;
  showNovel();
}
for (const [id, value] of [
  ["tabAll", "all"],
  ["tabCharacters", "characters"],
  ["tabTerms", "terms"],
])
  $(id).onclick = () => {
    tabMode = value;
    $("termCategory").value = "";
    selected.clear();
    renderTerms();
  };
$("termSelect").onchange = () => {
  selected.clear();
  renderTerms();
};
$("termSort").onchange = renderTerms;
$("termConflicts").onchange = renderTerms;
$("ignoredTerms").oninput = markDirty;
$("bulkCategory").replaceChildren(...CATEGORIES.map((c) => new Option(categoryLabels[c], c)));
$("selectVisible").onclick = () => {
  visibleIndices.forEach((i) => selected.add(i));
  renderTerms();
};
$("clearSelection").onclick = () => {
  selected.clear();
  renderTerms();
};
function chosen() {
  return [...selected].map((i) => draft[i]).filter(Boolean);
}
function bulk(fn) {
  if (!chosen().length) {
    status("Selecciona entradas primero.");
    return;
  }
  try {
    fn(chosen());
    updateDraft();
    renderFilters();
    renderTerms();
  } catch (e) {
    status(e.message);
  }
}
$("bulkLock").onclick = () => bulk((ts) => ts.forEach((t) => (t.translationManual = true)));
$("bulkUnlock").onclick = () => bulk((ts) => ts.forEach((t) => (t.translationManual = false)));
$("bulkCategorize").onclick = () =>
  bulk((ts) => {
    const v = $("bulkCategory").value;
    if (!confirm(`¿Cambiar ${ts.length} entradas a ${categoryLabels[v]}?`)) return;
    for (const t of ts) {
      t.category = v;
      if (v !== "character") {
        t.gender = "unknown";
        t.genderManual = false;
        t.genderConflict = false;
        t.genderEvidence = "";
        t.genderChapter = "";
      }
    }
  });
function deleteSelected(ignore) {
  bulk((ts) => {
    if (
      !confirm(
        `¿Eliminar ${ts.length} entradas${ignore ? " e impedir que vuelvan a añadirse" : ""}?`,
      )
    )
      return;
    if (ignore) {
      const all = [
        ...$("ignoredTerms").value.split(/\r?\n/),
        ...ts.flatMap((t) => [t.source, ...(t.aliases || []).map((a) => a.source)]),
      ]
        .map((t) => t.trim())
        .filter(Boolean);
      const unique = [...new Map(all.map((t) => [termKey(t), t])).values()];
      if (unique.length > 1000) throw Error("La lista de ignorados supera 1.000 originales.");
      $("ignoredTerms").value = unique.join("\n");
    }
    draft = draft.filter((_, i) => !selected.has(i));
    selected.clear();
  });
}
$("bulkDelete").onclick = () => deleteSelected(false);
$("bulkIgnore").onclick = () => deleteSelected(true);
$("bulkMerge").onclick = () =>
  bulk((ts) => {
    if (ts.length < 2) throw Error("Selecciona al menos dos entradas.");
    const main = prompt(
      "Escribe el original exacto de la identidad principal:\n" +
        ts.map((t) => t.source).join("\n"),
      ts[0].source,
    )?.trim();
    if (!main) return;
    if (!ts.some((t) => termKey(t.source) === termKey(main)))
      throw Error("Elige una identidad de la selección.");
    if (
      !confirm(
        "¿Fusionar las entradas seleccionadas como alias de " +
          main +
          "? Conserva la traducción de cada alias.",
      )
    )
      return;
    draft = mergeGlossary(
      draft,
      main,
      ts.map((t) => t.source),
    );
    selected.clear();
  });
// 0.4.25 (F16): la búsqueda espera 150 ms tras la última tecla antes de redibujar la tabla.
let searchTimer = null;
$("termSearch").oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderTerms, 150);
};
for (const id of ["termCategory", "termChapter", "termNew", "termGender"])
  $(id).onchange = renderTerms;
$("termAdd").onclick = () => {
  if (!$("novel").value) return;
  draft.push({
    source: "",
    target: "",
    note: "",
    category: tabMode === "characters" ? "character" : "unknown",
    gender: "unknown",
    origin: "manual",
    history: [],
  });
  $("terms").value = JSON.stringify(draft, null, 2);
  $("termSearch").value = "";
  $("termCategory").value = "";
  $("termChapter").value = "";
  $("termNew").checked = false;
  markDirty();
  renderTerms();
  $("termRows")
    .querySelector('tr[data-index="' + (draft.length - 1) + '"] input')
    ?.focus();
};
$("novelPrompt").oninput = markDirty;
$("terms").oninput = () => {
  markDirty();
  try {
    const t = JSON.parse($("terms").value);
    if (Array.isArray(t)) {
      selected.clear();
      draft = t;
      renderFilters();
      renderTerms();
    }
  } catch {}
};
$("novel").onchange = () => {
  if (dirty && !confirm("Descartar cambios sin guardar?")) {
    $("novel").value = lastNovel;
    return;
  }
  showNovel();
};
bind("libraryRefresh", async () => {
  if (!dirty || confirm("Descartar cambios sin guardar y actualizar?")) await refreshLibrary(true);
});
bind("librarySave", async () => {
  if (conflict) throw Error("Actualiza la biblioteca antes de guardar.");
  if (draftTimer) flushDraft();
  const terms = JSON.parse($("terms").value);
  if (!Array.isArray(terms)) throw Error("El glosario debe ser un array JSON.");
  const key = $("novel").value,
    original = lib[key],
    ignored = $("ignoredTerms")
      .value.split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean);
  if (ignored.length > 1000 || ignored.some((t) => t.length > 100))
    throw Error("Ignorados: máximo 1.000 líneas de hasta 100 caracteres.");
  validateGlossary(terms);
  await send({
    type: "librarySave",
    key,
    prompt: $("novelPrompt").value,
    terms,
    ignored,
    expectedIgnored: original?.ignored || [],
    expectedTerms: original?.terms || [],
    expectedPrompt: original?.prompt || "",
  });
  dirty = false;
  await refreshLibrary(true);
  status("Glosario y prompt guardados.");
});
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.novelLibrary)
    void refreshLibrary().catch((e) => status(e.message));
});
bind("libraryDelete", async () => {
  if (
    confirm(
      "Eliminar glosario, prompt y resúmenes de esta novela? La caché de traducciones no se borra.",
    )
  ) {
    await send({ type: "libraryDelete", key: $("novel").value });
    dirty = false;
    await refreshLibrary(true);
  }
});
bind("libraryExport", async () => {
  lib = (await send({ type: "library" })).library;
  const at = new Date().toISOString();
  download(
    {
      format: "folio-memoria",
      version: 3,
      app: chrome.runtime.getManifest?.().version ?? null,
      exportedAt: at,
      library: lib,
    },
    `folio-memoria-${at.slice(0, 10)}.json`,
  );
});
// Errores anotados desde el panel de lectura (0.4.20).
async function showReports() {
  const { reports } = await send({ type: "reportList" });
  const labels = {
      odd: "suenan raro",
      translation: "de traducción",
      format: "de formato",
      ai: "de la auditoría IA",
      bug: "fallos de la extensión",
    },
    kinds = {};
  for (const r of reports) kinds[r.kind] = (kinds[r.kind] || 0) + 1;
  const parts = Object.keys(labels)
    .filter((k) => kinds[k])
    .map((k) => `${kinds[k]} ${labels[k]}`);
  $("reportsInfo").textContent = reports.length
    ? `${reports.length} anotaciones: ${parts.length > 1 ? parts.slice(0, -1).join(", ") + " y " + parts.at(-1) : parts[0] || ""}.`
    : "Todavía no hay anotaciones.";
  return reports;
}
bind("reportsDownload", async () => {
  const reports = await showReports();
  if (!reports.length) return status("No hay anotaciones que descargar.");
  const data = {
    format: "folio-anotaciones",
    exportedAt: new Date().toISOString(),
    version: chrome.runtime.getManifest?.().version ?? null,
    reports,
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `folio-anotaciones-${data.exportedAt.slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status(`${reports.length} anotaciones descargadas.`);
});
// Diario de traducción (0.4.26).
async function showJournal() {
  const r = await send({ type: "journalInfo" });
  $("journalInfo").textContent = r.records
    ? `${r.records} ${r.records === 1 ? "tanda registrada" : "tandas registradas"} (${r.days.join(", ")}).`
    : "Todavía no hay tandas registradas.";
}
async function journalDownload(days) {
  const data = await send({ type: "journalExport", days });
  const name =
    days === 7
      ? `folio-diario-${data.periodo.desde}-a-${data.periodo.hasta}.json`
      : `folio-diario-${data.periodo.hasta}.json`;
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  status(
    `Diario descargado: ${data.resumen.tandas} tandas de ${data.resumen.capitulos} capítulos y ${data.resumen.anotaciones} anotaciones.`,
  );
}
bind("journalToday", () => journalDownload(1));
bind("journalWeek", () => journalDownload(7));
bind("journalClear", async () => {
  if (!confirm("¿Borrar todo el diario de traducción? Las anotaciones y la memoria no se tocan.")) return;
  await send({ type: "journalClear" });
  await showJournal();
  status("Diario borrado.");
});
showJournal().catch(() => {});
bind("reportsClear", async () => {
  const reports = await showReports();
  if (!reports.length) return status("No hay anotaciones que borrar.");
  if (
    !confirm(`¿Borrar las ${reports.length} anotaciones? Descárgalas antes si aún no lo hiciste.`)
  )
    return;
  const r = await send({ type: "reportClear" });
  await showReports();
  status(`${r.removed} anotaciones borradas.`);
});
void showReports().catch(() => {});
// Copia completa (0.4.24). La caché de traducciones vive en IndexedDB, que esta página comparte
// con el service worker (mismo origen de la extensión), así que se lee y se escribe aquí
// directamente sin pasar megas por mensajes.
function cacheDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("folio-cache", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("translations");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function readCache() {
  const db = await cacheDb();
  try {
    return await new Promise((resolve, reject) => {
      const out = [],
        t = db.transaction("translations", "readonly"),
        q = t.objectStore("translations").openCursor();
      q.onsuccess = () => {
        const c = q.result;
        if (!c) return;
        out.push([c.key, c.value]);
        c.continue();
      };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || Error("Lectura de caché interrumpida"));
    });
  } finally {
    db.close();
  }
}
const validCacheItem = (k, v) =>
  typeof k === "string" &&
  k.length <= 200 &&
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= 40 &&
  v.every((x) => x === null || (typeof x === "string" && x.length <= 30000)) &&
  v.some((x) => typeof x === "string" && x.trim());
async function writeCache(items) {
  const db = await cacheDb();
  let added = 0,
    skipped = 0;
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction("translations", "readwrite"),
        o = t.objectStore("translations");
      for (const [k, v] of items) {
        if (!validCacheItem(k, v)) {
          skipped++;
          continue;
        }
        const q = o.add(v, k); // add: nunca reemplaza una traducción que ya está aquí
        q.onsuccess = () => added++;
        q.onerror = (e) => {
          e.preventDefault();
          e.stopPropagation();
          skipped++;
        };
      }
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || Error("Escritura de caché interrumpida"));
    });
  } finally {
    db.close();
  }
  return { added, skipped };
}
function download(data, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
bind("backupExport", async () => {
  status("Preparando la copia completa…");
  const local = await chrome.storage.local.get(null);
  const edits = Object.fromEntries(Object.entries(local).filter(([k]) => k.startsWith("folioEdit:")));
  const data = {
    format: "folio-copia-completa",
    schema: 1,
    version: chrome.runtime.getManifest?.().version ?? null,
    exportedAt: new Date().toISOString(),
    library: (await send({ type: "library" })).library,
    edits,
    reports: local.folioReports || [],
    cache: await readCache(),
  };
  download(data, `folio-copia-completa-${data.exportedAt.slice(0, 10)}.json`);
  status(
    `Copia completa descargada: ${Object.keys(data.library).length} novelas, ${data.cache.length} lotes traducidos, ${Object.keys(edits).length} versiones de edición y ${data.reports.length} anotaciones. Guárdala fuera del navegador.`,
  );
});
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
$("libraryImport").onchange = async () => {
  try {
    const f = $("libraryImport").files[0];
    if (!f) return;
    if (f.size > 400000000) throw Error("Copia demasiado grande (más de 400 MB).");
    if (dirty) throw Error("Guarda los cambios del glosario antes de importar.");
    status("Importando…");
    const data = JSON.parse(await f.text());
    if (!data || typeof data !== "object" || !data.library)
      throw Error("El archivo no es una copia de Folio.");
    const full = data.format === "folio-copia-completa";
    const r = await send({ type: "libraryImport", library: data.library });
    const lines = [
      "Importación finalizada.",
      `Memoria: ${plural(r.added, "novela nueva", "novelas nuevas")}, ${plural(r.merged, "fusionada", "fusionadas")}, ${plural(r.unchanged, "sin cambios", "sin cambios")}. Se añadieron ${plural(r.summaries, "resumen", "resúmenes")} y ${plural(r.terms, "término", "términos")}.`,
    ];
    const dropped = [];
    if (r.invalidKeys) dropped.push(plural(r.invalidKeys, "novela con dirección inválida", "novelas con dirección inválida"));
    if (r.foreignItems) dropped.push(plural(r.foreignItems, "dato de otra novela", "datos de otra novela"));
    if (r.droppedTerms) dropped.push(plural(r.droppedTerms, "término repetido o fuera del límite de 400", "términos repetidos o fuera del límite de 400"));
    if (r.skippedNovels) dropped.push(plural(r.skippedNovels, "novela por superar 100", "novelas por superar 100"));
    if (dropped.length) lines.push("Descartado: " + dropped.join(", ") + ".");
    if (full) {
      const cache = await writeCache(Array.isArray(data.cache) ? data.cache : []);
      const edits = await send({ type: "editImport", edits: data.edits || {} });
      const reports = await send({ type: "reportImport", reports: data.reports || [] });
      lines.push(
        `Caché: ${plural(cache.added, "lote añadido", "lotes añadidos")} (${cache.skipped} ya estaban o no eran válidos). Ediciones: ${edits.added} añadidas, ${edits.skipped + edits.invalid} omitidas. Anotaciones: ${reports.added} añadidas, ${reports.skipped} omitidas.`,
      );
    }
    lines.push("No se sobrescribió nada de lo que ya tenías.");
    await refreshLibrary(true);
    await showReports().catch(() => {});
    status(lines.join(" "));
  } catch (e) {
    status(e.message);
  } finally {
    $("libraryImport").value = "";
  }
};
refreshLibrary().catch((e) => status(e.message));

// Pestañas de Configuración (0.4.19): Básico, Biblioteca y Avanzado. Solo cambian qué se ve; todos
// los campos siguen en la página y «Guardar configuración» guarda los de las tres.
{
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const show = (name, focus = false) => {
    const tab = tabs.find((t) => t.dataset.tab === name) ?? tabs[0];
    for (const t of tabs) {
      const active = t === tab;
      t.setAttribute("aria-selected", String(active));
      t.tabIndex = active ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !active;
    }
    if (focus) tab.focus();
    try {
      localStorage.setItem("folioOptionsTab", tab.dataset.tab);
    } catch {}
  };
  for (const t of tabs) {
    t.onclick = () => show(t.dataset.tab);
    t.onkeydown = (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      show(tabs[(tabs.indexOf(t) + step + tabs.length) % tabs.length].dataset.tab, true);
    };
  }
  let start = location.hash.slice(1);
  if (!tabs.some((t) => t.dataset.tab === start))
    try {
      start = localStorage.getItem("folioOptionsTab");
    } catch {}
  show(start);
  addEventListener("hashchange", () => show(location.hash.slice(1)));
}
