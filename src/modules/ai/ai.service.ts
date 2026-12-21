import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_GEMINI_MAX_OUTPUT_TOKENS = 450;
export const GEMINI_TIMEOUT_MS = 20_000;

export const GEMINI_QUOTA_FALLBACK_MESSAGE =
  "CaterPro Assistant has reached its free-tier usage limit for now. Please wait a minute and try again, or browse our live catering packages directly.";

export const assistantJsonSchema = {
  type: "object",
  properties: {
    reply: {
      type: "string",
      description:
        "Concise, helpful catering recommendation referencing ONLY real packages, prices (BDT), minimum guests, and menu items from the provided database catalog. Keep under 160 words.",
    },
    recommendedPackageIds: {
      type: "array",
      items: { type: "string" },
      description:
        "Array of exact _id strings from the provided catalog that match the user request (max 5). Empty array if no package fits.",
    },
    suggestedQuestions: {
      type: "array",
      items: { type: "string" },
      description: "2 to 3 concise follow-up questions under 12 words each.",
    },
  },
  required: ["reply", "recommendedPackageIds", "suggestedQuestions"],
};

export const assistantOutputSchema = z.object({
  reply: z.string().trim().min(1).max(2000),
  recommendedPackageIds: z.array(z.string().trim().min(1)).max(10).default([]),
  suggestedQuestions: z
    .array(z.string().trim().min(1).max(160))
    .max(6)
    .default([]),
});

export interface AssistantUsageStats {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface AssistantStructuredOutput {
  reply: string;
  recommendedPackageIds: string[];
  suggestedQuestions: string[];
  usage?: AssistantUsageStats;
}

export type GeminiErrorKind =
  | "QUOTA_EXCEEDED"
  | "AUTH_ERROR"
  | "MODEL_UNAVAILABLE"
  | "TIMEOUT"
  | "INVALID_RESPONSE"
  | "PROVIDER_ERROR";

export interface ClassifiedGeminiError {
  kind: GeminiErrorKind;
  status?: number;
  retryAfterSeconds?: number;
  safeReason: string;
}

export class GeminiInvalidResponseError extends Error {
  constructor(message = "Gemini returned malformed JSON output") {
    super(message);
    this.name = "GeminiInvalidResponseError";
  }
}

function getHeaderValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  if ("get" in headers && typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const lower = name.toLowerCase();
  for (const [key, val] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === lower && typeof val === "string") {
      return val;
    }
  }
  return null;
}

function parseRetryAfterSeconds(
  headers: unknown,
  rawText: string
): number | undefined {
  const headerVal = getHeaderValue(headers, "retry-after");
  if (headerVal) {
    const asNumber = Number(headerVal);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return Math.min(3600, Math.max(5, Math.ceil(asNumber)));
    }
    const asDate = Date.parse(headerVal);
    if (!Number.isNaN(asDate)) {
      const diffSec = Math.ceil((asDate - Date.now()) / 1000);
      if (diffSec > 0) return Math.min(3600, Math.max(5, diffSec));
    }
  }

  const delayMatch =
    /retry(?:\s*in|delay)["']?\s*[:=]?\s*["']?(\d+(?:\.\d+)?)\s*s/i.exec(
      rawText
    );
  if (delayMatch) {
    const parsed = Math.ceil(Number(delayMatch[1]));
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(3600, Math.max(5, parsed));
    }
  }

  return undefined;
}

function sanitizeLogReason(text: string, secret?: string): string {
  let clean = text;
  if (secret && secret.length >= 8) {
    clean = clean.split(secret).join("[REDACTED]");
  }
  return clean.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]").slice(0, 240);
}

export function classifyGeminiError(
  err: unknown,
  apiKey?: string
): ClassifiedGeminiError {
  if (err instanceof GeminiInvalidResponseError) {
    return {
      kind: "INVALID_RESPONSE",
      safeReason: sanitizeLogReason(err.message, apiKey),
    };
  }

  const errObj =
    typeof err === "object" && err !== null
      ? (err as {
          status?: unknown;
          statusCode?: unknown;
          name?: unknown;
          message?: unknown;
          body?: unknown;
          error?: unknown;
          headers?: unknown;
        })
      : {};

  const statusRaw = errObj.status ?? errObj.statusCode;
  const status = typeof statusRaw === "number" ? statusRaw : undefined;
  const name = typeof errObj.name === "string" ? errObj.name : "";
  const message =
    err instanceof Error
      ? err.message
      : typeof errObj.message === "string"
        ? errObj.message
        : String(err);
  const bodyStr = typeof errObj.body === "string" ? errObj.body : "";
  const nestedErrorStr =
    typeof errObj.error === "object" && errObj.error !== null
      ? (() => {
          try {
            return JSON.stringify(errObj.error);
          } catch {
            return "";
          }
        })()
      : typeof errObj.error === "string"
        ? errObj.error
        : "";

  const combined = `${name} ${message} ${bodyStr} ${nestedErrorStr}`;
  const lower = combined.toLowerCase();
  const safeReason = sanitizeLogReason(message || bodyStr || name, apiKey);

  if (
    status === 429 ||
    /resource_exhausted|quota|rate[\s_-]?limit|too many requests|requests per (?:minute|day)|tokens per minute/i.test(
      combined
    )
  ) {
    return {
      kind: "QUOTA_EXCEEDED",
      status: status ?? 429,
      retryAfterSeconds: parseRetryAfterSeconds(errObj.headers, combined),
      safeReason,
    };
  }

  if (
    name === "AbortError" ||
    name === "APIConnectionTimeoutError" ||
    lower.includes("timed out") ||
    lower.includes("timeout")
  ) {
    return {
      kind: "TIMEOUT",
      status,
      safeReason,
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    /api_key_invalid|api key not valid|permission_denied|unauthorized/i.test(
      combined
    )
  ) {
    return {
      kind: "AUTH_ERROR",
      status,
      safeReason,
    };
  }

  if (
    status === 404 ||
    (/model/i.test(combined) &&
      /not found|is not supported|unavailable|does not exist/i.test(combined))
  ) {
    return {
      kind: "MODEL_UNAVAILABLE",
      status,
      safeReason,
    };
  }

  return {
    kind: "PROVIDER_ERROR",
    status,
    safeReason,
  };
}

function parseAssistantJson(rawText: string): AssistantStructuredOutput {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new GeminiInvalidResponseError("Gemini returned an empty response");
  }

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(unfenced);
  } catch {
    throw new GeminiInvalidResponseError(
      "Gemini returned non-JSON or truncated output"
    );
  }

  const validated = assistantOutputSchema.safeParse(parsed);
  if (!validated.success) {
    throw new GeminiInvalidResponseError(
      "Gemini output did not match the expected assistant schema"
    );
  }

  return validated.data;
}

export const aiService = {
  async generateRecommendation(params: {
    apiKey: string;
    model?: string;
    maxOutputTokens?: number;
    promptInput: string;
    systemInstruction: string;
  }): Promise<AssistantStructuredOutput> {
    const selectedModel = (params.model || DEFAULT_GEMINI_MODEL).trim();
    const maxOutputTokens =
      params.maxOutputTokens && params.maxOutputTokens > 0
        ? params.maxOutputTokens
        : DEFAULT_GEMINI_MAX_OUTPUT_TOKENS;

    // Strict single-model call: never auto-switch to paid models or enable billing.
    const aiClient = new GoogleGenAI({ apiKey: params.apiKey });

    const interaction = await aiClient.interactions.create(
      {
        model: selectedModel,
        input: params.promptInput,
        system_instruction: params.systemInstruction,
        store: false,
        generation_config: {
          max_output_tokens: maxOutputTokens,
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: assistantJsonSchema,
        },
      },
      {
        timeout_ms: GEMINI_TIMEOUT_MS,
        // Disable automatic retries so HTTP 429 fails fast instead of burning Free Tier quota.
        retries: { strategy: "none" },
      }
    );

    const parsed = parseAssistantJson(interaction.output_text || "");
    const usageObj = interaction.usage as
      | {
          total_input_tokens?: number;
          total_output_tokens?: number;
          total_thought_tokens?: number;
          total_tokens?: number;
        }
      | undefined;

    return {
      ...parsed,
      usage: usageObj
        ? {
            inputTokens: usageObj.total_input_tokens,
            outputTokens: usageObj.total_output_tokens,
            thoughtTokens: usageObj.total_thought_tokens,
            totalTokens: usageObj.total_tokens,
          }
        : undefined,
    };
  },
};
