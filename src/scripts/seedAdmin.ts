import { initAuth } from "../config/auth.js";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import { bootstrapAdmin } from "../services/adminBootstrap.js";

async function run() {
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) {
    console.error(
      "Set ADMIN_EMAIL and ADMIN_PASSWORD in your environment before running seed:admin."
    );
    process.exit(1);
  }
  const { client, db } = await connectDatabase(env.MONGODB_URI);
  initAuth(db, client);
  await bootstrapAdmin();
  await disconnectDatabase();
}

run().catch((err) => {
  console.error("Admin bootstrap failed:", err);
  process.exit(1);
});
