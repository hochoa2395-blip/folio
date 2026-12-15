// Pruebas de la app web (0.4.27, fase 0) en Chromium real: cd tests && node web.test.mjs
// Sirve el repositorio en http://localhost:PUERTO/folio/ como lo haría GitHub Pages y simula
// Venice (con las cabeceras CORS que su API envía). Comprueba que la página de prueba carga el
// motor sin errores, que el manifiesto es instalable y declara «Compartir», que el motor
// llama a Venice desde la página y que interpreta lo que llega al compartir.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { chromium } from "playwright-core";
import binary from "@sparticuz/chromium";
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] || path.join(here, ".."));
const TEST_MODEL = (await import(path.join(root, "engine", "core.js"))).TEST_MODEL;
const types = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (!u.pathname.startsWith("/folio/")) return res.writeHead(404).end();
  let file = path.join(root, decodeURIComponent(u.pathname.slice("/folio/".length)));
  if (!file.startsWith(root)) return res.writeHead(403).end();
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://localhost:${server.address().port}/folio/web/`;
const browser = await chromium.launch({
  executablePath: process.env.FOLIO_CHROMIUM || (await binary.executablePath()),
  headless: true,
  args: ["--disable-gpu"],
});
let ok = 0,
  failed = 0;
function t(id, name, actual, expected) {
  const pass = same(actual, expected);
  pass ? ok++ : failed++;
  console.log(id, pass ? "OK   " : "FALLO", name, pass ? "" : JSON.stringify({ actual, expected }).slice(0, 500));
}
try {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  const faults = [],
    venice = [];
  p.on("pageerror", (e) => faults.push(e.message));
  p.on("console", (m) => m.type() === "error" && faults.push(m.text()));
  await context.route("https://api.venice.ai/**", async (r) => {
    const req = r.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers });
    venice.push([new URL(req.url()).pathname, req.headers().authorization]);
    if (req.url().includes("/models"))
      return r.fulfill({ headers, json: { data: [{ id: TEST_MODEL, type: "text", model_spec: { capabilities: {} } }, { id: "otro", type: "text" }] } });
    const data = JSON.parse(req.postDataJSON().messages[1].content);
    const content = JSON.stringify(data.fragmentos.map(({ id }) => ({ id, text: "La lluvia cesó al amanecer." })));
    return r.fulfill({ headers, json: { model: TEST_MODEL, choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } } });
  });

  await p.goto(base);
  await p.waitForFunction(() => navigator.serviceWorker?.controller || document.querySelector("#device dd"));
  t("W01", "La página carga el motor sin errores", faults, []);

  const cdp = await context.newCDPSession(p);
  const manifest = await cdp.send("Page.getAppManifest");
  const parsed = JSON.parse(manifest.data || "{}");
  t(
    "W02",
    "Manifiesto sin errores, con «Compartir» por GET",
    [manifest.errors.filter((e) => e.critical).length, parsed.share_target?.method, Object.keys(parsed.share_target?.params || {}).sort()],
    [0, "GET", ["text", "title", "url"]],
  );
  // Chrome exige un service worker activo para algunas comprobaciones: se espera a que controle.
  await p.reload();
  await p.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  const installability = await cdp.send("Page.getInstallabilityErrors");
  t("W03", "Chrome la considera instalable", installability.installabilityErrors.map((e) => e.errorId), []);

  await p.fill("#key", "  clave-simulada  ");
  await p.click("#models");
  await p.waitForFunction(() => /Venice responde|❌/.test(document.querySelector("#veniceState").textContent));
  t("W04", "Conexión gratis: el motor lista los modelos desde la página", /^✅ Venice responde desde esta página: 2 modelos de texto en \d+ ms\.$/.test(await p.textContent("#veniceState")), true);
  await p.click("#translate");
  await p.waitForFunction(() => /«La lluvia|❌/.test(document.querySelector("#veniceState").textContent));
  t("W05", "Traducción de prueba con la clave sin espacios", [/^✅ «La lluvia cesó al amanecer\.»/.test(await p.textContent("#veniceState")), venice.map((x) => x.join(" "))], [true, ["/api/v1/models Bearer clave-simulada", "/api/v1/chat/completions Bearer clave-simulada"]]);

  // «Compartir» desde Chrome para Android: el enlace suele llegar dentro de «text».
  const chapter = "It was his first real kill. ".repeat(80);
  await p.goto(base + "?" + new URLSearchParams({ title: "Chapter 12", text: chapter + " https://novelbin.com/b/shadow-slave/chapter-12-nightmare" }));
  await p.waitForSelector("#sharedBox:not([hidden])");
  const shared = await p.$$eval("#shared dd", (d) => d.map((x) => x.textContent));
  t(
    "W06",
    "Compartir con texto: enlace, novela y capítulo reconocidos",
    [shared[1], shared[2], shared[5], shared[6], /Llegó el texto/.test(await p.textContent("#sharedVerdict"))],
    ["https://novelbin.com/b/shadow-slave/chapter-12-nightmare", "text", "https://novelbin.com/b/shadow-slave", "cap. 12", true],
  );
  await p.goto(base + "?" + new URLSearchParams({ title: "Chapter 3", url: "https://archiveofourown.org/works/12345/chapters/67890" }));
  await p.waitForSelector("#sharedBox:not([hidden])");
  t("W07", "Compartir solo el enlace: avisa de que falta el texto", /Solo llegó el enlace/.test(await p.textContent("#sharedVerdict")), true);
  // Un texto con etiquetas se muestra como texto, nunca como HTML.
  await p.goto(base + "?" + new URLSearchParams({ text: '<img src=x onerror="window.pwned=1">' }));
  await p.waitForSelector("#sharedBox:not([hidden])");
  t("W08", "Lo compartido nunca se interpreta como HTML", [await p.evaluate(() => window.pwned ?? null), await p.$$eval("#shared img", (x) => x.length)], [null, 0]);

  await p.click("#copy");
  const copied = await p.evaluate(() => navigator.clipboard.readText());
  t("W09", "El informe se copia y no incluye la clave", [copied.includes("compartir"), copied.includes("clave-simulada")], [true, false]);

  await context.setOffline(true);
  await p.goto(base).catch(() => {});
  t("W10", "Sin conexión la app abre desde la copia guardada", await p.textContent("h1").catch(() => null), "Folio · página de prueba");
  await context.setOffline(false);
  t("W11", "Sin errores de página", faults.filter((f) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(f)), []);
} finally {
  await browser.close();
  server.close();
}
console.log({ total: ok + failed, ok, failed });
process.exit(failed ? 1 : 0);
