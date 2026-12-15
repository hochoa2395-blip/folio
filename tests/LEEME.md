# Pruebas

- `node tests/unit.test.mjs`: sin dependencias. Arranque en Chrome < 140, identidad de capítulos,
  reglas de sitios, límites de memoria, importación, ediciones, género, contradicciones,
  diálogo, mayúsculas y evaluación.
- `cd tests && npm install && node ui.test.mjs`: en Chromium real. Copia completa, caché antigua,
  sesión, ediciones recuperadas, novelas vacías, párrafos largos, DOM de la página, avisos
  de glosario y diario de traducción. `FOLIO_CHROMIUM` permite usar otro Chromium.

- `cd tests && node web.test.mjs`: la app web en Chromium real, servida como en GitHub Pages.
  Página instalable, «Compartir», Venice desde la página, motor compartido y uso sin conexión.

`chrome-sim.js` procede del anexo de la auditoría de la 0.4.23: simula la mensajería y el
almacenamiento de Chrome; el DOM, IndexedDB y los Worker son reales. Simula `setAccessLevel`,
por eso la prueba U01 lo borra a propósito.
