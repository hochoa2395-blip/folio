import { networkRequest } from "./engine/network.js";
self.onmessage = async ({ data: m }) => {
  try {
    const result = await networkRequest(m.path, m.key, m.body, m.timeoutMs);
    self.postMessage({ ok: true, result });
  } catch (e) {
    self.postMessage({ ok: false, error: String(e.message || e) });
  }
};
