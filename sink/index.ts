// The "receiving app" used by the playground. The caller picks its behaviour.
const DELAY_MS: Record<string, number> = {
  ok: 0,
  fail: 0,
  slow: 4_000,
  hang: 30_000,
};

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const mode = url.searchParams.get("mode") ?? "ok";
    if (
      request.method !== "POST" ||
      url.pathname !== "/receive" ||
      !(mode in DELAY_MS)
    ) {
      return new Response("not found", { status: 404 });
    }
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS[mode]));
    return Response.json(
      { received: request.headers.get("webhook-id"), mode },
      { status: mode === "fail" ? 500 : 200 },
    );
  },
};
