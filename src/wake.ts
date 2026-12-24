import type { Env } from "./env";

export async function wake(env: Env, destinationIds: string[]): Promise<void> {
  const results = await Promise.allSettled(
    destinationIds.map((id) => env.DEST.get(env.DEST.idFromName(id)).wake(id)),
  );
  for (const result of results) {
    if (result.status === "rejected")
      console.error("Could not wake a destination", result.reason);
  }
}
