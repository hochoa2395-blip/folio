const $ = (id) => document.getElementById(id);
// La versión visible sale del manifest: un solo sitio que actualizar.
if ($("version") && chrome.runtime.getManifest)
  $("version").textContent = "V" + chrome.runtime.getManifest().version;
$("options").onclick = () => chrome.runtime.openOptionsPage();
async function prepare(selection) {
  $("prepare").disabled = $("selection").disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!/^https?:/.test(tab?.url || ""))
      throw Error("Abre una página web HTTP o HTTPS. Las páginas internas no son compatibles.");
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["engine/urls.js", "content.js"] });
    const r = await chrome.tabs.sendMessage(tab.id, { type: "folio-open", selection });
    if (!r?.ok) throw Error(r?.error || "No se pudo abrir el panel.");
    window.close();
  } catch (e) {
    $("status").textContent = e.message;
    $("prepare").disabled = $("selection").disabled = false;
  }
}
$("prepare").onclick = () => prepare(false);
$("selection").onclick = () => prepare(true);
