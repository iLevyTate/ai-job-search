(() => {
  const buttons = document.querySelectorAll("[data-text-size]");
  let larger = false;
  try {
    larger = localStorage.getItem("desk-larger-text") === "true";
  } catch {
    // The control still works for this window if storage is unavailable.
  }

  function paint() {
    document.documentElement.classList.toggle("larger-text", larger);
    for (const button of buttons) button.setAttribute("aria-pressed", String(larger));
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      larger = !larger;
      paint();
      try {
        localStorage.setItem("desk-larger-text", String(larger));
      } catch {
        // Keep the new size for this window.
      }
    });
  }
  paint();
})();
