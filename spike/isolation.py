"""Sends 30 healthy + 6 hanging deliveries through each variant and records timings."""
import json, pathlib, statistics, sys, time, urllib.request

BASE = "https://latch-spike.varadaraj277-3b3.workers.dev"
HERE = pathlib.Path(__file__).parent
TOKEN = (HERE / "main/.dev.vars").read_text().split("SPIKE_TOKEN=")[1].strip()
VARIANTS = ["base", "one", "slow-cold", "slow-warm", "do"]
KINDS = (["hang"] + ["ok"] * 5) * 6

def call(path, body=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body else None,
        headers={"authorization": f"Bearer {TOKEN}", "user-agent": "latch-spike"})
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.load(res)

def run(variant):
    run_id = call("/run", {"via": variant, "kinds": KINDS})["run"]
    deadline = time.time() + 180
    while True:
        time.sleep(5)
        rows = call(f"/results?run={run_id}")
        done = [r for r in rows if r["outcome"]]
        if len(done) == len(KINDS) or time.time() > deadline:
            return run_id, done

def pct(values, q):
    return sorted(values)[max(0, int(len(values) * q + 0.999) - 1)]

out = []
rounds = int(sys.argv[1])
for n in range(1, rounds + 1):
    for variant in VARIANTS:
        run_id, done = run(variant)
        ok = [r["total_ms"] for r in done if r["kind"] == "ok"]
        hang = [r["total_ms"] for r in done if r["kind"] == "hang"]
        row = {"round": n, "variant": variant, "run": run_id, "ok_done": len(ok), "hang_done": len(hang),
               "ok_median": statistics.median(ok), "ok_p95": pct(ok, .95), "ok_max": max(ok),
               "ok_within_5s": sum(v <= 5000 for v in ok), "all_done_ms": max(ok + hang),
               "unexpected": sorted({r["outcome"] for r in done} - {"succeeded", "timeout"}),
               "results": done}
        out.append(row)
        print({k: v for k, v in row.items() if k != "results"}, flush=True)
        (HERE / "isolation-results.json").write_text(json.dumps(out))
