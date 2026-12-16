import { createApp } from "./app.js";
import { initAuth } from "./config/auth.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { env } from "./config/env.js";
import { bootstrapAdmin } from "./services/adminBootstrap.js";

async function startServer() {
  const { client, db } = await connectDatabase(env.MONGODB_URI);
  initAuth(db, client);
  await bootstrapAdmin();

  const app = createApp();

  const server = app.listen(env.PORT, () => {
    console.info(
      `[CaterPro Server] Running on port ${env.PORT} (${env.NODE_ENV})`
    );
  });

  const shutdown = async (signal: string) => {
    console.info(`[CaterPro Server] ${signal} received. Shutting down...`);
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

startServer().catch((err) => {
  console.error("[CaterPro Server] Fatal startup error:", err);
  process.exit(1);
});
