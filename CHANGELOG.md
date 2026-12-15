# Registro de cambios

## 0.4.27-dev · 15-12-2026

Fase 0 de la app web. La extensión se comporta igual que la 0.4.26.

### Motor común

- Los archivos que comparten la extensión y la app web pasan a `engine/`: `core.js`,
  `memory.js`, `memory-prompt.js`, `urls.js`, `editorial.js` y `network.js`.
- Nuevo `engine/service.js`: toda la lógica que vivía en `worker.js` (biblioteca, memoria, caché,
  traducción por fragmentos, revisión editorial, ediciones, anotaciones y diario), sin ninguna API
  de Chrome. Cada plataforma le da su almacenamiento, su forma de llamar a Venice y el origen ya
  comprobado de cada mensaje.
- `worker.js` queda en 135 líneas: proteger la clave, comprobar remitentes, el transporte
  por el documento offscreen y la reanudación al navegar.
- Los capítulos pegados o importados usarán direcciones internas
  (`https://folio.invalid/books/<libro>/capitulo-<n>`) que las reglas actuales ya reconocen.

### App web (página de prueba)

- `web/`: página instalable en el teléfono, con manifiesto, iconos, service worker y destino de
  «Compartir». Usa el motor real para comprobar la conexión con Venice (gratis), traducir una
  frase de prueba y mostrar qué llega al compartir. La clave no se guarda.
- `index.html` en la raíz lleva a `web/` cuando el repositorio se publica en GitHub Pages.

### Pruebas

- `tests/unit.test.mjs`: 45 de 45 (5 nuevas: ningún archivo de `engine/` usa `chrome.*`, el
  servicio traduce y guarda memoria sin Chrome, direcciones internas).
- `tests/ui.test.mjs`: 19 de 19, sin cambios.
- Nuevo `tests/web.test.mjs`: 11 de 11 en Chromium (instalable, «Compartir», Venice desde la
  página, lo compartido nunca se interpreta como HTML, uso sin conexión).

## 0.4.26-dev · 15-12-2026

### Diario de traducción

- Cada tanda de traducción, memoria o revisión editorial deja un registro local:
  - capítulo, estado final, bloques y caracteres;
  - modelo, razonamiento y ajustes de la tanda;
  - llamadas, tokens (incluido el razonamiento) y coste estimado;
  - errores, avisos y resultado de la memoria;
  - hallazgos de las comprobaciones gratuitas («Comprobar formato gratis»);
  - fragmentos de muestra: todos los que tienen algún aviso (hasta 15) y 3 al azar.
- «Descargar diario de hoy» en el panel de lectura. En Configuración → Biblioteca: descargar hoy
  o los últimos 7 días, borrar el diario y desactivarlo.
- El archivo (`folio-diario-AAAA-MM-DD.json`) incluye un resumen del día y tus anotaciones de
  error. Nunca incluye la clave API.
- Se guarda solo en este navegador: 7 días, 600 tandas o 4 MB como mucho; lo más antiguo se
  borra solo. Si el registro falla, la lectura sigue sin interrupciones.

### Pruebas

- `tests/ui.test.mjs`: 19 de 19 (4 nuevas del diario). `tests/unit.test.mjs`: 40 de 40.
- Pruebas de la auditoría de la 0.4.23: sin cambios respecto a la 0.4.25 (Node 65 de 67, Chromium
  57 de 61, por los mismos motivos de diseño).

## 0.4.25-dev · 15-12-2026

Puntos 3 a 6 del plan de la revisión de la auditoría de la 0.4.23: lectura y coste fiables,
compatibilidad, calidad editorial y proceso.

### Lectura y coste

- **Coste real (F05).** El coste estimado del panel suma traducción, memoria y revisión
  editorial. Antes solo la traducción.
- **Texto completo (F02).** La memoria recibe también las cifras y marcas sin letras («42»,
  «00:17:59», «* * *») en su sitio, y la traducción guardada por Folio, no la que muestra la
  página. Si la página añade párrafos después de abrir el panel, Folio los detecta, amplía el
  capítulo y permite traducirlos; avisa si la memoria se generó antes.
- **Sin doble pago entre pestañas (F14).** Si dos pestañas piden exactamente el mismo fragmento a
  la vez, se hace una sola petición y ambas reciben el resultado.
- **Capítulos largos (N3).** La memoria admite 60.000 caracteres entre original y traducción
  (antes 26.000, unas 2.000 palabras). Con capacidades conocidas, comprueba antes que el
  capítulo quepa en el contexto del modelo.
- **Nombres que son palabras (N5).** Un nombre de una palabra con mayúscula (Will, Hope, Rosa)
  solo cuenta cuando aparece con mayúscula. «ANN» sigue contando como «Ann».
- **Caché tolerante a fallos (N10).** Un error de IndexedDB cuenta como «no está en caché» y la
  conexión se reabre; antes bloqueaba toda traducción hasta reiniciar.

### Compatibilidad

- **Sitios (N2).** Nuevo `urls.js`, compartido por el service worker, Configuración y el lector
  (content.js ya no lleva copias). Reconoce Royal Road, FanFiction.net, FictionPress, NovelBin,
  NovelFull, FreeWebNovel y similares, Wuxiaworld (`ri-chapter-7`), Syosetu y 69shu. En Royal
  Road, AO3, Scribble Hub y Kakuyomu ordena los resúmenes por el identificador del capítulo; el
  modo automático sigue exigiendo números consecutivos.
- **DOM de la página (N8).** En páginas hechas con React, Next, Nuxt, Vue, Angular o SvelteKit
  ya no se mueven nodos de texto. En las demás, los `<span>` que Folio crea se deshacen al
  cerrar el panel o cambiar de capítulo.
- **Biblioteca (N9).** Preparar o reabrir sin coste ya no crea novelas vacías; se crean al
  traducir o al guardar la primera memoria.

### Calidad editorial

- **Género (F07).** «Alex saw her» ya no atribuye género femenino a Alex; el posesivo («Alex
  brushed her hair») sí cuenta.
- **Volúmenes (F08).** La primera aparición compara volumen, capítulo y parte. Las etiquetas
  muestran «vol. 2 · cap. 1».
- **Contradicciones (F09).** Un resumen descartado entero queda como intento fallido para
  reintentar, no como resumen completado, y no se usa como contexto.
- **Puntuación china (F12).** La alerta de narración omitida reconoce 。！？，：；y 「」『』“”.
- **Párrafos largos (F13).** La corrección del original revisa por partes los párrafos de más de
  8.000 caracteres. La auditoría bilingüe sigue sin estar disponible para ellos y lo explica.
- **Traducciones anteriores al glosario (F18).** Si una traducción guardada no usa un término
  fijado a mano, el panel avisa y ofrece «Retraducir con el glosario», que solo vuelve a pedir
  esos bloques. Lo pagado no se invalida sin tu permiso.
- **Reparaciones visibles (N11).** Una línea que acaba en «—.» solo se une a la siguiente si el
  original sigue hablando después de la acotación. Cuando se une, el panel indica en qué
  bloques.

### Proceso y detalles

- **Primer guardado (F15).** En un perfil nuevo sin modelos consultados se propone razonamiento
  automático; antes quedaba «bajo» sin confirmar y la primera traducción fallaba.
- **Glosario grande (F16).** La búsqueda espera 150 ms tras la última tecla, las etiquetas del
  historial se calculan una vez y el JSON se regenera como mucho cada 300 ms.
- **Informes (F17).** Las anotaciones y el informe editorial guardan la dirección del capítulo
  sin parámetros de seguimiento o de vista ni la posición en la página.
- **Anotaciones (F06, N12).** Cerrar el panel o cambiar de capítulo cancela la elección de
  párrafo y la selección anterior.
- **Evaluación (F10, F19, N13).**
  - El historial abre ejecuciones de otras versiones del corpus sin error.
  - Corpus v5: los tres modismos que solo tenían comprobaciones negativas reciben una positiva
    (`relevance`), y un texto ajeno ya no puntúa.
  - Se muestra el intervalo de confianza del 95 % y la prueba exacta de Fisher frente a la
    línea base.
  - Se admiten hasta 10 repeticiones.

### Pruebas

- `tests/unit.test.mjs`: 40 de 40. `tests/ui.test.mjs`: 15 de 15.
- Pruebas de la auditoría de la 0.4.23: Node 65 de 67 y Chromium 57 de 61. Los seis fallos que
  quedan son de diseño o de la propia prueba:
  - M15 espera el texto «pendiente de revisión»; el estado se llama «failed» y el panel lo
    muestra como «pendiente de revisión».
  - M18 y O06 esperan un rechazo o un texto fijo; la importación avisa con el detalle.
  - S04 y B26 comprueban cuotas y límites que ya no existen (almacenamiento ilimitado y
    60.000 caracteres).
  - D07 mide antes de que llegue la llamada asíncrona; U12 confirma que se hace.

### Pendiente

- Asignar a mano una página a una novela (por ejemplo, Wattpad, cuyas direcciones no incluyen la
  historia).
- Migrar la biblioteca a IndexedDB para que las sagas muy largas no reescriban varios MB en cada
  resumen.

## 0.4.24-dev · 15-12-2026

Corrige el arranque en Chrome 116–139 y protege los datos ya guardados (puntos 1 y 2 del plan de
la revisión de la auditoría de la 0.4.23).

### Arranque (N1)

- La versión mínima pasa de Chrome 116 a Chrome 140. `chrome.storage.local.setAccessLevel` solo
  existe desde la 140; antes se llamaba sin comprobarlo y el service worker no llegaba a cargar.
- Si el método falta, la extensión sigue cerrada (no expone la clave), pero ahora carga y avisa:
  «Folio necesita Chrome 140 o posterior…». Configuración muestra el mismo aviso.

### Identidad de capítulos (F03)

- `chapterKey` conserva todos los parámetros de la dirección salvo los de seguimiento, sesión o
  recomendación (utm\_\*, fbclid, gclid, ref, si, spm…) y los ordena. `?id=1` e `?id=2` ya no
  comparten memoria ni ediciones. `sid` se conserva: en archivos eFiction identifica la historia.
- La caché de las páginas sin ruta de novela busca también con la clave anterior, para no volver
  a pagar traducciones hechas con la 0.4.23 o antes.
- content.js mantiene una copia idéntica de la regla; `tests/unit.test.mjs` comprueba que coinciden.

### Memoria sin pérdidas (F01, N4)

- Se conservan hasta 5.000 resúmenes y 10.000 intentos por novela (antes 80 y 2.000; los más
  antiguos se borraban sin aviso).
- Nuevo permiso `unlimitedStorage`: desaparece el tope de 10 MB. No muestra aviso al actualizar.
- La sesión de traducción guarda solo los dos resúmenes que usa como contexto, no la lista entera.

### Importación validada y con fusión (F04)

- Cada capítulo, intento e historial debe pertenecer a su novela; lo ajeno se descarta.
- Una copia de una novela que ya existe se fusiona: rellena resúmenes que faltan o que fallaron,
  términos nuevos e historial que falta. Lo local nunca se sobrescribe.
- El mensaje final detalla lo añadido, lo fusionado y lo descartado (claves inválidas, datos de
  otra novela, términos repetidos o por encima de 400).

### Copia de seguridad completa (N7)

- Nuevo botón «Exportar copia completa» en Biblioteca: memoria, caché de traducciones, versiones
  de edición y anotaciones, sin clave API ni ajustes.
- El mismo selector de importación acepta copias de memoria y copias completas. La caché solo
  añade lotes que faltan.

### Ediciones recuperables (N6)

- Si no hay versión para el texto exacto, se busca una del mismo capítulo (o anterior a la
  0.4.24) cuyos bloques editados sigan en la página, aunque haya cambiado otra parte. Se avisa y,
  al guardarla, queda asociada al texto actual. Las versiones antiguas sin capítulo exigen al
  menos 80 caracteres coincidentes para no confundir capítulos.
- Las versiones nuevas guardan el capítulo y la fecha.

### Otros

- Las anotaciones se guardan en cola: dos pestañas a la vez ya no se pisan (F06, primera parte).
- La edición descargada indica la versión real y la fecha en el nombre (F11).

### Pruebas

- `tests/unit.test.mjs` (Node, sin dependencias): 23 de 23.
- `tests/ui.test.mjs` (Chromium): 10 de 10.
- Pruebas de la auditoría de la 0.4.23: Node 61 de 67 (antes 57) y Chromium 47 de 61 (antes 44).
  Los fallos que quedan corresponden a los puntos 3 a 6 del plan, salvo dos:
  - S04 queda obsoleto: con `unlimitedStorage` ya no hay cuota que agotar.
  - M18 y O06 esperan un rechazo o un texto fijo; la importación ahora avisa con el detalle.

### Pendiente

- Puntos 3 a 6 del plan: coste con memoria (F05), texto parcial (F02), doble pago entre pestañas
  (F14), sitios no reconocidos (N2), DOM (N8), calidad editorial y proceso.
- La biblioteca sigue en una sola clave de `chrome.storage.local`; con sagas muy largas cada
  guardado reescribe varios MB. Migrarla a IndexedDB queda para una versión posterior.
