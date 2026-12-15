# Folio Translate AI

Traducción literaria al español con memoria, glosario y revisión editorial. Uso personal.

- **Extensión de Chrome**: esta carpeta tal cual (`manifest.json` en la raíz). En
  `chrome://extensions`, «Cargar descomprimida».
- **App web**: `web/`. Publicada con GitHub Pages en `https://USUARIO.github.io/folio/web/`.
- **Motor común**: `engine/`. Lo usan la extensión y la app; no puede usar `chrome.*`, `document`
  ni `window` (lo comprueba `tests/unit.test.mjs`).
- **Pruebas**: ver `tests/LEEME.md`. **Cambios**: `CHANGELOG.md`.
