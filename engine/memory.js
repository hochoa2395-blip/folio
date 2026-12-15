// Local, bounded novel memory. Imported and AI-produced data are untrusted text.
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export function modelCatalog(data) {
  return (Array.isArray(data) ? data : [])
    .filter((x) => typeof x?.id === "string" && (!x.type || x.type === "text"))
    .map((x) => {
      const c = x.model_spec?.capabilities || {};
      return {
        id: x.id,
        options:
          c.supportsReasoningEffort === true && Array.isArray(c.reasoningEffortOptions)
            ? EFFORTS.filter((e) => c.reasoningEffortOptions.includes(e))
            : [],
        default: EFFORTS.includes(c.defaultReasoningEffort) ? c.defaultReasoningEffort : null,
        reasoning: c.supportsReasoning === true || c.supportsReasoningEffort === true,
        contextLimit: Number.isFinite(x.model_spec?.availableContextTokens)
          ? x.model_spec.availableContextTokens
          : null,
        outputLimit: Number.isFinite(x.model_spec?.constraints?.max_tokens?.max)
          ? x.model_spec.constraints.max_tokens.max
          : null,
        known: true,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}
// Reglas de direcciones: urls.js (0.4.25), compartido con el lector.
import "./urls.js";
const U = globalThis.FolioUrls;
export const {
  novelKey,
  chapterKey,
  legacyChapterKey,
  chapterNumber,
  chapterOrder,
  compareChapters,
  chapterLabel,
} = U;
const str = (x, n) => (typeof x === "string" ? x.trim().slice(0, n) : "");
export const CATEGORIES = [
  "character",
  "place",
  "group",
  "object",
  "ability",
  "title",
  "organization",
  "species",
  "technology",
  "treatment",
  "cultivation",
  "other",
  "unknown",
];
export const GENDERS = ["unknown", "male", "female", "nonbinary", "variable", "other"];
const enumValue = (v, values) => (values.includes(v) ? v : "unknown");
export const termKey = (s) => s.normalize("NFC").toLowerCase();
function safeChapter(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && url.length <= 2000 ? chapterKey(url) : "";
  } catch {
    return "";
  }
}
function cleanAliases(list, source) {
  const seen = new Set([termKey(source)]),
    out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const source = str(a?.source, 100),
      target = str(a?.target, 100);
    if (!source || !target || seen.has(termKey(source))) continue;
    seen.add(termKey(source));
    out.push({ source, target });
    if (out.length >= 16) break;
  }
  return out;
}
function cleanIgnored(list) {
  const seen = new Set(),
    out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const v = str(raw, 100);
    if (!v || seen.has(termKey(v))) continue;
    seen.add(termKey(v));
    out.push(v);
    if (out.length >= 1000) break;
  }
  return out;
}
function cleanConflicts(list) {
  const out = [],
    seen = new Set();
  for (const c of Array.isArray(list) ? list : []) {
    const target = str(c?.target, 100),
      url = safeChapter(c?.url),
      source = str(c?.source, 100),
      key = source + "\n" + target + "\n" + url;
    if (!target || seen.has(key)) continue;
    seen.add(key);
    out.push({ source, target, url });
    if (out.length >= 8) break;
  }
  return out;
}
function cleanTerm(t) {
  const history = [],
    seen = new Set();
  for (const h of Array.isArray(t?.history) ? t.history : []) {
    const url = safeChapter(h?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    history.push({
      url,
      count: Number.isSafeInteger(h.count) && h.count > 0 ? Math.min(h.count, 26000) : 0,
      at: Number.isFinite(h.at) ? h.at : 0,
    });
    if (history.length >= 1000) break;
  }
  const category = enumValue(t?.category, CATEGORIES),
    gender = category === "character" ? enumValue(t?.gender, GENDERS) : "unknown";
  return {
    aliases: cleanAliases(t?.aliases, str(t?.source, 100)),
    translationManual: t?.translationManual === true,
    translationConflicts: cleanConflicts(t?.translationConflicts),
    historyMerged: t?.historyMerged === true,
    source: str(t?.source, 100),
    target: str(t?.target, 100),
    note: str(t?.note, 160),
    category,
    gender,
    genderManual: category === "character" && t?.genderManual === true,
    genderConflict:
      category === "character" && t?.genderManual !== true && t?.genderConflict === true,
    genderEvidence: category === "character" ? str(t?.genderEvidence, 240) : "",
    genderChapter: category === "character" ? safeChapter(t?.genderChapter) : "",
    origin: ["ai", "manual"].includes(t?.origin) ? t.origin : "legacy",
    firstDetected: safeChapter(t?.firstDetected),
    history,
    historyTruncated:
      t?.historyTruncated === true || (Array.isArray(t?.history) && t.history.length > 1000),
  };
}
// Límites de la biblioteca (0.4.24). Antes: 80 resúmenes y 2.000 intentos por novela; al
// superarlos se perdían los más antiguos sin aviso. Con unlimitedStorage caben sagas largas.
export const MAX_CHAPTERS = 5000;
export const MAX_ATTEMPTS = 10000;
export function cleanEntry(x = {}) {
  const terms = [],
    seen = new Set();
  for (const raw of (Array.isArray(x?.terms) ? x.terms : []).slice(0, 400)) {
    const t = cleanTerm(raw);
    if (!t.source || !t.target || seen.has(termKey(t.source))) continue;
    seen.add(termKey(t.source));
    terms.push(t);
  }
  return {
    ignored: cleanIgnored(x?.ignored),
    attempts: [
      ...new Set(
        [
          ...(Array.isArray(x?.attempts) ? x.attempts : []),
          ...(Array.isArray(x?.chapters) ? x.chapters.map((c) => c?.url) : []),
        ].filter((u) => typeof u === "string" && u.length <= 2000),
      ),
    ].slice(-MAX_ATTEMPTS),
    prompt: str(x?.prompt, 3000),
    terms,
    chapters: (Array.isArray(x?.chapters) ? x.chapters : [])
      .slice(-MAX_CHAPTERS)
      .map((c) => ({
        url: str(c?.url, 2000),
        review: str(c?.review, 500),
        summary: str(c?.summary, 1000),
        facts: str(c?.facts, 700),
        state:
          c?.state === "done" && str(c?.summary, 1000)
            ? "done"
            : c?.state === "pending"
              ? "pending"
              : "failed",
        error: str(c?.error, 300),
        at: Number.isFinite(c?.at) ? c.at : 0,
      }))
      .filter((c) => c.url),
  };
}
// Exact literal matches, case insensitive, with Unicode word boundaries. Not semantic mentions or aliases.
function literalMatches(text, term) {
  if (!term) return [];
  const escaped = term.normalize("NFC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const boundary = "[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{N}_]",
    left = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]/u.test(term)
      ? "(?<!" + boundary + ")"
      : "",
    right = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]$/u.test(term)
      ? "(?!" + boundary + ")"
      : "";
  // 0.4.25 (N5): un nombre de una sola palabra con mayúscula inicial (Will, Hope, Rosa, Luz)
  // solo cuenta si la aparición también empieza en mayúscula; si no, «will» o «rosa» contaban
  // como apariciones del personaje. «ANN» sigue contando como «Ann».
  const proper = /^\p{Lu}[\p{L}\p{M}'’-]*$/u.test(term.normalize("NFC"));
  const all = [
    ...String(text)
      .normalize("NFC")
      .matchAll(new RegExp(left + escaped + right, "giu")),
  ];
  return proper ? all.filter((m) => /^\p{Lu}/u.test(m[0])) : all;
}
export function countLiteral(text, term) {
  return literalMatches(text, term).length;
}
export function countLiteralForms(text, forms) {
  const spans = forms
    .flatMap((f) => literalMatches(text, f).map((m) => [m.index, m.index + m[0].length]))
    .sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let end = -1,
    n = 0;
  for (const [a, b] of spans)
    if (a >= end) {
      end = b;
      n++;
    }
  return n;
}
// Ambiguous aliases are excluded from context; the editor rejects new collisions.
export function aliasOwners(terms) {
  const owners = new Map();
  for (const t of terms) {
    for (const a of [t, ...(t.aliases || [])]) {
      const k = termKey(a.source);
      if (!owners.has(k)) owners.set(k, new Set());
      owners.get(k).add(t);
    }
  }
  return owners;
}
export function validateGlossary(terms) {
  const e = cleanEntry({ terms });
  if (!Array.isArray(terms) || terms.length !== e.terms.length)
    throw Error("Hay originales duplicados, vacíos o más de 400 entradas.");
  for (const raw of terms) {
    if (
      typeof raw.source !== "string" ||
      typeof raw.target !== "string" ||
      raw.source.trim().length > 100 ||
      raw.target.trim().length > 100
    )
      throw Error("Original y traducción: máximo 100 caracteres.");
    const list = raw.aliases ?? [];
    if (
      !Array.isArray(list) ||
      list.length !== cleanAliases(list, raw.source.trim()).length ||
      list.some((a) => a.source.trim().length > 100 || a.target.trim().length > 100)
    )
      throw Error("Alias inválidos, duplicados o más de 16 por entidad.");
  }
  for (const [k, v] of aliasOwners(e.terms))
    if (v.size > 1) throw Error("Original o alias compartido por varias entradas: " + k);
  return e.terms;
}
export function mergeGlossary(terms, primarySource, otherSources) {
  const e = cleanEntry({ terms: validateGlossary(terms) }),
    primary = e.terms.find((t) => termKey(t.source) === termKey(primarySource)),
    keys = new Set(otherSources.map(termKey));
  keys.delete(termKey(primarySource));
  if (!primary || !keys.size) throw Error("Selecciona una entrada principal y al menos otra.");
  const others = e.terms.filter((t) => keys.has(termKey(t.source)));
  if (others.length !== keys.size) throw Error("Entrada inexistente.");
  for (const t of others) {
    if (
      t.category !== primary.category &&
      t.category !== "unknown" &&
      primary.category !== "unknown"
    )
      throw Error("Solo fusiona entradas de categorías compatibles.");
    if (t.genderManual && primary.genderManual && t.gender !== primary.gender)
      throw Error("Géneros manuales incompatibles; corrígelos antes de fusionar.");
    const aliases = [...primary.aliases, { source: t.source, target: t.target }, ...t.aliases];
    if (new Set(aliases.map((a) => termKey(a.source))).size > 16)
      throw Error("La fusión supera 16 alias.");
    primary.aliases = cleanAliases(aliases, primary.source);
    if (primary.category === "unknown") primary.category = t.category;
    if (t.genderManual && !primary.genderManual) {
      primary.gender = t.gender;
      primary.genderManual = true;
      primary.genderConflict = false;
      primary.genderEvidence = t.genderEvidence;
      primary.genderChapter = t.genderChapter;
    } else if (!primary.genderManual && t.gender !== "unknown") {
      if (primary.gender === "unknown" && !primary.genderConflict) {
        primary.gender = t.gender;
        primary.genderEvidence = t.genderEvidence;
        primary.genderChapter = t.genderChapter;
      } else if (primary.gender !== t.gender) {
        primary.gender = "unknown";
        primary.genderConflict = true;
      }
    }
    if (t.note && !primary.note.includes(t.note)) {
      const note = [primary.note, t.note].filter(Boolean).join(" · ");
      if (note.length > 160)
        throw Error("Las notas combinadas superan 160 caracteres; edítalas antes de fusionar.");
      primary.note = note;
    }
    if (t.genderConflict && !primary.genderManual) {
      primary.gender = "unknown";
      primary.genderConflict = true;
    }
    primary.translationConflicts = cleanConflicts([
      ...primary.translationConflicts,
      ...t.translationConflicts,
    ]);
    const history = new Map(primary.history.map((h) => [h.url, h]));
    for (const h of t.history) {
      const old = history.get(h.url);
      if (old) {
        old.count = Math.max(old.count, h.count);
        old.at = Math.min(old.at, h.at);
      } else history.set(h.url, { ...h });
    }
    if (history.size > 1000) throw Error("La fusión supera 1.000 capítulos de historial.");
    primary.history = [...history.values()].sort((a, b) => a.at - b.at);
    primary.historyMerged = true;
    primary.historyTruncated ||= t.historyTruncated;
    // 0.4.25: compara volumen, capítulo y parte; antes «vol. 2 cap. 1» ganaba a «vol. 1 cap. 85».
    if (
      t.firstDetected &&
      (!primary.firstDetected || compareChapters(t.firstDetected, primary.firstDetected) < 0)
    )
      primary.firstDetected = t.firstDetected;
  }
  return validateGlossary(e.terms.filter((t) => !keys.has(termKey(t.source))));
}
function priority(t) {
  if (t.translationManual) return 5;
  if (t.category === "character") return 4;
  if (
    ["place", "organization", "ability", "cultivation", "species", "technology"].includes(
      t.category,
    )
  )
    return 3;
  if ((t.recurrence ?? t.history?.length ?? 0) > 1) return 2;
  return t.category === "object" || t.category === "title" ? 0 : 1;
}
// Los dos resúmenes completados inmediatamente anteriores al capítulo actual. Es todo lo que
// la traducción usa como contexto; la sesión guarda solo estos (0.4.24).
export function priorSummaries(chapters, current, n = 2) {
  if (chapterOrder(current) === null) return [];
  return (Array.isArray(chapters) ? chapters : [])
    .filter((c) => c.state === "done" && c.url !== current && compareChapters(c.url, current) < 0)
    .sort((a, b) => compareChapters(b.url, a.url))
    .slice(0, n);
}
export function contextualMemory(entry, texts, context, current) {
  if (!entry) return "";
  const hay = texts.join("\n") + "\n" + context,
    owners = aliasOwners(entry.terms);
  const matches = entry.terms
    .flatMap((t) =>
      [t, ...(t.aliases || [])]
        .filter((a) => owners.get(termKey(a.source))?.size === 1 && countLiteral(hay, a.source) > 0)
        .map((a) => ({ t, a })),
    )
    .sort((a, b) => priority(b.t) - priority(a.t) || b.a.source.length - a.a.source.length)
    .slice(0, 16);
  const summaries = priorSummaries(entry.chapters, current).map((c) => ({
    resumen: c.summary.slice(0, 350),
    hechos: c.facts.slice(0, 200),
  }));
  const selected = matches.map(({ t, a }) => ({
    original: a.source,
    traduccion: a.target,
    nota: t.note,
    ...(a !== t ? { identidad: t.source } : {}),
    ...(t.category === "character" && t.gender !== "unknown" && !t.genderConflict
      ? {
          genero: {
            male: "masculino",
            female: "femenino",
            nonbinary: "no binario",
            variable: "variable",
            other: "otro",
          }[t.gender],
        }
      : {}),
  }));
  let data = JSON.stringify({ terminos: selected, anteriores: summaries });
  while (data.length > 3500 && selected.length) {
    selected.pop();
    data = JSON.stringify({ terminos: selected, anteriores: summaries });
  }
  return selected.length || summaries.length ? data : "";
}
export function relevance(t) {
  if (
    t.translationManual ||
    t.genderManual ||
    t.origin === "manual" ||
    (t.recurrence ?? t.history?.length ?? 0) > 1
  )
    return "Consolidado";
  if (
    ["character", "organization", "ability", "species", "cultivation", "technology"].includes(
      t.category,
    )
  )
    return "Principal";
  return "Provisional";
}
function supportsGender(t, source) {
  const evidence = t.genderEvidence.normalize("NFC");
  if (!evidence || !source.normalize("NFC").includes(evidence) || !countLiteral(evidence, t.source))
    return false;
  // An addressee in dialogue is not the actor in the attribution.
  const outside = evidence.replace(/[“「『«"][^”」』»"\n]*[”」』»"]/gu, " ");
  if (!countLiteral(outside, t.source)) return false;
  if (
    /^[“"「『«][^”"」』»\n]{1,70}[?!？！][”"」』»]/u.test(evidence) &&
    !/(?:\b(?:she|he|herself|himself)\b|她|他)/iu.test(outside)
  )
    return false;
  if (!["female", "male"].includes(t.gender)) return true;
  // Keep the speaker separate from a vocative even when the model clipped the opening quote.
  const after = outside.slice(
    outside.toLowerCase().indexOf(t.source.toLowerCase()) + t.source.length,
  );
  if (/^\s*[?!？！][”’"»」』]?\s*\p{Lu}/u.test(after)) return false;
  const female =
    /\b(she|her|herself|woman|girl|sister|wife|daughter|mother|mrs|ms|lady)\b|她|女|师姐|師姐|妹妹|姐姐/iu;
  const male =
    /\b(he|him|his|himself|man|boy|brother|husband|son|father|mr)\b|他|男|师兄|師兄|弟弟|哥哥/iu;
  const own = t.gender === "male" ? male : female,
    other = t.gender === "male" ? female : male;
  // 0.4.25 (F07): «her» o «him» como complemento («Alex saw her», «gave him the key») hablan de
  // otra persona, no de quien realiza la acción. El posesivo («her name») sí cuenta.
  const subject = outside
    .replace(/\bhim\b/giu, " ")
    .replace(
      /\bher\b(?=\s*(?:[.,!?;:…—)"”»]|$)|\s+(?:the|a|an|to|and|or|but|from|with|at|in|on|as|by|for|into|that|this|again|back|up|down|away|out|off|go|be)\b)/giu,
      " ",
    );
  if (own.test(subject)) return !other.test(subject);
  // Other source languages use the literal evidence check, without an English vocabulary requirement.
  return !other.test(subject) && !/[A-Za-z\u3400-\u9fff]/u.test(outside);
}
export function parseMemory(raw, source, translation) {
  const x = JSON.parse(
    String(raw || "")
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, ""),
  );
  if (
    !x ||
    typeof x.summary !== "string" ||
    !x.summary.trim() ||
    typeof x.facts !== "string" ||
    !Array.isArray(x.terms)
  )
    throw Error("Memoria inválida. No se guardó el resultado.");
  const candidates = x.terms.slice(0, 30);
  const warnings = [];
  const terms = cleanEntry({
    terms: candidates.map((t) => ({
      source: t?.source,
      target: t?.target,
      note: t?.note,
      category: t?.category,
      gender: t?.gender,
      genderEvidence: t?.genderEvidence,
      origin: "ai",
    })),
  })
    .terms.filter(
      (t) => countLiteral(source, t.source) > 0 && countLiteral(translation, t.target) > 0,
    )
    .filter(
      (t) =>
        !(
          ["other", "object", "unknown"].includes(t.category) &&
          countLiteral(source, t.source) === 1 &&
          /^(?:chapter\s+\d+.*|第[零一二三四五六七八九十百千0-9]+章.*|door|window|floor|table|门|窗|地板|桌子)$/iu.test(
            t.source,
          )
        ),
    );
  for (const t of terms) {
    const i = source.indexOf(t.source);
    if (
      t.category === "species" &&
      i >= 0 &&
      /(?:名叫|名为|名為|取名|named |called )$/iu.test(source.slice(Math.max(0, i - 16), i)) &&
      /(?:灵狐|靈狐|白狐|动物|動物|兽|獸|fox|wolf|dog|cat|dragon)/iu.test(
        source.slice(Math.max(0, i - 65), i),
      )
    ) {
      t.category = "character";
      warnings.push(t.target + " se registró como personaje por su nombre explícito.");
    }
  }
  for (const t of terms) t.proposedParent = candidates.find((a) => a?.source === t.source)?.aliasOf;
  const blocked = vocatives(source, terms, warnings);
  for (const t of terms) {
    delete t.proposedParent;
    const rawTerm = candidates.find((a) => a?.source === t.source);
    const parent = terms.find(
      (a) => a !== t && a.source === rawTerm?.aliasOf && a.category === "character",
    );
    const quote = str(rawTerm?.aliasEvidence, 450);
    if (
      !blocked.has(t) &&
      parent &&
      quote &&
      /(?:\b(?:called|calls|known as|went by|goes by|nickname|alias|aka|named|call me)\b|叫|称|稱|化名|外号|外號|别名|別名)/iu.test(
        quote,
      ) &&
      source.includes(quote) &&
      countLiteral(quote, parent.source) &&
      countLiteral(quote, t.source)
    ) {
      const treatment =
        ["title", "treatment"].includes(t.category) ||
        /(?:掌柜|掌櫃|先生|小姐|师姐|師姐)$/u.test(t.source);
      t.category = treatment ? "treatment" : "character";
      t.note = str(
        (treatment ? "Tratamiento de " : "Posible alias de ") + parent.source + ". " + t.note,
        160,
      );
      t.gender = "unknown";
      t.genderEvidence = "";
    }
    if (t.gender !== "unknown" && !supportsGender(t, source)) {
      t.gender = "unknown";
      t.genderEvidence = "";
    }
  }
  for (const t of terms) {
    if (t.category !== "character" || t.note.startsWith("Posible alias de ")) continue;
    const role = explicitRole(t, source);
    if (role?.conflict) {
      t.gender = "unknown";
      t.genderEvidence = "";
      warnings.push("Descripciones incompatibles para " + t.target + ".");
      continue;
    }
    const hint = role || explicitPronoun(t, terms, source);
    if (t.gender === "unknown" && hint) Object.assign(t, hint);
    else if (hint && ["male", "female"].includes(t.gender) && hint.gender !== t.gender) {
      t.gender = "unknown";
      t.genderEvidence = "";
      warnings.push("Evidencia de género contradictoria para " + t.target + ".");
    }
  }
  const { summary, facts, review } = screenContinuity(
    str(x.summary, 1000),
    str(x.facts, 700),
    terms,
    warnings,
  );
  return { summary, facts, warnings, terms, candidates: candidates.length, source, review };
}

export function mergeMemory(entry, result, url) {
  const e = cleanEntry(entry),
    key = safeChapter(url);
  if (!key) throw Error("Identidad de capítulo inválida.");
  const byKey = new Map(e.terms.map((t) => [termKey(t.source), t])),
    owners = aliasOwners(e.terms),
    ignored = new Set(e.ignored.map(termKey));
  for (const raw of result.terms) {
    const t = cleanTerm(raw),
      k = termKey(t.source);
    if (!t.source || !t.target || ignored.has(k)) continue;
    const owner = owners.get(k);
    if (owner?.size > 1) continue;
    let old = byKey.get(k) || (owner?.size === 1 ? [...owner][0] : null);
    if (!old && e.terms.length < 400) {
      old = cleanTerm({
        ...t,
        origin: "ai",
        firstDetected: key,
        genderChapter: t.gender !== "unknown" ? key : "",
      });
      e.terms.push(old);
      byKey.set(k, old);
      owners.set(k, new Set([old]));
    } else if (old) {
      const alias = old.aliases.find((a) => termKey(a.source) === k),
        expected = alias?.target || old.target;
      if (t.target !== expected)
        old.translationConflicts = cleanConflicts([
          { source: t.source, target: t.target, url: key },
          ...old.translationConflicts,
        ]);
      if (
        !old.note &&
        t.note.startsWith("Posible alias de ") &&
        old.origin === "ai" &&
        !old.translationManual
      )
        old.note = t.note;
      if (old.category === "unknown" && t.category !== "unknown") old.category = t.category;
      if (
        old.category === "character" &&
        t.category === "character" &&
        !old.genderManual &&
        t.gender !== "unknown"
      ) {
        if (old.gender === "unknown" && !old.genderConflict) {
          old.gender = t.gender;
          old.genderEvidence = t.genderEvidence;
          old.genderChapter = key;
        } else if (old.gender !== t.gender) {
          old.genderConflict = true;
          old.gender = "unknown";
        }
      }
    }
  }
  // Scan known terms too, even if the model omitted them in its candidate list. A reprocessed chapter replaces its count.
  for (const t of e.terms) {
    const count =
      typeof result.source === "string"
        ? countLiteralForms(
            result.source,
            [t, ...t.aliases]
              .filter((a) => owners.get(termKey(a.source))?.size === 1)
              .map((a) => a.source),
          )
        : 0;
    if (!count) continue;
    const prev = t.history.find((h) => h.url === key);
    if (prev) {
      prev.count = count;
    } else if (t.history.length < 1000) {
      t.history.push({ url: key, count, at: Date.now() });
    } else t.historyTruncated = true;
  }
  e.chapters = e.chapters.filter((c) => c.url !== url);
  const discarded = result.review === true || !String(result.summary || "").trim();
  e.chapters.push({
    url,
    review: result.warnings?.join(" "),
    summary: discarded ? "" : result.summary,
    facts: discarded ? "" : result.facts,
    state: discarded ? "failed" : "done",
    error: discarded
      ? "Resumen descartado por afirmaciones contradictorias. Revisa el capítulo y reintenta la memoria."
      : "",
    at: Date.now(),
  });
  return cleanEntry(e);
}
// Validación de bibliotecas (0.4.24). Cada capítulo, intento e historial debe pertenecer a la
// novela que lo contiene: una copia corrupta ya no puede meter resúmenes de la novela B en el
// contexto de la A. Si se pasa `report`, se cuentan las claves, capítulos y términos descartados.
export function newImportReport() {
  return { invalidKeys: 0, foreignItems: 0, droppedTerms: 0 };
}
function scopeEntry(e, key, report) {
  const own = (u) => typeof u === "string" && novelKey(u) === key;
  const count = (before, after) => {
    if (report) report.foreignItems += before - after;
  };
  const chapters = e.chapters.filter((c) => own(c.url));
  count(e.chapters.length, chapters.length);
  e.chapters = chapters;
  e.attempts = e.attempts.filter(own);
  for (const t of e.terms) {
    const history = t.history.filter((h) => own(h.url));
    count(t.history.length, history.length);
    t.history = history;
    t.translationConflicts = t.translationConflicts.filter((c) => !c.url || own(c.url));
    if (t.firstDetected && !own(t.firstDetected)) t.firstDetected = "";
    if (t.genderChapter && !own(t.genderChapter)) t.genderChapter = "";
  }
  return e;
}
export function validateLibrary(x, report = null) {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw Error("Biblioteca inválida.");
  const out = {};
  for (const [k, v] of Object.entries(x)) {
    if (novelKey(k + "/chapter-1") !== k) {
      if (report) report.invalidKeys++;
      continue;
    }
    const e = cleanEntry(v);
    if (report && Array.isArray(v?.terms)) report.droppedTerms += v.terms.length - e.terms.length;
    out[k] = scopeEntry(e, k, report);
  }
  return out;
}
// Fusión de una copia con la biblioteca actual (0.4.24). Antes solo se añadían novelas nuevas;
// una copia de una novela existente se ignoraba y no había forma de restaurar resúmenes. Lo
// local manda: solo se rellenan huecos (resúmenes que faltan o que aquí fallaron, términos
// nuevos, historial que falta). Ambas entradas deben venir de validateLibrary.
export function mergeLibrary(current, incoming, limit = 100) {
  const lib = { ...current },
    r = { added: 0, merged: 0, unchanged: 0, summaries: 0, terms: 0, skippedNovels: 0, droppedTerms: 0 };
  for (const [k, inc] of Object.entries(incoming)) {
    if (!Object.hasOwn(lib, k)) {
      if (Object.keys(lib).length >= limit) {
        r.skippedNovels++;
        continue;
      }
      lib[k] = cleanEntry(inc);
      r.added++;
      r.summaries += lib[k].chapters.filter((c) => c.state === "done").length;
      r.terms += lib[k].terms.length;
      continue;
    }
    const cur = cleanEntry(lib[k]),
      before = JSON.stringify(cur);
    const byUrl = new Map(cur.chapters.map((c) => [c.url, c]));
    for (const c of inc.chapters) {
      const old = byUrl.get(c.url);
      if (old && (old.state === "done" || c.state !== "done")) continue;
      if (old) cur.chapters.splice(cur.chapters.indexOf(old), 1);
      if (cur.chapters.length >= MAX_CHAPTERS) break;
      cur.chapters.push(c);
      byUrl.set(c.url, c);
      if (c.state === "done") r.summaries++;
    }
    cur.attempts = [...new Set([...cur.attempts, ...inc.attempts])].slice(-MAX_ATTEMPTS);
    const owners = aliasOwners(cur.terms);
    for (const t of inc.terms) {
      const keys = [t.source, ...t.aliases.map((a) => a.source)].map(termKey);
      const same = owners.get(termKey(t.source));
      if (same?.size === 1) {
        const mine = [...same][0];
        if (termKey(mine.source) !== termKey(t.source)) continue;
        const seen = new Set(mine.history.map((h) => h.url));
        for (const h of t.history)
          if (!seen.has(h.url) && mine.history.length < 1000) {
            mine.history.push(h);
            seen.add(h.url);
          }
        continue;
      }
      if (keys.some((x) => owners.has(x))) {
        r.droppedTerms++;
        continue;
      }
      if (cur.terms.length >= 400) {
        r.droppedTerms++;
        continue;
      }
      cur.terms.push(t);
      for (const x of keys) owners.set(x, new Set([t]));
      r.terms++;
    }
    cur.ignored = [...cur.ignored, ...inc.ignored];
    if (!cur.prompt && inc.prompt) cur.prompt = inc.prompt;
    lib[k] = cleanEntry(cur);
    if (JSON.stringify(lib[k]) === before) r.unchanged++;
    else r.merged++;
  }
  return { library: lib, report: r };
}

export function memoryState(entry, url) {
  return entry?.chapters?.find((c) => c.url === url && c.state === "done" && c.summary.trim())
    ? "done"
    : entry?.chapters?.some((c) => c.url === url) || entry?.attempts?.includes(url)
      ? "failed"
      : "new";
}
export function mergeReport(entry, result, url) {
  const before = cleanEntry(entry),
    next = mergeMemory(before, result, url);
  const added = next.terms.length - before.terms.length;
  const seen = new Set(
    before.terms.flatMap((t) => [t.source, ...t.aliases.map((a) => a.source)]).map(termKey),
  );
  const ignored = new Set(before.ignored.map(termKey));
  const existing = new Set(
    result.terms
      .filter((t) => seen.has(termKey(t.source)) && !ignored.has(termKey(t.source)))
      .map((t) => termKey(t.source)),
  ).size;
  return {
    entry: next,
    added,
    existing,
    discarded: Math.max(0, (result.candidates ?? result.terms.length) - added - existing),
    total: next.terms.length,
    summaries: next.chapters.filter((c) => c.state === "done").length,
  };
}

// Narrow checks on new model output. Never infer the correct side of a disputed debt.
function screenContinuity(summary, facts, terms, warnings) {
  const pieces = (s) =>
    s
      .match(/[^.!?;\n]+[.!?;]*/gu)
      ?.map((x) => x.trim())
      .filter(Boolean) || [];
  const brief = pieces(summary),
    extra = pieces(facts);
  const rejected = new Set();
  for (const t of terms.filter((t) => t.category === "character")) {
    const roles = new Map();
    for (const sentence of [...brief, ...extra]) {
      const hits = literalMatches(sentence, t.target);
      if (hits.length !== 1) continue;
      const rest = sentence.slice(hits[0].index + t.target.length);
      const m = rest.match(/^\s+(?:le\s+)?(reclama|exige|debe|adeuda)\s+(.{1,80})/iu);
      if (!m || !/(?:taeles?|monedas?|pesos?|dólares?|euros?|libras?|dinero|deuda)\b/iu.test(m[2]))
        continue;
      roles.set(sentence, /^(debe|adeuda)$/i.test(m[1]) ? "paga" : "cobra");
    }
    const noteRole = /\bdeudor(?:a)?\b/iu.test(t.note)
      ? "paga"
      : /\bacreedor(?:a)?\b/iu.test(t.note)
        ? "cobra"
        : "";
    if (new Set([...roles.values(), noteRole].filter(Boolean)).size > 1) {
      for (const text of roles.keys()) rejected.add(text);
      if (noteRole) t.note = "";
      warnings.push(
        "Revisar deuda de " +
          t.target +
          ". Se excluyeron afirmaciones incompatibles de la memoria.",
      );
    }
  }
  const key = (s) =>
    s
      .toLowerCase()
      .replace(/[.!?;]+$/u, "")
      .trim();
  const seen = new Set(brief.map(key));
  const keep = extra.filter((x) => {
    if (rejected.has(x) || seen.has(key(x))) return false;
    seen.add(key(x));
    return true;
  });
  const clean = rejected.size ? brief.filter((x) => !rejected.has(x)).join(" ") : summary;
  // 0.4.25 (F09): si se descartan todas las frases, no hay resumen. Antes se guardaba un texto
  // de aviso como resumen «completado» y se usaba como contexto en el capítulo siguiente.
  return {
    summary: clean,
    facts: keep.length === extra.length ? facts : keep.join(" "),
    review: !clean,
  };
}
function explicitPronoun(t, terms, source) {
  const found = [];
  for (const hit of literalMatches(source, t.source).slice(0, 40)) {
    const before = source
      .slice(Math.max(0, hit.index - 85), hit.index)
      .split(/[。！？.!?\n]/u)
      .pop()
      .trim();
    if (before && !/^(?:[\p{L} ]{1,20}[,，]|Captain|Dr|Mr|Miss|Mrs|Ms)$/iu.test(before)) continue;
    const tail = source.slice(hit.index + t.source.length, hit.index + t.source.length + 140);
    const m = tail.match(
      /^(?:[^。！？.!?\n“”「」"'‘’]{1,85}[。.]\s*(?:见鬼，|見鬼，)?(她|他)(?!们|們|人|者|方|国|國|乡|鄉)|[^.!?\n“”"]{1,85}\.\s+(She|He)\b)/u,
    );
    if (
      !m ||
      terms.some((a) => a !== t && a.category === "character" && countLiteral(m[0], a.source))
    )
      continue;
    if (
      /[让讓与與向给給对對见見跟把被和叫]|\b(?:saw|met|told|with|to|and)\b/iu.test(
        m[0].split(/[。.]/)[0],
      )
    )
      continue;
    if (
      !/^[\p{Script=Han}]+$/u.test(t.source) &&
      !/^\s+(?:walked|ran|looked|opened|closed|smiled|entered|left|stood|sat|returned|arrived|nodded|paused|laughed)\b/iu.test(
        tail,
      )
    )
      continue;
    const evidence = hit[0] + m[0];
    if (evidence.length > 240 || !source.includes(evidence)) continue;
    found.push({
      gender: ["她", "She"].includes(m[1] || m[2]) ? "female" : "male",
      genderEvidence: evidence,
    });
  }
  return found.length && found.every((x) => x.gender === found[0].gender) ? found[0] : null;
}

// Only prior, matching characters in this novel. No free-form chapter text.
export function priorCharacters(entry, source, current) {
  const list = [];
  for (const t of cleanEntry(entry).terms) {
    if (t.category !== "character" || t.genderConflict) continue;
    const known =
      t.origin === "manual" || t.history.some((h) => compareChapters(h.url, current) < 0);
    if (!known) continue;
    const names = [t, ...t.aliases].filter((a) => countLiteral(source, a.source));
    if (!names.length) continue;
    const item = {
      nombre: t.source,
      formas: names.map((a) => a.source).slice(0, 4),
      genero: t.gender,
      nota: t.note,
    };
    if (JSON.stringify([...list, item]).length <= 1500) list.push(item);
    if (list.length >= 8) break;
  }
  return list;
}
function vocatives(source, terms, warnings) {
  const blocked = new Set();
  for (const m of source.matchAll(
    /[“"「『«]\s*[¿¡]?([^?!？！"”」』»\n]{1,70})[?!？！]+\s*[”"」』»]\s*([^\n]{1,130})/gu,
  )) {
    const name = m[1].trim();
    const called = terms.find((t) => termKey(t.source) === termKey(name));
    const actor = terms
      .filter(
        (t) =>
          t !== called &&
          t.category === "character" &&
          literalMatches(m[2], t.source)[0]?.index === 0,
      )
      .sort((a, b) => b.source.length - a.source.length)[0];
    if (!called || !actor) continue;
    const related = (t) =>
      /apod|alias|nombre|llam|conocid|sobrenombre|seudónimo|identidad|nickname/iu.test(t.note);
    const links = (a, b) => countLiteral(a.note, b.source) || countLiteral(a.note, b.target);
    const suspect =
      (related(called) && links(called, actor)) || (related(actor) && links(actor, called));
    if (suspect) {
      if (links(actor, called)) actor.note = "";
      if (links(called, actor)) called.note = "";
    }
    blocked.add(called);
    if (suspect || called.proposedParent === actor.source || actor.proposedParent === called.source)
      warnings.push(
        "Revisar " +
          called.target +
          " y " +
          actor.target +
          ". Un vocativo junto a una acción no demuestra un alias.",
      );
    if (actor.proposedParent === called.source) blocked.add(actor);
  }
  return blocked;
}

// Direct English descriptions. Keep just the literal phrase binding the role to the name.
function explicitRole(t, source) {
  const hints = [];
  if (/^(?:Mrs\.?|Ms\.?|Miss|Mr\.?)\s+\p{Lu}/u.test(t.source) && source.includes(t.source))
    hints.push({
      gender: /^Mr\.?\s/u.test(t.source) ? "male" : "female",
      genderEvidence: t.source,
    });
  if (/^the (?:woman|man) who\b/iu.test(t.source) && source.includes(t.source))
    hints.push({
      gender: /^the woman\b/iu.test(t.source) ? "female" : "male",
      genderEvidence: t.source,
    });
  for (const hit of literalMatches(source, t.source).slice(0, 40)) {
    if (!/^\p{Lu}/u.test(hit[0])) continue;
    const before = source.slice(Math.max(0, hit.index - 65), hit.index);
    const after = source.slice(hit.index + hit[0].length, hit.index + hit[0].length + 72);
    const named = before.match(/\b(?:the|a) (boy|girl|man|woman) said (?:his|her) name was $/iu);
    if (
      named &&
      /^(?:the|a) (?:(?:boy|man) said his|(?:girl|woman) said her) /iu.test(named[0]) &&
      source.includes(named[0] + hit[0])
    )
      hints.push({
        gender: /^(?:boy|man)$/iu.test(named[1]) ? "male" : "female",
        genderEvidence: named[0] + hit[0],
      });
    const relation = before.match(
      /\b(?:her|his|my|their|our|your)\s+(?:older |younger )?(brother|sister|daughter|son|mother|father)\s+$/iu,
    );
    const description = after.match(
      /^\s+(?:was|is)\s+(?:the only|a)\s+(woman|man|girl|boy)\b(?![-’']|\s+(?:who|that)\s+(?:he|she)\b)/iu,
    );
    for (const m of [relation, description]) {
      if (!m) continue;
      const evidence = m === relation ? m[0] + hit[0] : hit[0] + m[0];
      if (!source.includes(evidence)) continue;
      hints.push({
        gender: /^(woman|girl|sister|daughter|mother)$/i.test(m[1]) ? "female" : "male",
        genderEvidence: evidence,
      });
    }
  }
  if (!hints.length) return null;
  return hints.every((h) => h.gender === hints[0].gender) ? hints[0] : { conflict: true };
}
