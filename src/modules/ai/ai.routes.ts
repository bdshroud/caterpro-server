import { Router } from "express";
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
import { aiService, type AssistantStructuredOutput } from "./ai.service.js";

const router = Router();

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message:
      "Too many CaterPro Assistant requests. Please wait a minute and try again.",
    error: { code: "RATE_LIMIT_EXCEEDED" },
  },
});

const aiChatSchema = z.object({
  message: z
    .string()
    .trim()
    .min(2, "Please enter a message for CaterPro Assistant")
    .max(1200, "Message is too long"),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().max(1500),
      })
    )
    .max(10)
    .optional()
    .default([]),
  preferences: z
    .object({
      eventType: z.string().trim().max(80).optional(),
      guestCount: z.coerce.number().int().positive().max(50000).optional(),
      budgetBdt: z.coerce.number().positive().max(100000000).optional(),
      eventDate: z.string().trim().max(40).optional(),
      dietaryNotes: z.string().trim().max(300).optional(),
    })
    .optional(),
});

function extractRequestedDate(
  message: string,
  explicitDate?: string
): Date | null {
  if (explicitDate && !Number.isNaN(Date.parse(explicitDate))) {
    return new Date(explicitDate);
  }
  const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(message);
  if (isoMatch && !Number.isNaN(Date.parse(isoMatch[1]))) {
    return new Date(isoMatch[1]);
  }
  return null;
}

router.post(
  "/chat",
  aiLimiter,
  optionalAuth,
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
      .select("_id user businessName address")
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
        bookingStatus: { $in: ["Confirmed", "Preparation", "In Progress"] },
        eventDate: { $gte: start, $lte: end },
      })
        .select("manager")
        .lean();

      busyManagerIdsOnDate = new Set(
        confirmedOnDate.map((b) => String(b.manager))
      );
    }

    const packageCatalogForModel = livePackages.map((pkg) => {
      const cat = pkg.category as unknown as { name?: string } | null;
      const mgr = pkg.managerProfile as unknown as {
        businessName?: string;
        address?: string;
      } | null;

      return {
        _id: String(pkg._id),
        packageName: pkg.packageName,
        category: cat?.name || "Catering",
        businessName: mgr?.businessName || "CaterPro Partner",
        location: mgr?.address || "Bangladesh",
        pricePerPersonBDT: pkg.pricePerPerson,
        minimumGuests: pkg.minimumGuests,
        ...(preferences?.guestCount
          ? {
              estimatedTotalBDT: pkg.pricePerPerson * preferences.guestCount,
              meetsMinimumGuests: preferences.guestCount >= pkg.minimumGuests,
            }
          : {}),
        ...(checkedDateIso
          ? {
              hasConfirmedBookingOnCheckedDate: busyManagerIdsOnDate.has(
                String(pkg.manager)
              ),
            }
          : {}),
        averageRating: pkg.averageRating,
        menuItems: pkg.includedMenuItems.map((item) => ({
          name: item.name,
          foodCategory: item.foodCategory,
          description: item.description,
        })),
        additionalInfo: pkg.additionalInfo || "",
      };
    });

    const systemInstruction = `You are CaterPro Assistant, the official AI culinary concierge for CaterPro — a Bangladeshi catering service management platform.

STRICT GROUNDING & HONESTY RULES:
1. You MUST base all package names, prices (BDT), minimum guests, caterer names, and menu items EXCLUSIVELY on the LIVE DATABASE CATALOG provided below.
2. NEVER invent package names, prices, discounts, custom per-booking negotiations, or menu items that are not explicitly listed in the catalog.
3. Booking & Payment Policy on CaterPro:
   - Total Amount = Package Price Per Person x Guest Count (fixed pricing, no advance payment, no price negotiation).
   - Workflow: Customer submits booking request -> Manager accepts/rejects -> Preparation -> In Progress -> Completed -> Customer pays FULL amount online via SSLCommerz -> Customer can leave a review.
   - Customers can cancel Pending requests only.
4. Date Availability Rule:
   - ${
     checkedDateIso
       ? `Availability check was performed for ${checkedDateIso}. If 'hasConfirmedBookingOnCheckedDate' is true, note that the caterer already has a confirmed event on ${checkedDateIso}.`
       : "No verified date availability check was performed. NEVER claim a package is available on a specific date; explain that availability is confirmed once the manager accepts the request (or ask the user to provide an exact YYYY-MM-DD date)."
   }
5. If NO package in the catalog fits the user's guest count or budget, state clearly and honestly that no exact match currently exists in the catalog, show the closest real options with exact costs if helpful, and suggest adjusting guest count or budget.`;

    const conversationTranscript = history
      .map((h) => `${h.role === "user" ? "User" : "Assistant"}: ${h.content}`)
      .join("\n");

    const promptInput = `LIVE DATABASE CATALOG (${packageCatalogForModel.length} published packages):
${JSON.stringify(packageCatalogForModel, null, 2)}

STRUCTURED USER PREFERENCES (if provided):
${JSON.stringify(preferences ?? {}, null, 2)}

RECENT CONVERSATION:
${conversationTranscript || "None"}

CURRENT USER MESSAGE:
${message}`;

    let parsedResponse: AssistantStructuredOutput;
    try {
      parsedResponse = await aiService.generateRecommendation({
        apiKey: env.GEMINI_API_KEY,
        promptInput,
        systemInstruction,
      });
    } catch (err) {
      console.error("[CaterProAIError]", err);
      throw new AppError(
        "CaterPro Assistant could not process your request right now. Please try again shortly.",
        502,
        "AI_PROVIDER_ERROR"
      );
    }

    const packageMap = new Map(livePackages.map((p) => [String(p._id), p]));
    const verifiedRecommendedIds = Array.isArray(
      parsedResponse.recommendedPackageIds
    )
      ? parsedResponse.recommendedPackageIds.filter((id) => packageMap.has(id))
      : [];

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
