// Behaviour shared by the mockups: view switching and the replay confirmation.
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const view = () => location.hash.slice(1).split("/")[0] || "home";
const arg = () => location.hash.split("/")[1];

function start(render) {
  const draw = () => {
    render(view(), arg());
    document
      .querySelectorAll("[data-nav]")
      .forEach((a) =>
        a.toggleAttribute("aria-current", a.dataset.nav === view()),
      );
  };
  addEventListener("hashchange", () => {
    draw();
    scrollTo(0, 0);
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-replay]")) $("#confirm").showModal();
    if (event.target.closest("[data-close]")) $("#confirm").close();
  });
  const dead = LATCH.problems.find((p) => p.kind === "dead");
  document.body.insertAdjacentHTML(
    "beforeend",
    `
    <dialog id="confirm" aria-labelledby="confirm-title">
      <h2 id="confirm-title">Replay ${dead.rows.length} deliveries to ${dead.app.name}?</h2>
      <p>Each is sent again as a new delivery. The failed history stays.</p>
      <p>These events are from ${LATCH.clock(dead.rows[0].e.t)} to ${LATCH.clock(dead.rows.at(-1).e.t)} and may arrive after newer ones. ${dead.app.name} should check the order's current state before changing it.</p>
      <div class="choices"><button data-close class="quiet">Cancel</button><button data-close class="primary">Replay ${dead.rows.length}</button></div>
    </dialog>
    <div class="mocknote">Mockup with made-up data · <a href="index.html">all directions</a></div>`,
  );
  draw();
}
