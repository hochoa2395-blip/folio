// Service worker de la extensión (0.4.27). Solo la parte propia de Chrome: proteger la clave,
// comprobar quién envía cada mensaje, llevar las peticiones a Venice por el documento
// offscreen y reanudar la lectura al navegar. Toda la lógica de Folio está en engine/service.js,
// la misma que usa la app web.
import { serialByKey } from "./engine/core.js";
import { createService } from "./engine/service.js";
// storage.local.setAccessLevel solo existe desde Chrome 140 (0.4.24). Antes se llamaba sin
// comprobarlo y, en Chrome 116–139, el TypeError impedía cargar el service worker entero.
// Si falta, la extensión sigue cerrada (no expone la clave), pero responde con un aviso claro.
const locked =
  typeof chrome.storage.local.setAccessLevel === "function"
    ? chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).then(
        () => true,
        () => false,
      )
    : Promise.resolve(false);
const LOCK_MESSAGE =
  typeof chrome.storage.local.setAccessLevel === "function"
    ? "No se pudo proteger el almacenamiento. Recarga la extensión."
    : "Folio necesita Chrome 140 o posterior para proteger la clave API. Actualiza el navegador.";
// 0.4.24: con el permiso unlimitedStorage Chrome no aplica la cuota de 10 MiB, aunque
// QUOTA_BYTES siga informando ese valor. Sin el permiso se mantiene la comprobación.
const UNLIMITED = (chrome.runtime.getManifest?.().permissions || []).includes("unlimitedStorage");
// Las peticiones van a un worker dedicado dentro del documento offscreen, sin el límite de
// fetch del service worker. El documento se cierra cuando no queda ninguna en curso.
const serial = serialByKey();
let transportUsers = 0;
async function transport({ path, key, body, timeoutMs }) {
  await serial("transport", async () => {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL("offscreen.html")],
    });
    if (!contexts.length)
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["WORKERS"],
        justification:
          "Ejecutar peticiones largas autorizadas a Venice en workers dedicados sin el límite de fetch del service worker.",
      });
    transportUsers++;
  });
  const pulse = setInterval(() => {
    void chrome.runtime.getPlatformInfo().catch(() => {});
  }, 15000);
  try {
    const r = await chrome.runtime.sendMessage({
      target: "folio-network",
      path,
      key,
      body,
      timeoutMs,
    });
    if (!r?.ok)
      throw Error(
        r?.error ||
          "Transporte sin respuesta; puede haber consumo. No se reintenta automáticamente.",
      );
    return r.result;
  } finally {
    clearInterval(pulse);
    await serial("transport", async () => {
      transportUsers--;
      if (!transportUsers)
        try {
          await chrome.offscreen.closeDocument();
        } catch {}
    });
  }
}
const service = createService({
  local: chrome.storage.local,
  session: chrome.storage.session,
  transport,
  ready: locked,
  lockMessage: LOCK_MESSAGE,
  version: chrome.runtime.getManifest?.().version ?? null,
  unlimited: UNLIMITED,
});
function isPage(sender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.frameId === 0 &&
    sender.tab?.id != null &&
    /^https?:/.test(sender.url || "")
  );
}
function isExtension(sender) {
  return (
    sender.id === chrome.runtime.id &&
    String(sender.url || "").startsWith(chrome.runtime.getURL(""))
  );
}
// El laboratorio se retiró en la 0.4.16 (lo sustituye tools/eval/). Su registro (contador,
// reanudación y respuestas fallidas) puede ocupar cientos de KB: se borra al actualizar.
chrome.runtime.onInstalled?.addListener(() => {
  chrome.storage.local.remove("labLedger").catch(() => {});
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.target === "folio-network") return;
  const ctx = {
    trusted: isExtension(sender),
    page: isPage(sender),
    tab: sender.tab?.id,
    url: sender.url,
  };
  service.handle(m, ctx).then(
    (v) => reply({ ok: true, ...v }),
    (e) => reply({ ok: false, error: String(e.message || e) }),
  );
  return true;
});
chrome.tabs.onRemoved.addListener((id) => {
  service.forgetTab(id);
});
// Same-origin full reload: activeTab survives same-origin navigation. Never request broad host permissions or auto-pay on reload.
chrome.tabs.onUpdated?.addListener((id, change, tab) => {
  if (change.status !== "complete" || !tab.url) return;
  void (async () => {
    const key = "armed:" + id,
      armed = (await chrome.storage.session.get(key))[key];
    if (!armed) return;
    if (new URL(tab.url).origin !== armed.origin) {
      await chrome.storage.session.remove(key);
      return;
    }
    if ((await service.settings()).navigation === "manual") return;
    try {
      await chrome.scripting.executeScript({ target: { tabId: id }, files: ["engine/urls.js", "content.js"] });
      await chrome.tabs.sendMessage(id, { type: "folio-resume" });
    } catch {
      /* activeTab permission may have expired; manual activation remains available */
    }
  })().catch(() => {});
});
