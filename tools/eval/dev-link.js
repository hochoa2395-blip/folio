// Solo se incluye en la versión de desarrollo (npm run build la añade a popup.html).
// Añade al popup un botón que abre la evaluación de calidad.
const button = document.createElement("button");
button.className = "wide";
button.textContent = "Evaluación de calidad (desarrollo)";
button.onclick = async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL("tools/eval/eval.html") });
  window.close();
};
document.querySelector("section")?.append(button);
