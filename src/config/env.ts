import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const isTestEnv = process.env.NODE_ENV === "test";
const isProdEnv = process.env.NODE_ENV === "production";

const optionalIntEnv = (min: number, max: number, fallback: number) =>
  z.preprocess(
    (v) =>
      v === undefined || (typeof v === "string" && v.trim() === "")
        ? undefined
        : v,
    z.coerce.number().int().min(min).max(max).default(fallback)
  );

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  CLIENT_URL: z
    .string()
    .trim()
    .url()
    .default("http://localhost:3000"),
  TRUSTED_ORIGINS: z
    .string()
    .trim()
    .optional()
    .default("")
    .refine(
      (value) =>
        value
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean)
          .every((origin) => {
            try {
              new URL(origin);
              return true;
            } catch {
              return false;
            }
          }),
      "TRUSTED_ORIGINS must be a comma-separated list of valid URLs"
    ),
  MONGODB_URI: isTestEnv
    ? z.string().optional().default("")
    : z.string().trim().min(1, "MONGODB_URI is required"),
  MONGODB_USE_TRANSACTIONS: z
    .string()
    .optional()
    .transform((v) => {
      if (v === "true") return true;
      if (v === "false") return false;
      return !isTestEnv;
    }),
  BETTER_AUTH_SECRET: isTestEnv
    ? z
        .string()
        .optional()
        .default("caterpro-test-secret-key-minimum-32-chars")
    : z
        .string()
        .trim()
        .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
  BETTER_AUTH_URL: z
    .string()
    .trim()
    .url()
    .default("http://localhost:5000"),
  AUTH_COOKIE_SAME_SITE: z
    .enum(["lax", "strict", "none"])
    .optional()
    .default("none"),
  GOOGLE_CLIENT_ID: z.string().trim().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().trim().optional().default(""),
  GEMINI_API_KEY: z.string().trim().optional().default(""),
  GEMINI_MODEL: z
    .string()
    .trim()
    .optional()
    .default("gemini-3.5-flash-lite")
    .transform((v) => v || "gemini-3.5-flash-lite"),
  GEMINI_MAX_OUTPUT_TOKENS: optionalIntEnv(64, 1024, 450),
  GEMINI_RATE_LIMIT_PER_MIN: optionalIntEnv(1, 60, 6),
  GEMINI_RATE_LIMIT_PER_DAY: optionalIntEnv(1, 500, 40),
  SSL_STORE_ID: z.string().trim().optional().default(""),
  SSL_STORE_PASSWORD: z.string().trim().optional().default(""),
  SSL_IS_SANDBOX: z
    .string()
    .optional()
    .default("true")
    .transform((v) => v !== "false"),
  CLOUDINARY_CLOUD_NAME: z.string().trim().optional().default(""),
  CLOUDINARY_API_KEY: z.string().trim().optional().default(""),
  CLOUDINARY_API_SECRET: z.string().trim().optional().default(""),
  ADMIN_EMAIL: z
    .string()
    .trim()
    .email()
    .optional()
    .or(z.literal(""))
    .default(""),
  ADMIN_PASSWORD: z.string().optional().default(""),
  ADMIN_NAME: z
    .string()
    .trim()
    .optional()
    .default("CaterPro Administrator"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const formatted = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("\n");
  console.error(`Invalid environment configuration:\n${formatted}`);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;

const localFrontendOrigins = [
  "http://localhost:3000",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:5173",
];

const productionFrontendOrigin =
  "https://caterpro-client-one.vercel.app";

export const trustedOrigins = Array.from(
  new Set(
    [
      env.CLIENT_URL,
      env.BETTER_AUTH_URL,
      productionFrontendOrigin,
      ...localFrontendOrigins,
      ...env.TRUSTED_ORIGINS.split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    ].map((origin) => origin.replace(/\/+$/, ""))
  )
);

export const authCookieSameSite =
  isProdEnv ? env.AUTH_COOKIE_SAME_SITE : "lax";
