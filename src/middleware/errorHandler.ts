import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { AppError } from "../utils/errors.js";
import { sendError } from "../utils/response.js";

export function notFoundHandler(req: Request, res: Response) {
  return sendError(
    res,
    `Route not found: ${req.method} ${req.originalUrl}`,
    404,
    "ROUTE_NOT_FOUND"
  );
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof AppError) {
    return sendError(res, err.message, err.statusCode, err.code, err.details);
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      field: issue.path.join(".") || "root",
      message: issue.message,
    }));
    return sendError(res, "Validation failed", 400, "VALIDATION_ERROR", details);
  }

  if (err instanceof mongoose.Error.CastError) {
    return sendError(res, "Invalid resource identifier", 400, "INVALID_ID");
  }

  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    return sendError(res, "Database validation failed", 400, "VALIDATION_ERROR", details);
  }

  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: number }).code === 11000
  ) {
    const keyPattern = (err as { keyPattern?: Record<string, unknown> }).keyPattern;
    const duplicateField = keyPattern ? Object.keys(keyPattern)[0] : "field";
    return sendError(
      res,
      `Duplicate value for ${duplicateField}`,
      409,
      "DUPLICATE_KEY"
    );
  }

  if (err instanceof Error && err.name === "MulterError") {
    return sendError(res, err.message, 400, "UPLOAD_ERROR");
  }

  console.error("[UnhandledError]", err);
  return sendError(res, "Internal server error", 500, "INTERNAL_ERROR");
}
