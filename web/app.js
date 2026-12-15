// Página de prueba de la fase 0 (0.4.27). Usa el motor real de Folio (engine/) en el navegador
// del teléfono: el mismo servicio que la extensión, con almacenamiento solo en memoria y la
// llamada a Venice hecha directamente desde la página. Comprueba tres cosas:
//   1. que la app se instala;
//   2. que Venice acepta llamadas desde esta dirección (conexión gratis y una frase traducida);
//   3. que aparece en «Compartir» y qué llega (enlace, texto o ambos).
// La clave solo vive en la memoria de la página; el informe nunca la incluye.
import { createService } from "../engine/service.js";
import { DEFAULTS, TEST_MODEL } from "../engine/core.js";
import { networkRequest } from "../engine/network.js";
import { novelKey, chapterLabel } from "../engine/memory.js";

const PAGE = "0.4.27 · fase 0";
const $ = (id) => document.getElementById(id);
const report = { pagina: PAGE, fecha: new Date().toISOString() };

// --- Motor de Folio con adaptadores de la app ---------------------------------------------
// Almacenamiento con la forma de chrome.storage.local, solo en memoria para esta prueba.
function memoryArea(data = {}) {
  return {
    get: async (k) =>
      structuredClone(
        k == null ? data : Object.fromEntries([k].flat().filter((x) => x in data).map((x) => [x, data[x]])),
      ),
    set: async (o) => void Object.assign(data, structuredClone(o)),
    remove: async (k) => {
      for (const x of [k].flat()) delete data[x];
    },
  };
}
const local = memoryArea();
const service = createService({
  local,
  session: memoryArea(),
  transport: ({ path, key, body, timeoutMs }) => networkRequest(path, key, body, timeoutMs),
  version: PAGE,
  unlimited: true,
});
const trusted = { trusted: true };

// --- 1. Instalación ----------------------------------------------------------------------
const standalone = () =>
  matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: minimal-ui)").matches;
let installPrompt = null;
function showInstall() {
  const installed = standalone();
  report.instalada = installed;
  $("installState").textContent = installed
    ? "✅ Abierta como app instalada."
    : "Abierta en el navegador. Instálala para que aparezca en «Compartir».";
  $("installState").className = installed ? "verdict ok" : "verdict";
  $("install").hidden = installed || !installPrompt;
  $("installHelp").hidden = installed || !!installPrompt;
}
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  report.ofreceInstalar = true;
  showInstall();
});
addEventListener("appinstalled", () => {
  report.seInstalo = true;
  installPrompt = null;
  showInstall();
});
$("install").onclick = async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  showInstall();
};
showInstall();
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("sw.js").then(
    () => {
      report.serviceWorker = "registrado";
      deviceInfo();
    },
    (e) => {
      report.serviceWorker = "error: " + (e?.message || e);
      deviceInfo();
    },
  );
else report.serviceWorker = "no disponible";

// --- 2. Venice ---------------------------------------------------------------------------
function state(text, kind = "") {
  $("veniceState").textContent = text;
  $("veniceState").className = "verdict " + kind;
}
async function useKey() {
  const key = $("key").value.trim();
  if (!key) throw Error("Pega primero tu clave de Venice.");
  await local.set({ settings: { ...DEFAULTS, apiKey: key, model: TEST_MODEL, thinking: "off" } });
}
function busy(on) {
  for (const id of ["models", "translate"]) $(id).disabled = on;
}
$("models").onclick = async () => {
  busy(true);
  state("Conectando con Venice…");
  const start = performance.now();
  try {
    await useKey();
    const r = await service.handle({ type: "models" }, trusted);
    const ms = Math.round(performance.now() - start);
    const hasTest = r.models.includes(TEST_MODEL);
    report.conexion = { ok: true, modelos: r.models.length, modeloDePrueba: hasTest, ms };
    state(
      `✅ Venice responde desde esta página: ${r.models.length} modelos de texto en ${ms} ms.` +
        (hasTest ? "" : ` Aviso: el modelo de prueba (${TEST_MODEL}) no aparece en la lista.`),
      "ok",
    );
  } catch (e) {
    report.conexion = { ok: false, error: describe(e) };
    state("❌ " + describe(e), "bad");
  } finally {
    busy(false);
  }
};
$("translate").onclick = async () => {
  busy(true);
  state("Traduciendo «The rain stopped at dawn.»…");
  try {
    await useKey();
    const r = await service.handle({ type: "testTranslation" }, trusted);
    report.traduccion = { ok: true, muestra: r.sample, tokens: r.usage?.total ?? null, ms: r.ms };
    state(`✅ «${r.sample}» · ${r.usage?.total ?? "?"} tokens · ${r.ms} ms.`, "ok");
  } catch (e) {
    report.traduccion = { ok: false, error: describe(e) };
    state("❌ " + describe(e), "bad");
  } finally {
    busy(false);
  }
};
// Un fallo de red sin respuesta HTTP en el navegador suele ser CORS o falta de conexión.
function describe(e) {
  const m = String(e?.message || e);
  return e instanceof TypeError && /fetch|network|load/i.test(m)
    ? "El navegador bloqueó la llamada o no hay conexión (" + m + ")."
    : m;
}

// --- 3. Compartir --------------------------------------------------------------------------
// Android suele mandar el enlace dentro de «text» en lugar de «url»; se buscan los dos.
function received() {
  const q = new URLSearchParams(location.search);
  if (!["title", "text", "url"].some((k) => q.has(k))) return null;
  const title = q.get("title") || "",
    text = q.get("text") || "",
    urlParam = q.get("url") || "";
  const link = (urlParam.match(/https?:\/\/\S+/) || text.match(/https?:\/\/\S+/) || [""])[0];
  const body = link ? text.replace(link, "").trim() : text.trim();
  return { title, link, body, urlParam: !!urlParam };
}
function showShared() {
  const s = received();
  if (!s) return;
  const novel = s.link ? novelKey(s.link) : null;
  const rows = [
    ["Título", s.title || "—"],
    ["Enlace", s.link || "—"],
    ["Enlace llegó en", s.link ? (s.urlParam ? "url" : "text") : "—"],
    ["Texto", s.body ? `${s.body.length.toLocaleString("es")} caracteres` : "ninguno"],
    ["Muestra", s.body ? s.body.slice(0, 280) + (s.body.length > 280 ? "…" : "") : "—"],
    ["Novela según Folio", novel || (s.link ? "no reconocida (se podrá asignar a mano)" : "—")],
    ["Capítulo según Folio", s.link ? chapterLabel(s.link) : "—"],
  ];
  const dl = $("shared");
  for (const [k, v] of rows) dl.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v }));
  const enough = s.body.length >= 1500;
  $("sharedVerdict").textContent = enough
    ? "✅ Llegó el texto del capítulo: la app podrá traducirlo sin descargar nada."
    : s.body
      ? "Llegó solo un trozo de texto. Para un capítulo entero, selecciona todo el texto antes de compartir."
      : "Solo llegó el enlace. Para traducir hará falta compartir el texto seleccionado o pegarlo.";
  $("sharedVerdict").className = "verdict " + (enough ? "ok" : "");
  $("sharedBox").hidden = false;
  report.compartir = {
    titulo: !!s.title,
    enlace: s.link ? new URL(s.link).hostname : null,
    enlaceEn: s.link ? (s.urlParam ? "url" : "text") : null,
    caracteres: s.body.length,
    novelaReconocida: !!novel,
    capitulo: s.link ? chapterLabel(s.link) : null,
  };
}
showShared();

// --- 4. Este teléfono -------------------------------------------------------------------------
async function deviceInfo() {
  const brands = navigator.userAgentData?.brands
    ?.filter((b) => !/Not.?A.?Brand/i.test(b.brand))
    .map((b) => b.brand + " " + b.version)
    .join(", ");
  let persisted = null,
    estimate = null;
  try {
    persisted = await navigator.storage?.persisted?.();
    estimate = await navigator.storage?.estimate?.();
  } catch {}
  Object.assign(report, {
    navegador: brands || navigator.userAgent,
    android: /Android/i.test(navigator.userAgent),
    almacenamientoPermanente: persisted,
    espacioDisponibleMB: estimate?.quota ? Math.round(estimate.quota / 1048576) : null,
    pantallaEncendida: "wakeLock" in navigator,
  });
  const rows = [
    ["Navegador", report.navegador],
    ["Modo", standalone() ? "app instalada" : "pestaña del navegador"],
    ["Service worker", report.serviceWorker || "…"],
    ["Almacenamiento permanente", persisted == null ? "no disponible" : persisted ? "sí" : "todavía no"],
    ["Espacio disponible", report.espacioDisponibleMB != null ? report.espacioDisponibleMB.toLocaleString("es") + " MB" : "—"],
    ["Mantener la pantalla encendida", report.pantallaEncendida ? "disponible" : "no disponible"],
  ];
  const dl = $("device");
  dl.replaceChildren();
  for (const [k, v] of rows) dl.append(Object.assign(document.createElement("dt"), { textContent: k }), Object.assign(document.createElement("dd"), { textContent: v }));
}
$("persist").onclick = async () => {
  try {
    report.pidioPermanente = await navigator.storage.persist();
  } catch (e) {
    report.pidioPermanente = "error: " + (e?.message || e);
  }
  deviceInfo();
};
deviceInfo();

// --- Informe -------------------------------------------------------------------------------
$("copy").onclick = async () => {
  report.modo = standalone() ? "instalada" : "navegador";
  const text = "Informe de la página de prueba de Folio\n" + JSON.stringify(report, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    $("copyState").textContent = "Copiado. Pégalo en el chat.";
  } catch {
    $("copyState").textContent = "No se pudo copiar automáticamente. Mantén pulsado el texto de abajo y cópialo.";
    const pre = document.createElement("pre");
    pre.textContent = text;
    $("copyState").after(pre);
  }
};
