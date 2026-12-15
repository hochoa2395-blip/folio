// Network-only module: no extension storage, DOM or arbitrary destinations.
const BASE = "https://api.venice.ai/api/v1";
export async function readStream(r) {
  const reader = r.body?.getReader();
  if (!reader) throw Error("Venice no devolvió un flujo legible. No se reintenta automáticamente.");
  const decoder = new TextDecoder();
  let buf = "",
    content = "",
    finish = null,
    usage = null,
    done = false;
  function consume(line) {
    if (!line.startsWith("data:")) return;
    const s = line.slice(5).trim();
    if (!s) return;
    if (s === "[DONE]") {
      done = true;
      return;
    }
    const x = JSON.parse(s);
    if (x.error)
      throw Error("Venice informó un error durante el flujo. No se reintenta automáticamente.");
    if (x.usage) usage = x.usage;
    const c = x.choices?.[0];
    if (typeof c?.delta?.content === "string") content += c.delta.content;
    if (c?.finish_reason) finish = c.finish_reason;
    if (content.length > 300000) throw Error("Respuesta demasiado grande.");
  }
  try {
    while (true) {
      const x = await reader.read();
      if (x.done) break;
      buf += decoder.decode(x.value, { stream: true });
      if (buf.length > 500000) throw Error("Evento de streaming demasiado grande.");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        consume(buf.slice(0, i).replace(/\r$/, ""));
        buf = buf.slice(i + 1);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) consume(buf.replace(/\r$/, ""));
  } finally {
    reader.releaseLock();
  }
  if (!finish || !done)
    return { choices: [{ finish_reason: "stream_interrupted", message: { content } }], usage };
  return { choices: [{ finish_reason: finish, message: { content } }], usage };
}
export async function networkRequest(path, key, body, timeoutMs) {
  if (
    !["/models?type=text", "/chat/completions"].includes(path) ||
    typeof key !== "string" ||
    (path === "/chat/completions") !== !!body
  )
    throw Error("Petición de red no autorizada.");
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + key,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: "no-store",
      redirect: "error",
    });
    if (!r.ok) {
      const map = {
        400: "Petición incompatible (400). Revisa el modelo, razonamiento y límite de salida.",
        401: "Clave API inválida (401).",
        402: "Saldo o créditos insuficientes (402).",
        403: "Acceso denegado (403).",
        404: "Modelo o recurso no encontrado (404).",
        429: "Límite de solicitudes (429). Reduce la concurrencia.",
      };
      throw Error(map[r.status] || "Venice respondió HTTP " + r.status + ".");
    }
    if (body?.stream && r.headers?.get("content-type")?.includes("text/event-stream"))
      return await readStream(r);
    return await r.json();
  } catch (e) {
    if (e instanceof SyntaxError)
      throw Error("Venice no devolvió JSON válido. No se reintentó la solicitud.");
    if (e.name === "AbortError")
      throw Error(
        `La solicitud excedió ${timeoutMs / 1000} segundos. Puede haber generado consumo; no se reintenta automáticamente.`,
      );
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
