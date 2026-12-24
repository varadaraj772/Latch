import type { Destination } from "./destination";

export interface Env {
  DB: D1Database;
  DEST: DurableObjectNamespace<Destination>;
  SINK_URL: string;
  REQUEST_TIMEOUT_MS: string;
  /** Source signing secrets are looked up by the name stored on the source. */
  [secretName: string]: unknown;
}
