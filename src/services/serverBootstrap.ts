import { initAuth } from "../config/auth.js";
import { connectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import { bootstrapAdmin } from "./adminBootstrap.js";

let readyPromise: Promise<void> | null = null;

/**
 * Lazily connects MongoDB, initializes Better Auth, and verifies the bootstrap
 * admin once per runtime instance, resetting on failure so later requests retry.
 */
export async function ensureServerReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const { client, db } = await connectDatabase(env.MONGODB_URI);
      initAuth(db, client);
      await bootstrapAdmin();
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }

  return readyPromise;
}
