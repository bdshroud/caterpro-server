import { toNodeHandler } from "better-auth/node";
import cors from "cors";
import express, { type RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import morgan from "morgan";
import { getAuth } from "./config/auth.js";
import { env, trustedOrigins } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import apiRoutes from "./routes/index.js";
import { ensureServerReady } from "./services/serverBootstrap.js";

export interface CreateAppOptions {
  ensureReady?: () => Promise<void>;
}

export function createApp(options?: CreateAppOptions) {
  const app = express();

  app.set("trust proxy", 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  app.use(
    cors({
      origin(origin, callback) {
        callback(null, !origin || trustedOrigins.includes(origin));
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Cookie",
        "X-Requested-With",
        "Accept",
      ],
    })
  );

  if (env.NODE_ENV !== "test") {
    app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));
  }

  if (options?.ensureReady) {
    const ensureReady = options.ensureReady;
    const readyMiddleware: RequestHandler = (_req, _res, next) => {
      void ensureReady().then(() => next(), next);
    };
    app.use("/api", readyMiddleware);
  }

  // Better Auth catch-all MUST be mounted before express.json()
  app.all("/api/auth/*splat", (req, res) => {
    return toNodeHandler(getAuth())(req, res);
  });

  if (env.NODE_ENV !== "test") {
    app.use(
      "/api",
      rateLimit({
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

  app.get("/", (_req, res) => {
    res.json({
      success: true,
      message: "CaterPro API is running",
      data: {
        status: "ok",
        environment: env.NODE_ENV,
        health: "/health",
      },
    });
  });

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

const app = createApp(
  env.NODE_ENV === "test" ? undefined : { ensureReady: ensureServerReady }
);

export default app;
