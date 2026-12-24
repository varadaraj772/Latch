// Made-up sample data shared by the three mockups. Seeded, so it is the same on every load.
// Every count shown in a mockup is computed from this file.
(() => {
  let seed = 7;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const hex = (n) =>
    Array.from({ length: n }, () => pick("0123456789abcdef")).join("");
  const clock = (m) =>
    `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

  const NOW = 11 * 60 + 20;
  const apps = [
    {
      id: "ful",
      name: "Fulfilment app",
      url: "https://fulfil.example-store.test/hooks",
      state: "failing",
      since: 9 * 60 + 12,
      alerted: 9 * 60 + 27,
      last: "Answered 500 Internal Server Error",
      detail: 'relation "orders_v2" does not exist',
    },
    {
      id: "rcp",
      name: "Receipts app",
      url: "https://receipts.example-store.test/webhooks/latch",
      state: "hanging",
      since: 10 * 60 + 47,
      alerted: 11 * 60 + 2,
      last: "No answer within 10 s",
      detail: "",
    },
    {
      id: "shop",
      name: "Shop app",
      url: "https://app.example-store.test/webhooks",
      state: "ok",
      since: null,
      last: "Answered 200",
      detail: "",
    },
  ];
  const routes = {
    Stripe: ["ful", "rcp", "shop"],
    Shopify: ["ful", "shop"],
    GitHub: ["shop"],
  };
  const types = {
    Stripe: [
      "checkout.session.completed",
      "checkout.session.completed",
      "payment_intent.succeeded",
      "invoice.payment_failed",
      "charge.refunded",
      "customer.subscription.updated",
    ],
    Shopify: [
      "orders/create",
      "orders/updated",
      "orders/paid",
      "orders/cancelled",
      "fulfillments/create",
    ],
    GitHub: ["push", "push", "deployment_status", "workflow_run"],
  };
  const people = [
    "nadia.hassan",
    "tom.okafor",
    "mei.lin",
    "jon.bell",
    "sofia.marques",
    "arjun.rao",
    "hana.kim",
    "lucas.weber",
    "amara.diallo",
    "noah.fischer",
    "eleni.papadopoulos",
    "maximiliana.von-hohenberg-und-lichtenstein",
    "kofi.mensah",
    "yuki.tanaka",
    "olga.petrova",
    "diego.alvarez",
    "fatima.zahra",
    "liam.oconnor",
    "ines.costa",
    "ravi.shankar",
  ];

  const events = [];
  for (let i = 0; i < 643; i++) {
    const t = 8 * 60 + Math.floor((i / 643) * (NOW - 8 * 60));
    const r = rand();
    const source = r < 0.45 ? "Stripe" : r < 0.88 ? "Shopify" : "GitHub";
    let subject = null;
    if (source === "GitHub")
      subject = {
        kind: "repo",
        label: pick([
          "example-store/shop",
          "example-store/receipts",
          "example-store/infra",
        ]),
      };
    else if (rand() > 0.07) {
      const n = Math.floor(rand() * people.length);
      const guest = rand() < 0.15;
      subject = {
        kind: "customer",
        email: `${people[n]}@example.com`,
        id: guest
          ? null
          : source === "Stripe"
            ? `cus_${"QmZ4kT9pLx".slice(0, 6)}${n}${"abcdefghijklmnopqrst"[n]}`
            : `${7710000 + n * 137}`,
      };
    }
    events.push({
      id: `evt_${hex(12)}`,
      t,
      source,
      type: pick(types[source]),
      subject,
      size: Math.floor(900 + rand() * rand() * 90000),
      deliveries: {},
    });
  }

  // The customer who wrote in: paid, but the order never reached fulfilment.
  const paid = events.find((e) => e.source === "Stripe" && e.t >= 9 * 60 + 31);
  Object.assign(paid, {
    type: "checkout.session.completed",
    subject: {
      kind: "customer",
      email: "priya.nair@example.com",
      id: "cus_QmZ4kR7pn",
    },
    size: 41822,
  });

  for (const e of events) {
    for (const app of routes[e.source]) {
      const a = apps.find((x) => x.id === app);
      e.deliveries[app] =
        a.since !== null && e.t >= a.since ? "waiting" : "delivered";
    }
  }
  // Three events the Shop app keeps rejecting while everything else gets through.
  events
    .filter((e) => e.source === "Shopify" && e.t > 9 * 60 + 40)
    .filter((_, i) => i % 61 === 0)
    .slice(0, 3)
    .forEach((e) => (e.deliveries.shop = "dead"));

  const rows = events.flatMap((e) =>
    Object.entries(e.deliveries).map(([app, status]) => ({ e, app, status })),
  );
  const subjectKey = (e) =>
    e.subject?.kind === "customer"
      ? `${e.source}|${e.subject.id ?? e.subject.email}`
      : null;

  function affected(list) {
    const records = new Map();
    const repos = new Set();
    const unnamed = new Set();
    for (const row of list) {
      const key = subjectKey(row.e);
      if (key) {
        const r = records.get(key) ?? {
          source: row.e.source,
          id: row.e.subject.id,
          email: row.e.subject.email,
          count: 0,
          first: row.e.t,
          latest: row.e,
          apps: new Set(),
        };
        r.count++;
        r.apps.add(row.app);
        r.latest = row.e;
        records.set(key, r);
      } else if (row.e.subject?.kind === "repo") repos.add(row.e.subject.label);
      else unnamed.add(row.e.id);
    }
    const all = [...records.values()].sort((a, b) => a.first - b.first);
    const by = (s) => all.filter((r) => r.source === s).length;
    return {
      records: all,
      stripe: by("Stripe"),
      shopify: by("Shopify"),
      unidentified: unnamed.size,
      repos: [...repos],
    };
  }

  const of = (app, status) =>
    rows.filter((r) => r.app === app && r.status === status);
  const problems = [
    {
      id: "ful",
      kind: "down",
      app: apps[0],
      title: "Fulfilment app is failing",
      rows: of("ful", "waiting"),
      verb: "held",
    },
    {
      id: "rcp",
      kind: "down",
      app: apps[1],
      title: "Receipts app is not answering",
      rows: of("rcp", "waiting"),
      verb: "held",
    },
    {
      id: "shop",
      kind: "dead",
      app: apps[2],
      title: "Shop app rejects 3 events",
      rows: of("shop", "dead"),
      verb: "stopped retrying",
    },
  ].map((p) => ({ ...p, affected: affected(p.rows) }));

  const lineItems = Array.from({ length: 24 }, (_, i) => ({
    id: `li_${hex(14)}`,
    description:
      pick([
        "Hand-thrown stoneware mug, moss glaze, 350 ml",
        "Linen apron, undyed, one size",
        "Beeswax candle set of three",
        "Oak serving board with juice groove, large",
      ]) + ` (variant ${i + 1})`,
    quantity: 1 + (i % 3),
    amount_total: 1800 + i * 215,
    currency: "eur",
  }));
  const payload = {
    id: paid.id,
    object: "event",
    api_version: "2026-09-30",
    created: 1798104660,
    type: paid.type,
    livemode: false,
    data: {
      object: {
        id: `cs_test_${hex(40)}`,
        object: "checkout.session",
        amount_total: 18640,
        currency: "eur",
        customer: "cus_QmZ4kR7pn",
        customer_email: "priya.nair@example.com",
        payment_status: "paid",
        metadata: {
          order_ref: "ES-10482",
          gift_note:
            "Happy birthday Dad! Sorry it's late, the post here is slow. Love from all of us in Lisbon.",
        },
        shipping_details: {
          name: "Priya Nair",
          address: {
            line1: "14 Harbour Row",
            line2: "Flat 3",
            city: "Bristol",
            postal_code: "BS1 5TY",
            country: "GB",
          },
        },
        line_items: { object: "list", data: lineItems },
      },
    },
  };

  const attempts = [
    {
      app: "shop",
      n: 1,
      t: paid.t,
      result: "200 OK",
      ms: 84,
      ok: true,
      body: '{"ok":true}',
    },
    {
      app: "rcp",
      n: 1,
      t: paid.t,
      result: "200 OK",
      ms: 212,
      ok: true,
      body: '{"queued":"receipt"}',
    },
    {
      app: "ful",
      n: 1,
      t: paid.t,
      result: "500",
      ms: 143,
      ok: false,
      body: '{"error":"relation \\"orders_v2\\" does not exist"}',
    },
    {
      app: "ful",
      n: 2,
      t: paid.t + 48,
      result: "500",
      ms: 131,
      ok: false,
      body: '{"error":"relation \\"orders_v2\\" does not exist"}',
      probe: true,
    },
  ];

  window.LATCH = {
    NOW,
    clock,
    apps,
    events,
    rows,
    problems,
    affected,
    paid,
    payload,
    attempts,
    sources: ["Stripe", "Shopify", "GitHub"].map((name) => ({
      name,
      last: events.filter((e) => e.source === name).at(-1).t,
    })),
    size: (b) => (b < 1000 ? `${b} B` : `${(b / 1000).toFixed(1)} KB`),
    who: (e) => e.subject?.email ?? e.subject?.label ?? "Unidentified",
    records: (a) =>
      [
        a.stripe && `${a.stripe} Stripe customer records`,
        a.shopify && `${a.shopify} Shopify customer records`,
        a.unidentified &&
          `${a.unidentified} events with no customer identified`,
      ]
        .filter(Boolean)
        .join(", "),
  };
})();
