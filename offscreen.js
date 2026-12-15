// One dedicated worker per authorized request. No API credentials are persisted here.
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (
    m?.target !== "folio-network" ||
    sender.id !== chrome.runtime.id ||
    sender.tab ||
    !["/models?type=text", "/chat/completions"].includes(m.path)
  )
    return;
  // Sin un tiempo de espera válido, el vigilante dispararía al instante (NaN) o nunca.
  if (!Number.isFinite(m.timeoutMs) || m.timeoutMs < 1 || m.timeoutMs > 300000) {
    reply({ ok: false, error: "Tiempo de espera de red inválido. No se envió la solicitud." });
    return;
  }
  const worker = new Worker("network-worker.js", { type: "module" });
  let settled = false;
  const finish = (r) => {
    if (settled) return;
    settled = true;
    clearTimeout(watchdog);
    worker.terminate();
    reply(r);
  };
  const watchdog = setTimeout(
    () =>
      finish({
        ok: false,
        error: "Transporte interrumpido. Puede haber consumo; no se reintenta automáticamente.",
      }),
    m.timeoutMs + 5000,
  );
  worker.onmessage = (e) => finish(e.data);
  worker.onerror = () =>
    finish({
      ok: false,
      error:
        "El transporte de red se interrumpió. Puede haber consumo; no se reintenta automáticamente.",
    });
  worker.postMessage({ path: m.path, key: m.key, body: m.body, timeoutMs: m.timeoutMs });
  return true;
});
