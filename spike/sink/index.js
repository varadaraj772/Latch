// Throwaway receiver: behaviour is chosen by path.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DELAYS = { "/ok": 0, "/fail": 0, "/slow": 4000, "/hang": 15000 };

export default {
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (!(path in DELAYS)) return new Response("not found", { status: 404 });
    const id = req.headers.get("webhook-id");
    console.log("sink received", path, id);
    await sleep(DELAYS[path]);
    return Response.json(
      { sink: "latch-spike-sink", path, webhookId: id, waitedMs: DELAYS[path] },
      { status: path === "/fail" ? 500 : 200 },
    );
  },
};
