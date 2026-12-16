import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { NotFoundError } from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { NotificationModel } from "./notification.model.js";

const router = Router();

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unreadOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

const idParamSchema = z.object({
  id: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid notification ID"),
});

router.get(
  "/",
  requireAuth,
  validateRequest({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, limit, unreadOnly } = req.validatedQuery as z.infer<
      typeof listQuerySchema
    >;

    const filter: Record<string, unknown> = { user: req.user!.id };
    if (unreadOnly) {
      filter.readStatus = false;
    }

    const skip = (page - 1) * limit;
    const [notifications, total, unreadCount] = await Promise.all([
      NotificationModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      NotificationModel.countDocuments(filter),
      NotificationModel.countDocuments({ user: req.user!.id, readStatus: false }),
    ]);

    return sendSuccess(
      res,
      { notifications, unreadCount },
      "Notifications retrieved",
      200,
      {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      }
    );
  })
);

router.patch(
  "/read-all",
  requireAuth,
  asyncHandler(async (req, res) => {
    const result = await NotificationModel.updateMany(
      { user: req.user!.id, readStatus: false },
      { $set: { readStatus: true } }
    );
    return sendSuccess(
      res,
      { modifiedCount: result.modifiedCount },
      "All notifications marked as read"
    );
  })
);

router.patch(
  "/:id/read",
  requireAuth,
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const notification = await NotificationModel.findOneAndUpdate(
      { _id: id, user: req.user!.id },
      { $set: { readStatus: true } },
      { returnDocument: "after" }
    ).lean();

    if (!notification) {
      throw new NotFoundError("Notification not found");
    }

    return sendSuccess(res, notification, "Notification marked as read");
  })
);

export default router;
