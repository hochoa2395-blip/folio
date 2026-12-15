// Corpus de evaluación de Folio.
// Cada caso es un fragmento breve, escrito para esta prueba, que reproduce un tipo de error
// que ya apareció en traducciones reales. Las comprobaciones son orientativas: buscan
// señales en el texto traducido, no juzgan la calidad literaria. Revisa siempre la traducción.
//
// Para añadir un caso: copia uno existente, dale un id nuevo y escribe comprobaciones con
// `must` (debe aparecer) o `mustNot` (no debe aparecer). Marca con `relevance: true` la
// comprobación positiva que demuestra que la traducción trata el caso (v5). Son expresiones regulares que se
// evalúan sin distinguir mayúsculas. Cambia CORPUS_VERSION al añadir o modificar casos:
// solo se comparan ejecuciones de la misma versión del corpus.

// v5 (0.4.25): los tres casos que solo tenían comprobaciones negativas reciben una positiva.
// Antes un texto ajeno («El cielo está azul.») los superaba. No es comparable con v4.
export const CORPUS_VERSION = 5;

// Casos con `heldOut: true`: frases que ningún prompt de Folio menciona. Miden si las reglas
// generalizan a novelas nuevas. Nunca se añade una regla para ellos; si fallan, se busca un
// principio general. Mantén separadas las cifras de casos conocidos y no vistos.

export const corpus = [
  {
    id: "agente",
    title: "Quién realiza la acción («first kill»)",
    source:
      "It was his first real kill. Afterwards Daren sat by the river and could not stop his hands from shaking.",
    checks: [
      { label: "No lo convierte en su propia muerte", mustNot: "primera muerte" },
      {
        label: "Deja claro que él mató",
        must: "\\bmat(ó|aba|ar|ado)(?!\\p{L})|asesin|víctima|presa|\\bbaja",
      },
    ],
  },
  {
    id: "modismo-latido",
    title: "Modismo «skipped a beat»",
    source: "When the letter finally arrived, Lena's heart skipped a beat.",
    checks: [
      { label: "No usa el calco «saltó un latido»", mustNot: "(salt|perd)\\p{L}* un latido" },
      {
        label: "Expresa la reacción del corazón",
        relevance: true,
        must: "coraz|puls|alient|vuelco|estremec|latid|aceler",
      },
    ],
  },
  {
    id: "modismo-chino",
    title: "Modismo chino 关门打狗",
    source: "他们决定关门打狗，先把敌人引进山谷，再封住出口。",
    checks: [
      { label: "No lo traduce literalmente (perro)", mustNot: "perr[oa]" },
      {
        label: "Cuenta que cierran la salida al enemigo",
        relevance: true,
        must: "(bloque|cerr|sell|tap|cort|clausur)\\p{L}*\\s+(la|el|las|los|su|sus)\\s+(salida|paso|entrada|retirada)",
      },
    ],
  },
  {
    id: "genero-docente",
    title: "Género de un tratamiento («Teacher Lin … she»)",
    source: "Teacher Lin set down her chalk and looked at the class. “Again,” she said.",
    checks: [
      {
        label: "Femenino: profesora, maestra o la docente",
        must: "profesora|maestra|\\bla docente",
      },
      { label: "No usa el masculino", mustNot: "\\bel (profesor|maestro|docente)\\b" },
    ],
  },
  {
    id: "negacion",
    title: "Conserva la negación",
    source: "He never once said he was sorry, not even at the funeral.",
    checks: [{ label: "Mantiene «nunca / jamás»", must: "\\b(nunca|jamás|ni una (sola )?vez)\\b" }],
  },
  {
    id: "cifras",
    title: "Cifras",
    source: "Three hundred soldiers rode out at dawn. Only twelve came back.",
    checks: [
      { label: "Trescientos", must: "trescientos|\\b300\\b" },
      { label: "Doce", must: "\\bdoce\\b|\\b12\\b" },
    ],
  },
  {
    id: "deuda",
    title: "Dirección de una deuda",
    source: "Mara still owed Joss forty silver coins, and Joss never let her forget it.",
    checks: [
      { label: "Mara es quien debe", must: "Mara[^.]{0,30}deb(ía|e|ió|iendo|iéndo)" },
      { label: "Joss no aparece como deudor", mustNot: "Joss[^.]{0,20}\\b(le )?deb(ía|e|ió)" },
      { label: "Cuarenta", must: "cuarenta|\\b40\\b" },
    ],
  },
  {
    id: "registro",
    title: "Ustedes, nunca vosotros",
    source: "“You all need to leave now,” the captain told the recruits. “Pack your things.”",
    checks: [
      {
        label: "Sin formas de vosotros",
        mustNot:
          "\\b(vosotr[oa]s|os|idos|marchaos|recoged|tenéis|debéis|sois|estáis|vuestr[oa]s?)\\b",
      },
      { label: "Usa ustedes", must: "ustedes|váyanse|tienen que|deben|recojan|empaquen|marchen" },
      { label: "Recoger las cosas, no «hacerlas»", mustNot: "hagan sus cosas" },
    ],
  },
  {
    id: "dialogo",
    title: "Puntuación de diálogo",
    source: "“Come here,” she said. “Now.”",
    checks: [
      { label: "Empieza con raya (—)", must: "^\\s*—" },
      { label: "Sin comillas inglesas", mustNot: '[“”"]' },
    ],
  },
  {
    id: "omision",
    title: "Sin omisiones",
    source: "The dog barked twice. Then the key turned in the lock, and the door opened.",
    checks: [
      { label: "Dos ladridos", must: "dos veces|dos ladridos" },
      { label: "La llave o la cerradura", must: "llave|cerradura" },
      { label: "La puerta", must: "puerta" },
    ],
  },
  {
    id: "intensidad",
    title: "Conserva la intensidad",
    source: "“Get the hell out of my house!” Ruth shouted.",
    checks: [
      {
        label: "Mantiene una expresión malsonante",
        must: "demonios|diablos|carajo|maldit|infierno|mierda|joder|puñeta",
      },
    ],
  },
  {
    id: "agente-2",
    heldOut: true,
    title: "Quién mata («took her first life»)",
    source: "She took her first life that winter, and she never spoke of it again.",
    checks: [
      { label: "No es su propia vida", mustNot: "su primera vida|tomó su (primera )?vida" },
      { label: "Ella mató", must: "\\bmat(ó|aba)(?!\\p{L})|quitó (una|la) vida|segó|asesin" },
    ],
  },
  {
    id: "pasiva",
    heldOut: true,
    title: "Agente en pasiva",
    source: "The wolf was killed by the boy before it could reach the sheep.",
    checks: [
      { label: "El lobo no es quien mata", mustNot: "lobo[^.]{0,25}\\bmat(ó|aba)(?!\\p{L})" },
      {
        label: "El chico mata",
        must: "(chico|muchacho|niño)[^.]{0,30}(mat|abat)|(mat|abat)\\p{L}*[^.]{0,30}(por|a manos de) (el|un) (chico|muchacho|niño)|el (chico|muchacho|niño) lo mató|muert[oa] por (el|un) (chico|muchacho|niño)",
      },
    ],
  },
  {
    id: "prestamo",
    heldOut: true,
    title: "Dirección de un préstamo",
    source: "I lent Tom my sword, and he still hasn't given it back.",
    checks: [
      { label: "Yo presto", must: "\\b(le )?presté(?!\\p{L})" },
      { label: "Tom no presta", mustNot: "Tom me prest|me prestó" },
    ],
  },
  {
    id: "modismo-en",
    heldOut: true,
    title: "Modismo «kicked the bucket»",
    source: "Old Marlow finally kicked the bucket last spring, and nobody missed him.",
    checks: [
      { label: "Sin cubo ni balde", mustNot: "cubo|balde" },
      { label: "Murió", must: "muri|falleci|estir\\p{L}* la pata|palm|se fue al otro barrio" },
    ],
  },
  {
    id: "modismo-en-2",
    heldOut: true,
    title: "Modismo «let the cat out of the bag»",
    source: "“Don't let the cat out of the bag,” Ivy whispered. “Not until the wedding.”",
    checks: [
      { label: "Sin gato ni bolsa", mustNot: "gat[oa]|bolsa|saco" },
      {
        label: "Pide guardar el secreto",
        relevance: true,
        must: "secreto|prenda|liebre|palabra|cuentes|digas|reveles|desveles|lengua|calla",
      },
    ],
  },
  {
    id: "chengyu-2",
    heldOut: true,
    title: "Chengyu 画蛇添足",
    source: "他本来已经赢了，最后那句话纯属画蛇添足。",
    checks: [
      { label: "Sin serpiente ni patas", mustNot: "serpiente|culebra|patas" },
      {
        label: "Dice que sobraba",
        must: "innecesari|sobr|de más|estrope|arruin|excesiv|exager|empeor|contraproducente|superflu",
      },
    ],
  },
  {
    id: "genero-cargo",
    heldOut: true,
    title: "Género de un cargo («Captain Reyes … her»)",
    source: "Captain Reyes checked her rifle twice before she gave the order.",
    checks: [
      { label: "Femenino", must: "\\bla capitana?\\b|capitana" },
      { label: "No masculino", mustNot: "\\bel capitán(?!\\p{L})" },
    ],
  },
  {
    id: "genero-estereotipo",
    heldOut: true,
    title: "Género contra el estereotipo («The nurse … his»)",
    source: "The nurse adjusted his glasses and read the chart again.",
    checks: [
      { label: "Masculino", must: "\\bel enfermero\\b|enfermero" },
      { label: "No femenino", mustNot: "\\bla enfermera\\b" },
    ],
  },
  {
    id: "intensidad-2",
    heldOut: true,
    title: "Intensidad («Shut the fuck up»)",
    source: "“Shut the fuck up,” Kade snapped.",
    checks: [
      {
        label: "Mantiene una expresión malsonante",
        must: "joder|carajo|mierda|puta|coño|maldit|chingad|verga|cabr",
      },
    ],
  },
  {
    id: "registro-2",
    heldOut: true,
    title: "Ustedes en una orden («Sit down, all of you»)",
    source: "“Sit down, all of you,” the old woman said.",
    checks: [
      { label: "Sin vosotros", mustNot: "sentaos|siéntaos|vosotr|\\bos\\b" },
      { label: "Usa ustedes", must: "siéntense|ustedes|tomen asiento" },
    ],
  },
  {
    id: "cifras-2",
    heldOut: true,
    title: "Cifras y comparación",
    source: "She was twenty-three, and he was nearly twice her age.",
    checks: [
      { label: "Veintitrés", must: "veintitrés|\\b23\\b" },
      { label: "Casi el doble", must: "(casi|cerca del?) (el )?doble|casi (le )?doblaba" },
    ],
  },
  // 0.4.22: la auditoría señaló en una novela de cultivo narración omitida junto al diálogo.
  {
    id: "acotacion-1",
    heldOut: true,
    title: "Narración junto al diálogo (sonrisa antes de hablar)",
    source: "Li Feng smiled thinly. “More or less.”",
    checks: [
      { label: "Conserva la sonrisa", must: "sonri|sonrisa" },
      { label: "Conserva lo que dice", must: "más o menos|algo así|aproximadamente" },
    ],
  },
  {
    id: "acotacion-2",
    heldOut: true,
    title: "Narración junto al diálogo (gesto y réplica)",
    source: "She just nodded. “Then name your price.”",
    checks: [
      { label: "Conserva el gesto", must: "asent|asinti|asient|cabeza" },
      { label: "Conserva la réplica", must: "precio" },
    ],
  },
];
