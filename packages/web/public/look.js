/* global document, localStorage, matchMedia */
// Puts the light look on before anything is drawn. The program of the page comes too late for that: the page would
// begin dark and then jump. It is a file of its own because our security rules allow no script inside the page.
// From then on src/tessera/look.ts does it; look.test.ts makes sure that both decide the same.
(() => {
  let choice = null;
  try {
    choice = localStorage.getItem("tessera-look");
  } catch {
    // The browser keeps nothing for this page: then it is dark.
  }
  const isComputerLight = matchMedia("(prefers-color-scheme: light)").matches;
  if (choice !== "light" && !(choice === "computer" && isComputerLight)) return;
  document.documentElement.dataset.look = "light";
  document.querySelector('meta[name="theme-color"]').content = "#e9e6f2"; // ground in light.css
})();
