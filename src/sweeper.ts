/** Recovers work whose wake-up or alarm was lost. D1 says what is due. */
import type { Env } from "./env";
import { wake } from "./wake";

export async function sweep(env: Env, now = Date.now()): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT d.destination_id AS id FROM deliveries d
     JOIN destinations x ON x.id = d.destination_id
     WHERE x.paused = 0 AND (
       (d.status = 'pending' AND d.next_attempt_at <= ?1) OR
       (d.status = 'in_flight' AND d.lease_expires_at <= ?1))`,
  )
    .bind(now)
    .all<{ id: string }>();
  const ids = results.map((row) => row.id);
  await wake(env, ids);
  return ids;
}
