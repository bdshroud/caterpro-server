import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { BookingModel } from "../bookings/booking.model.js";
import { CateringPackageModel } from "../packages/package.model.js";
import { ReviewModel } from "./review.model.js";

const router = Router();

const createReviewSchema = z.object({
  bookingId: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid booking ID"),
  rating: z.coerce.number().int().min(1).max(5),
  reviewText: z
    .string()
    .trim()
    .min(10, "Review must be at least 10 characters")
    .max(1200),
});

const packageParamSchema = z.object({
  packageId: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid package ID"),
});

router.get(
  "/public",
  asyncHandler(async (_req, res) => {
    const reviews = await ReviewModel.find({ rating: { $gte: 4 } })
      .populate("customer", "name image")
      .populate("package", "packageName slug")
      .sort({ createdAt: -1 })
      .limit(9)
      .lean();

    return sendSuccess(res, reviews, "Public testimonials retrieved");
  })
);

router.get(
  "/package/:packageId",
  validateRequest({ params: packageParamSchema }),
  asyncHandler(async (req, res) => {
    const { packageId } = req.validatedParams as z.infer<typeof packageParamSchema>;
    const reviews = await ReviewModel.find({ package: packageId })
      .populate("customer", "name image")
      .sort({ createdAt: -1 })
      .lean();

    return sendSuccess(res, reviews, "Package reviews retrieved");
  })
);

router.post(
  "/",
  requireAuth,
  validateRequest({ body: createReviewSchema }),
  asyncHandler(async (req, res) => {
    const { bookingId, rating, reviewText } = req.body as z.infer<
      typeof createReviewSchema
    >;

    const booking = await BookingModel.findById(bookingId);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (String(booking.customer) !== req.user!.id) {
      throw new ForbiddenError("You can only review your own bookings");
    }

    if (
      booking.bookingStatus !== "Completed" ||
      booking.paymentStatus !== "Paid"
    ) {
      throw new BadRequestError(
        "Only completed and verified paid bookings can be reviewed"
      );
    }

    const existing = await ReviewModel.exists({ booking: booking._id });
    if (existing) {
      throw new ConflictError("You have already reviewed this booking");
    }

    const review = await ReviewModel.create({
      customer: req.user!.id,
      manager: booking.manager,
      package: booking.package,
      booking: booking._id,
      rating,
      reviewText,
    });

    const stats = await ReviewModel.aggregate([
      { $match: { package: booking.package } },
      {
        $group: {
          _id: "$package",
          avgRating: { $avg: "$rating" },
          count: { $sum: 1 },
        },
      },
    ]);

    if (stats[0]) {
      await CateringPackageModel.findByIdAndUpdate(booking.package, {
        $set: {
          averageRating: Number(stats[0].avgRating.toFixed(2)),
          reviewCount: stats[0].count,
        },
      });
    }

    const populated = await ReviewModel.findById(review._id)
      .populate("customer", "name image")
      .lean();

    return sendSuccess(res, populated, "Thank you for submitting your review", 201);
  })
);

export default router;
