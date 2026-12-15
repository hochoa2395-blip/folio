// Simula mensajería y storage. Conserva el DOM, el motor JS, IndexedDB y Worker reales.
window.setupFolio = ({ options, local, manifest }) => {
  const listeners = [],
    changes = [],
    clone = structuredClone,
    id = "folio-auditoria";
  const base = "chrome-extension://" + id + "/";
  const area = (data, tag) => ({
    QUOTA_BYTES: 10485760,
    setAccessLevel: async () => {},
    get: async (keys) =>
      clone(
        keys == null
          ? data
          : Object.fromEntries(
              [keys]
                .flat()
                .filter((k) => k in data)
                .map((k) => [k, data[k]]),
            ),
      ),
    set: async (obj) => {
      const delta = Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [
          k,
          { oldValue: clone(data[k]), newValue: clone(v) },
        ]),
      );
      Object.assign(data, clone(obj));
      for (const cb of changes) cb(delta, tag);
    },
    remove: async (keys) => {
      for (const key of [keys].flat()) delete data[key];
    },
    getBytesInUse: async () => new Blob([JSON.stringify(data)]).size,
  });
  window.dbLocal = clone(local);
  window.dbSession = {};
  window.events = [];
  const send = (msg, sender) =>
    new Promise((resolve) => {
      for (const handler of listeners.slice(
        ...(msg.type === "folio-open"
          ? [2, 3]
          : msg.target === "folio-network"
            ? [1, 2]
            : [0, 1]),
      )) {
        const value = handler(clone(msg), sender, (reply) =>
          resolve(clone(reply)),
        );
        if (value === true) return;
      }
      resolve(undefined);
    });
  const page = () => ({ id, tab: { id: 7 }, frameId: 0, url: location.href });
  const settingsSender = {
    id,
    url: base + "options.html",
    tab: { id: 4 },
    frameId: 0,
  };
  window.callFolio = (msg, tab = 7, url = location.href) =>
    send(msg, { ...page(), tab: { id: tab }, url });
  window.callOptions = (msg) => send(msg, settingsSender);
  window.chrome = {
    storage: {
      local: area(dbLocal, "local"),
      session: area(dbSession, "session"),
      onChanged: { addListener: (f) => changes.push(f) },
    },
    runtime: {
      id,
      getManifest: () => clone(manifest),
      getURL: (s) => base + s,
      getContexts: async () => [],
      getPlatformInfo: async () => ({}),
      onMessage: { addListener: (f) => listeners.push(f) },
      sendMessage: (msg) => {
        events.push({
          type: msg.type || msg.target,
          cacheOnly: !!msg.cacheOnly,
        });
        return msg.target === "folio-network"
          ? send(msg, { id, url: base + "worker.js" })
          : options
            ? callOptions(msg)
            : callFolio(msg);
      },
    },
    offscreen: {
      createDocument: async () => {},
      closeDocument: async () => {},
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
      query: async () => [{ id: 7, url: "chrome://settings" }],
    },
  };
  window.confirm = () => true;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(path, opt) {
      super(new URL(path, location.origin + "/"), opt);
    }
  };
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (o) {
    const s = attach.call(this, o);
    if (this.id === "folio-panel-v01") window.folio = s;
    return s;
  };
  window.panel = (id) => folio.getElementById(id);
  window.clickPanel = (id) => panel(id).click();
  window.openFolio = (selection = false) =>
    send({ type: "folio-open", selection }, settingsSender);
};
