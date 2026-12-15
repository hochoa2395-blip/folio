// Motor de evaluación. No usa la red ni el almacenamiento directamente: recibe `request`
// para poder probarse con respuestas simuladas.
import { completionBody, messages, parseTranslation, usageTotals } from "../../engine/core.js";

// 0.4.25: hasta 10 repeticiones. Con 5, dos ejecuciones idénticas llegaron a diferir 8 puntos.
export const MAX_REPS = 10;
export const HISTORY_LIMIT = 10;

export function checkText(check, text) {
  const pattern = new RegExp(check.must ?? check.mustNot, "imu");
  const found = pattern.test(String(text || "").normalize("NFC"));
  return check.must != null ? found : !found;
}

// 0.4.25 (F19): una comprobación marcada `relevance: true` dice si la traducción trata el caso.
// Si falla, el caso puntúa 0: un texto ajeno ya no supera «no usa el calco». Los corpus
// anteriores no tienen esa marca, así que sus resultados históricos no cambian.
export function scoreTranslations(corpus, translations) {
  return corpus.map((c, i) => {
    const text = translations?.[i] ?? "";
    const raw = c.checks.map((k) => !!text && checkText(k, text));
    const relevant = c.checks.every((k, j) => k.relevance !== true || raw[j]);
    const checks = c.checks.map((k, j) => ({ label: k.label, ok: raw[j] && relevant }));
    return { id: c.id, text, passed: checks.filter((k) => k.ok).length, checks };
  });
}
// Intervalo de confianza de Wilson al 95 % para una proporción.
export function wilson(ok, total, z = 1.96) {
  if (!total) return [0, 0];
  const p = ok / total,
    d = 1 + (z * z) / total,
    c = (p + (z * z) / (2 * total)) / d,
    h = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
// Prueba exacta de Fisher (bilateral) para comparar dos ejecuciones: p < 0,05 indica que la
// diferencia probablemente no es ruido del modelo.
export function fisherExact(okA, totalA, okB, totalB) {
  const a = okA,
    b = totalA - okA,
    c = okB,
    d = totalB - okB,
    n = a + b + c + d,
    row = a + b,
    col = a + c;
  const lf = (k) => {
    let s = 0;
    for (let i = 2; i <= k; i++) s += Math.log(i);
    return s;
  };
  const logp = (x) =>
    lf(row) + lf(n - row) + lf(col) + lf(n - col) - lf(n) - lf(x) - lf(row - x) - lf(col - x) - lf(n - row - col + x);
  const observed = logp(a);
  let p = 0;
  for (let x = Math.max(0, col - (n - row)); x <= Math.min(row, col); x++) {
    const lp = logp(x);
    if (lp <= observed + 1e-9) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

// Coste máximo de una repetición: entrada estimada (3 caracteres por token, a la alta)
// más el límite de salida completo. Devuelve null si faltan tarifas.
export function maxCostPerRep(settings, body) {
  if (settings.inputRate == null || settings.outputRate == null) return null;
  const inputTokens = Math.ceil(JSON.stringify(body.messages).length / 3);
  return (inputTokens * settings.inputRate + body.max_tokens * settings.outputRate) / 1e6;
}

export async function promptFingerprint(body) {
  const data = new TextEncoder().encode(body.model + "\n" + body.messages[0].content);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash).slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
}

// `candidate` (opcional) sustituye las reglas fijas del prompt; sin él, el cuerpo es
// exactamente el que enviaría la extensión al traducir.
export function buildBody(settings, cap, corpus, candidate = null) {
  const s = { ...settings, stream: false };
  const texts = corpus.map((c) => c.source);
  const body = completionBody(s, texts, "", "", cap);
  if (candidate?.rules)
    body.messages = messages(s, texts, "", "", {
      rules: candidate.rules,
      phraseHints: candidate.phraseHints === true,
    });
  return body;
}

export async function runEval({
  settings,
  cap,
  corpus,
  corpusVersion,
  reps,
  request,
  onProgress,
  candidate = null,
}) {
  if (!Number.isInteger(reps) || reps < 1 || reps > MAX_REPS)
    throw Error(`Repeticiones entre 1 y ${MAX_REPS}.`);
  const body = buildBody(settings, cap, corpus, candidate);
  const totalChecks = corpus.reduce((n, c) => n + c.checks.length, 0) * reps;
  const run = {
    at: Date.now(),
    corpusVersion,
    model: settings.model,
    thinking: settings.thinking,
    candidate: candidate?.id ?? "actual",
    prompt: await promptFingerprint(body),
    reps: [],
    usage: { input: 0, output: 0, total: 0 },
    passed: 0,
    totalChecks,
  };
  for (let r = 0; r < reps; r++) {
    onProgress?.(r, reps);
    const rep = { finish: null, error: null, cases: null };
    try {
      const result = await request(body);
      const u = usageTotals(result.usage);
      for (const k of ["input", "output", "total"]) run.usage[k] += u[k] ?? 0;
      const choice = result.choices?.[0];
      rep.finish = choice?.finish_reason ?? "ausente";
      if (rep.finish !== "stop") throw Error("Respuesta incompleta: " + rep.finish);
      rep.cases = scoreTranslations(
        corpus,
        parseTranslation(
          choice.message?.content,
          corpus.length,
          corpus.map((c) => c.source),
        ),
      );
    } catch (e) {
      rep.error = String(e.message || e);
      rep.cases = scoreTranslations(corpus, []);
      // Un error de transporte o de saldo detiene la evaluación: no se siguen enviando peticiones.
      if (!rep.finish) {
        run.reps.push(rep);
        run.stopped = rep.error;
        break;
      }
    }
    run.reps.push(rep);
  }
  run.passed = run.reps.reduce((n, rep) => n + rep.cases.reduce((m, c) => m + c.passed, 0), 0);
  onProgress?.(run.reps.length, reps);
  return run;
}

// Porcentaje de comprobaciones superadas por caso, comparable entre ejecuciones.
export function caseRates(run, corpus) {
  return corpus.map((c, i) => {
    const total = c.checks.length * run.reps.length;
    const ok = run.reps.reduce((n, rep) => n + (rep.cases[i]?.passed ?? 0), 0);
    return { id: c.id, rate: total ? ok / total : 0 };
  });
}

export function overallRate(run) {
  const total = run.reps.reduce(
    (n, rep) => n + rep.cases.reduce((m, c) => m + c.checks.length, 0),
    0,
  );
  return total ? run.passed / total : 0;
}

export function addToHistory(history, run) {
  const runs = [run, ...(history?.runs || [])].slice(0, HISTORY_LIMIT);
  return { baseline: history?.baseline ?? null, runs };
}

// Porcentaje por grupo: casos conocidos (pueden tener reglas en el prompt) y no vistos.
export function groupRates(run, corpus) {
  const acc = { known: [0, 0], heldOut: [0, 0] };
  corpus.forEach((c, i) => {
    const g = c.heldOut ? acc.heldOut : acc.known;
    for (const rep of run.reps) {
      g[0] += rep.cases[i]?.passed ?? 0;
      g[1] += c.checks.length;
    }
  });
  const rate = ([ok, total]) => (total ? ok / total : null);
  return { known: rate(acc.known), heldOut: rate(acc.heldOut) };
}
