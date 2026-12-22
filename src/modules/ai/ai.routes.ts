import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { env } from "../../config/env.js";
import { optionalAuth } from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { AppError } from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { BookingModel } from "../bookings/booking.model.js";
import { ManagerProfileModel } from "../managers/manager.model.js";
import { CateringPackageModel } from "../packages/package.model.js";
import {
  aiService,
  classifyGeminiError,
  GEMINI_QUOTA_FALLBACK_MESSAGE,
  type AssistantStructuredOutput,
} from "./ai.service.js";

const router = Router();

const MAX_CATALOG_PACKAGES_FOR_PROMPT = 20;
const MAX_HISTORY_MESSAGES_FOR_PROMPT = 4;
const MAX_HISTORY_CHARS_PER_MESSAGE = 350;
const MAX_HISTORY_TOTAL_CHARS = 1400;
const MAX_RECOMMENDED_PACKAGES = 5;

function aiRateLimitKey(req: Request): string {
  if (req.user?.id) {
    return `user:${req.user.id}`;
  }
  return `ip:${req.ip || req.socket.remoteAddress || "unknown"}`;
}

const aiMinuteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: () => env.GEMINI_RATE_LIMIT_PER_MIN,
  keyGenerator: aiRateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message:
      "You've sent too many CaterPro Assistant messages in the last minute. Please wait a moment and try again, or browse our live packages directly.",
    error: { code: "RATE_LIMIT_EXCEEDED" },
  },
});

const aiDailyLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: () => env.GEMINI_RATE_LIMIT_PER_DAY,
  keyGenerator: aiRateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message:
      "You've reached today's CaterPro Assistant free-tier request limit. Please try again tomorrow, or browse our live catering packages directly.",
    error: { code: "RATE_LIMIT_EXCEEDED" },
  },
});

function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

const aiChatSchema = z.object({
  message: z
    .string()
    .trim()
    .min(2, "Please enter a message for CaterPro Assistant")
    .max(600, "Message must be 600 characters or fewer"),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(600),
      })
    )
    .max(6, "Conversation history is limited to 6 recent messages")
    .optional()
    .default([]),
  preferences: z
    .object({
      eventType: z.string().trim().max(60).optional(),
      guestCount: z.coerce.number().int().positive().max(50000).optional(),
      budgetBdt: z.coerce.number().positive().max(100000000).optional(),
      eventDate: z
        .string()
        .trim()
        .refine(
          (v) => v === "" || isValidIsoCalendarDate(v),
          "Event date must be a valid YYYY-MM-DD date"
        )
        .optional(),
      dietaryNotes: z.string().trim().max(200).optional(),
    })
    .optional(),
});

function extractRequestedDate(
  message: string,
  explicitDate?: string
): Date | null {
  if (explicitDate && isValidIsoCalendarDate(explicitDate)) {
    return new Date(`${explicitDate}T00:00:00Z`);
  }
  const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(message);
  if (isoMatch && isValidIsoCalendarDate(isoMatch[1])) {
    return new Date(`${isoMatch[1]}T00:00:00Z`);
  }
  return null;
}

function truncateText(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function buildCompactTranscript(
  history: { role: "user" | "assistant"; content: string }[]
): string {
  const recent = history.slice(-MAX_HISTORY_MESSAGES_FOR_PROMPT);
  const lines = recent.map(
    (h) =>
      `${h.role === "user" ? "User" : "Assistant"}: ${truncateText(h.content, MAX_HISTORY_CHARS_PER_MESSAGE)}`
  );
  const joined = lines.join("\n");
  if (joined.length <= MAX_HISTORY_TOTAL_CHARS) return joined;
  return joined.slice(joined.length - MAX_HISTORY_TOTAL_CHARS);
}

router.post(
  "/chat",
  // Run optionalAuth first so authenticated requests are rate-limited per user ID.
  optionalAuth,
  aiMinuteLimiter,
  aiDailyLimiter,
  validateRequest({ body: aiChatSchema }),
  asyncHandler(async (req, res) => {
    if (!env.GEMINI_API_KEY) {
      throw new AppError(
        "CaterPro Assistant is currently unavailable because GEMINI_API_KEY is not configured on the server.",
        503,
        "AI_NOT_CONFIGURED"
      );
    }

    const { message, history, preferences } = req.body as z.infer<
      typeof aiChatSchema
    >;

    const activeManagers = await ManagerProfileModel.find({
      approvalStatus: "Approved",
      activeStatus: true,
    })
      .select("_id")
      .lean();

    const activeManagerIds = activeManagers.map((m) => m._id);

    const livePackages = await CateringPackageModel.find({
      publishedStatus: true,
      isArchived: false,
      managerProfile: { $in: activeManagerIds },
    })
      .populate("category", "name slug")
      .populate("managerProfile", "businessName address")
      .sort({ featuredStatus: -1, averageRating: -1, pricePerPerson: 1 })
      .limit(50)
      .lean();

    const queriedDate = extractRequestedDate(message, preferences?.eventDate);
    let busyManagerIdsOnDate = new Set<string>();
    let checkedDateIso: string | null = null;

    if (queriedDate) {
      const start = new Date(queriedDate);
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(queriedDate);
      end.setUTCHours(23, 59, 59, 999);
      checkedDateIso = start.toISOString().slice(0, 10);

      const confirmedOnDate = await BookingModel.find({
        bookingStatus: {
          $in: ["Approved", "Confirmed", "Preparation", "In Progress"],
        },
        eventDate: { $gte: start, $lte: end },
      })
        .select("manager")
        .lean();

      busyManagerIdsOnDate = new Set(
        confirmedOnDate.map((b) => String(b.manager))
      );
    }

    if (livePackages.length === 0) {
      return sendSuccess(
        res,
        {
          reply:
            "There are currently no published catering packages available in the CaterPro catalog. Please check back shortly or contact our concierge team.",
          recommendedPackages: [],
          suggestedQuestions: [],
          checkedDate: checkedDateIso,
        },
        "Assistant response generated"
      );
    }

    // Rank packages when the catalog exceeds the compact prompt cap so Free Tier input tokens stay bounded.
    let catalogSubset = livePackages;
    if (livePackages.length > MAX_CATALOG_PACKAGES_FOR_PROMPT) {
      const keywords = message
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3);
      const guestCount = preferences?.guestCount;
      const budgetBdt = preferences?.budgetBdt;

      catalogSubset = [...livePackages]
        .map((pkg) => {
          const cat = pkg.category as unknown as { name?: string } | null;
          const haystack = `${pkg.packageName} ${cat?.name || ""} ${pkg.includedMenuItems.map((i) => i.name).join(" ")}`.toLowerCase();
          let score = 0;
          for (const kw of keywords) {
            if (haystack.includes(kw)) score += 3;
          }
          if (guestCount && guestCount >= pkg.minimumGuests) score += 2;
          if (budgetBdt && guestCount && pkg.pricePerPerson * guestCount <= budgetBdt) {
            score += 3;
          }
          if (pkg.featuredStatus) score += 1;
          return { pkg, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_CATALOG_PACKAGES_FOR_PROMPT)
        .map((entry) => entry.pkg);
    }

    const packageCatalogForModel = catalogSubset.map((pkg) => {
      const cat = pkg.category as unknown as { name?: string } | null;
      const mgr = pkg.managerProfile as unknown as {
        businessName?: string;
        address?: string;
      } | null;

      return {
        _id: String(pkg._id),
        name: pkg.packageName,
        cat: cat?.name || "Catering",
        vendor: mgr?.businessName || "CaterPro Partner",
        loc: mgr?.address || "Bangladesh",
        priceBDT: pkg.pricePerPerson,
        minGuests: pkg.minimumGuests,
        ...(preferences?.guestCount
          ? {
              estTotalBDT: pkg.pricePerPerson * preferences.guestCount,
              meetsMin: preferences.guestCount >= pkg.minimumGuests,
            }
          : {}),
        ...(checkedDateIso
          ? {
              busyOnDate: busyManagerIdsOnDate.has(String(pkg.manager)),
            }
          : {}),
        rating:
          pkg.reviewCount > 0
            ? `${pkg.averageRating.toFixed(1)} (${pkg.reviewCount})`
            : "unrated",
        menu: pkg.includedMenuItems.map(
          (item) => `${item.name} [${item.foodCategory}]`
        ),
        ...(pkg.additionalInfo
          ? { info: truncateText(pkg.additionalInfo, 100) }
          : {}),
      };
    });

    const systemInstruction = `You are CaterPro Assistant, the catering concierge for CaterPro in Bangladesh.
RULES:
1. Rely ONLY on the LIVE CATALOG JSON below for package names, _id values, BDT prices, minGuests, vendors, ratings, and menu items. NEVER invent packages, prices, discounts, custom quotes, or dishes.
2. Pricing & Policy: Total = priceBDT x guestCount (fixed rate, no advance deposit). Flow: Request -> Manager accepts/rejects -> Preparation -> In Progress -> Completed -> Full SSLCommerz payment -> Review. Customers can cancel Pending requests only.
3. Date Availability: ${
      checkedDateIso
        ? `Checked ${checkedDateIso}. If busyOnDate is true, warn that the caterer already has a confirmed event on ${checkedDateIso}.`
        : "No date was checked. Never claim availability on a specific date; ask for YYYY-MM-DD or explain managers confirm availability."
    }
4. If no package fits guest count or budget, say so honestly and list the closest real options with exact costs.
5. Keep replies concise (under 160 words) and include exact _id strings in recommendedPackageIds (max 5).`;

    const conversationTranscript = buildCompactTranscript(history);
    const compactPrefs = preferences
      ? Object.fromEntries(
          Object.entries(preferences).filter(
            ([, val]) => val !== undefined && val !== ""
          )
        )
      : {};

    const promptInput = `LIVE CATALOG (${packageCatalogForModel.length} of ${livePackages.length} published):
${JSON.stringify(packageCatalogForModel)}
PREFS: ${JSON.stringify(compactPrefs)}
HISTORY:
${conversationTranscript || "None"}
USER: ${message}`;

    let parsedResponse: AssistantStructuredOutput;
    try {
      parsedResponse = await aiService.generateRecommendation({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
        maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
        promptInput,
        systemInstruction,
      });

      if (parsedResponse.usage && env.NODE_ENV !== "test") {
        console.info(
          `[CaterProAI] model=${env.GEMINI_MODEL} in=${parsedResponse.usage.inputTokens ?? "?"} out=${parsedResponse.usage.outputTokens ?? "?"} thought=${parsedResponse.usage.thoughtTokens ?? "?"} total=${parsedResponse.usage.totalTokens ?? "?"}`
        );
      }
    } catch (err) {
      const classified = classifyGeminiError(err, env.GEMINI_API_KEY);
      console.error(
        `[CaterProAIError] model=${env.GEMINI_MODEL} kind=${classified.kind} status=${classified.status ?? "n/a"} reason=${classified.safeReason}`
      );

      if (classified.kind === "QUOTA_EXCEEDED") {
        const retryAfterSeconds = classified.retryAfterSeconds ?? 60;
        res.setHeader("Retry-After", String(retryAfterSeconds));
        throw new AppError(
          GEMINI_QUOTA_FALLBACK_MESSAGE,
          429,
          "AI_QUOTA_EXCEEDED",
          { retryAfterSeconds }
        );
      }

      if (classified.kind === "AUTH_ERROR") {
        throw new AppError(
          "CaterPro Assistant could not authenticate with the AI service. Please contact the administrator.",
          503,
          "AI_AUTH_ERROR"
        );
      }

      if (classified.kind === "MODEL_UNAVAILABLE") {
        throw new AppError(
          "The configured CaterPro Assistant model is unavailable on this API key. Verify GEMINI_MODEL on the server.",
          503,
          "AI_MODEL_UNAVAILABLE"
        );
      }

      if (classified.kind === "TIMEOUT") {
        throw new AppError(
          "CaterPro Assistant took too long to respond. Please try again shortly, or browse our live packages directly.",
          504,
          "AI_TIMEOUT"
        );
      }

      if (classified.kind === "INVALID_RESPONSE") {
        throw new AppError(
          "CaterPro Assistant received an unexpected response format. Please try again.",
          502,
          "AI_INVALID_RESPONSE"
        );
      }

      throw new AppError(
        "CaterPro Assistant could not process your request right now. Please try again shortly.",
        502,
        "AI_PROVIDER_ERROR"
      );
    }

    const packageMap = new Map(catalogSubset.map((p) => [String(p._id), p]));
    const seenIds = new Set<string>();
    const verifiedRecommendedIds: string[] = [];

    if (Array.isArray(parsedResponse.recommendedPackageIds)) {
      for (const id of parsedResponse.recommendedPackageIds) {
        if (packageMap.has(id) && !seenIds.has(id)) {
          seenIds.add(id);
          verifiedRecommendedIds.push(id);
          if (verifiedRecommendedIds.length >= MAX_RECOMMENDED_PACKAGES) break;
        }
      }
    }

    const recommendedPackages = verifiedRecommendedIds.map((id) => {
      const pkg = packageMap.get(id)!;
      return {
        _id: String(pkg._id),
        slug: pkg.slug,
        packageName: pkg.packageName,
        pricePerPerson: pkg.pricePerPerson,
        minimumGuests: pkg.minimumGuests,
        packageImages: pkg.packageImages,
        category: pkg.category,
        managerProfile: pkg.managerProfile,
        averageRating: pkg.averageRating,
        estimatedTotal: preferences?.guestCount
          ? pkg.pricePerPerson * preferences.guestCount
          : null,
      };
    });

    return sendSuccess(
      res,
      {
        reply: parsedResponse.reply,
        recommendedPackages,
        suggestedQuestions: Array.isArray(parsedResponse.suggestedQuestions)
          ? parsedResponse.suggestedQuestions.slice(0, 3)
          : [],
        checkedDate: checkedDateIso,
      },
      "Assistant response generated"
    );
  })
);

export default router;
