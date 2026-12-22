declare module "helmet" {
  type HelmetOptions = {
    crossOriginResourcePolicy?: {
      policy?: "same-origin" | "same-site" | "cross-origin";
    };
  };

  const helmet: (
    options?: Readonly<HelmetOptions>
  ) => import("express").RequestHandler;

  export default helmet;
}

declare module "express-rate-limit" {
  type RateLimitOptions = {
    windowMs: number;
    max: number | (() => number);
    keyGenerator?: (request: import("express").Request) => string;
    standardHeaders?: boolean;
    legacyHeaders?: boolean;
    message?: unknown;
  };

  const rateLimit: (
    options?: Partial<RateLimitOptions>
  ) => import("express").RequestHandler;

  export default rateLimit;
}
