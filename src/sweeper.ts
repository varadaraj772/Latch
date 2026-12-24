/** Recovers work whose wake-up or alarm was lost. D1 says what is due. */
import type { Env } from "./env";
import { reconcile } from "./incidents";
import { wake } from "./wake";

export async function sweep(env: Env, now = Date.now()): Promise<string[]> {
  // EXISTS stops at the first matching row, so thousands of held deliveries cost one read.
  const { results } = await env.DB.prepare(
    `SELECT x.id FROM destinations x WHERE x.paused = 0 AND (
       ((x.probe_at IS NULL OR x.probe_at <= ?1) AND EXISTS (
          SELECT 1 FROM deliveries WHERE destination_id = x.id AND status = 'pending' AND next_attempt_at <= ?1))
       OR EXISTS (
          SELECT 1 FROM deliveries WHERE destination_id = x.id AND status = 'in_flight' AND lease_expires_at <= ?1))`,
  )
    .bind(now)
    .all<{ id: string }>();
  const ids = results.map((row) => row.id);
  await wake(env, ids);
  await reconcile(env, null, now);
  return ids;
}
