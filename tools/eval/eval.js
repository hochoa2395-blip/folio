import { DEFAULTS, normalizeSettings } from "../../engine/core.js";
import { networkRequest } from "../../engine/network.js";
import { CORPUS_VERSION, corpus } from "./corpus.js";
import { candidates } from "./candidates.js";
import {
  addToHistory,
  buildBody,
  caseRates,
  groupRates,
  maxCostPerRep,
  overallRate,
  runEval,
  wilson,
  fisherExact,
} from "./eval-core.js";

const KEY = "folioEval";
const $ = (id) => document.getElementById(id);
const pct = (x) => Math.round(x * 100) + " %";
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};

let shown = null;

const selected = () => candidates.find((c) => c.id === $("candidate").value) ?? candidates[0];
const candidateLabel = (id) => (id && id !== "actual" ? id : "prompt actual");
$("candidate").replaceChildren(...candidates.map((c) => new Option(c.label, c.id)));

async function config() {
  const { settings, modelCatalog } = await chrome.storage.local.get(["settings", "modelCatalog"]);
  const s = normalizeSettings(settings || DEFAULTS);
  const cap = (modelCatalog || []).find((x) => x.id === s.model) || null;
  return { s, cap };
}

async function history() {
  return (await chrome.storage.local.get(KEY))[KEY] || { baseline: null, runs: [] };
}

async function saveHistory(h) {
  await chrome.storage.local.set({ [KEY]: h });
}

function describeConfig({ s, cap }) {
  const reps = Number($("reps").value);
  $("config").textContent = s.apiKey
    ? `Modelo: ${s.model || "(sin modelo)"} · razonamiento: ${s.thinking} · prompt: ${s.prompt.length} caracteres editables · ${corpus.length} fragmentos (corpus v${CORPUS_VERSION})`
    : "Falta la clave API. Guárdala en Configuración antes de evaluar.";
  $("run").disabled = !s.apiKey || !s.model;
  $("run").textContent =
    `Ejecutar evaluación (${reps} ${reps === 1 ? "solicitud" : "solicitudes"})`;
  let per = null;
  try {
    per = s.model ? maxCostPerRep(s, buildBody(s, cap, corpus, selected())) : null;
  } catch (e) {
    // La misma validación que aplica la extensión al traducir (por ejemplo, un nivel de
    // razonamiento no confirmado para el modelo). Se muestra y se bloquea la ejecución.
    $("run").disabled = true;
    $("cost").textContent = "No se puede evaluar con esta configuración: " + (e.message || e);
    return;
  }
  $("cost").textContent =
    per == null
      ? "Sin tarifas en Configuración no se puede estimar el coste. Cada repetición es una sola solicitud corta."
      : `Coste máximo estimado: ${(per * reps).toFixed(4)} USD (el real suele ser bastante menor).`;
}

// Total de comprobaciones de una ejecución (sirve para cualquier versión del corpus).
const checksOf = (run) =>
  run.reps.reduce((n, rep) => n + (rep.cases || []).reduce((m, c) => m + (c.checks?.length || 0), 0), 0);
function renderRun(run, baseline) {
  shown = run;
  $("resultBox").hidden = false;
  const rate = overallRate(run);
  const [low, high] = wilson(run.passed, checksOf(run));
  $("score").textContent = pct(rate);
  // 0.4.25 (F10): una ejecución de otra versión del corpus se muestra con sus propios casos.
  const current = run.corpusVersion === CORPUS_VERSION;
  const rows = current
    ? corpus
    : (run.reps.find((r) => r.cases?.length)?.cases || []).map((c) => ({
        id: c.id,
        title: c.id + " (corpus v" + run.corpusVersion + ")",
        source: "(original no disponible en esta versión del corpus)",
        checks: c.checks,
      }));
  const groups = current ? groupRates(run, corpus) : null;
  $("scoreDetail").textContent =
    (groups?.heldOut != null
      ? `conocidos ${pct(groups.known)} · no vistos ${pct(groups.heldOut)} · `
      : "") +
    `intervalo 95 %: ${pct(low)}–${pct(high)} · ${run.passed} comprobaciones superadas · ${run.reps.length} repeticiones · tokens: ${run.usage.total}` +
    (run.stopped ? ` · detenida: ${run.stopped}` : "");
  const comparable = baseline && baseline !== run && baseline.corpusVersion === run.corpusVersion;
  let verdict = "";
  if (comparable) {
    const p = fisherExact(run.passed, checksOf(run), baseline.passed, checksOf(baseline));
    verdict =
      p < 0.05
        ? ` La diferencia es estadísticamente significativa (p = ${p.toFixed(3).replace(".", ",")}).`
        : ` La diferencia no es significativa (p = ${p.toFixed(2).replace(".", ",")}): puede ser ruido del modelo. Usa más repeticiones antes de decidir.`;
  }
  $("compare").textContent = !baseline
    ? "Aún no hay línea base. Si esta ejecución refleja la versión actual, márcala como línea base."
    : baseline === run || baseline.at === run.at
      ? "Esta ejecución es la línea base."
      : comparable
        ? `Línea base: ${pct(overallRate(baseline))} (${new Date(baseline.at).toLocaleString()}). Diferencia: ${Math.round((rate - overallRate(baseline)) * 100)} puntos.${verdict}`
        : "La línea base usa otra versión del corpus; no son comparables.";
  const rates = caseRates(run, rows);
  const baseRates = comparable ? caseRates(baseline, rows) : null;
  const body = $("cases");
  body.replaceChildren();
  rows.forEach((c, i) => {
    const tr = el("tr");
    tr.append(el("td", c.title));
    tr.append(el("td", pct(rates[i].rate), rates[i].rate === 1 ? "num ok" : "num bad"));
    tr.append(el("td", baseRates ? pct(baseRates[i].rate) : "—", "num"));
    const td = el("td");
    const det = el("details");
    det.append(el("summary", "Ver traducción y comprobaciones"));
    det.append(el("p", "Original: " + c.source));
    run.reps.forEach((rep, r) => {
      const cr = rep.cases?.[i];
      det.append(el("strong", `Repetición ${r + 1}${rep.error ? " · error: " + rep.error : ""}`));
      det.append(el("pre", cr?.text || "(sin texto)"));
      for (const k of cr?.checks || [])
        det.append(el("div", (k.ok ? "✓ " : "✗ ") + k.label, k.ok ? "ok" : "bad"));
    });
    td.append(det);
    tr.append(td);
    body.append(tr);
  });
}

function renderHistory(h) {
  const body = $("history");
  body.replaceChildren();
  for (const run of h.runs) {
    const tr = el("tr");
    const isBase = h.baseline?.at === run.at;
    tr.append(el("td", new Date(run.at).toLocaleString() + (isBase ? " · línea base" : "")));
    tr.append(el("td", `${run.model} · ${run.thinking} · ${candidateLabel(run.candidate)}`));
    tr.append(el("td", run.prompt));
    tr.append(el("td", `${pct(overallRate(run))} (v${run.corpusVersion})`, "num"));
    const td = el("td");
    const b = el("button", "Ver");
    b.onclick = () => renderRun(run, h.baseline);
    td.append(b);
    tr.append(td);
    body.append(tr);
  }
  if (!h.runs.length) {
    const tr = el("tr");
    const td = el("td", "Todavía no hay ejecuciones.");
    td.colSpan = 5;
    tr.append(td);
    body.append(tr);
  }
}

async function run() {
  const cfg = await config();
  const reps = Number($("reps").value);
  let per;
  try {
    per = maxCostPerRep(cfg.s, buildBody(cfg.s, cfg.cap, corpus, selected()));
  } catch (e) {
    $("status").textContent = "No se puede evaluar con esta configuración: " + (e.message || e);
    describeConfig(cfg);
    return;
  }
  const costLine = per == null ? "" : ` Coste máximo estimado: ${(per * reps).toFixed(4)} USD.`;
  if (
    !confirm(
      `Se enviarán ${reps} solicitudes a Venice con ${corpus.length} fragmentos cada una.${costLine} ¿Continuar?`,
    )
  )
    return;
  $("run").disabled = true;
  try {
    const result = await runEval({
      settings: cfg.s,
      cap: cfg.cap,
      corpus,
      corpusVersion: CORPUS_VERSION,
      candidate: selected(),
      reps,
      request: (body) =>
        networkRequest("/chat/completions", cfg.s.apiKey, body, cfg.s.translationTimeout * 1000),
      onProgress: (done, total) => {
        $("status").textContent = `Solicitud ${Math.min(done + 1, total)} de ${total}…`;
      },
    });
    const h = addToHistory(await history(), result);
    await saveHistory(h);
    $("status").textContent = result.stopped
      ? "Evaluación detenida por un error. Puede haber consumo; revisa el detalle."
      : "Evaluación terminada.";
    renderRun(result, h.baseline);
    renderHistory(h);
  } catch (e) {
    $("status").textContent = "Error: " + (e.message || e);
  } finally {
    $("run").disabled = false;
  }
}

$("run").onclick = () => void run();
$("reps").onchange = async () => describeConfig(await config());
$("candidate").onchange = async () => describeConfig(await config());
$("setBaseline").onclick = async () => {
  if (!shown) return;
  const h = await history();
  h.baseline = shown;
  await saveHistory(h);
  renderRun(shown, h.baseline);
  renderHistory(h);
  $("status").textContent = "Línea base guardada.";
};
$("download").onclick = () => {
  if (!shown) return;
  const data = { corpusVersion: CORPUS_VERSION, corpus, run: shown };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = `folio-evaluacion-${new Date(shown.at).toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

const cfg = await config();
describeConfig(cfg);
const h = await history();
renderHistory(h);
if (h.runs[0]) renderRun(h.runs[0], h.baseline);
