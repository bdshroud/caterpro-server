import { toNodeHandler } from "better-auth/node";
import cors from "cors";
import express from "express";
import * as rateLimitModule from "express-rate-limit";
import * as helmetModule from "helmet";
import morgan from "morgan";
import { getAuth } from "./config/auth.js";
import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import apiRoutes from "./routes/index.js";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);

  app.use(
    helmetModule.default({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  app.use(
    cors({
      origin: [env.CLIENT_URL],
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );

  if (env.NODE_ENV !== "test") {
    app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));
  }

  // Better Auth catch-all MUST be mounted before express.json()
  app.all("/api/auth/*splat", (req, res) => {
    return toNodeHandler(getAuth())(req, res);
  });

  if (env.NODE_ENV !== "test") {
    app.use(
      "/api",
      rateLimitModule.default({
        windowMs: 15 * 60 * 1000,
        max: 400,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          success: false,
          message: "Too many requests. Please slow down and try again.",
          error: { code: "RATE_LIMIT_EXCEEDED" },
        },
      })
    );
  }

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  app.get("/health", (_req, res) => {
    res.json({
      success: true,
      message: "CaterPro API is healthy",
      data: {
        status: "ok",
        environment: env.NODE_ENV,
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.use("/api", apiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
