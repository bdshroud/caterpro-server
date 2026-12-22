import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import {
  requireActiveManager,
  requireActiveManagerOrAdmin,
  requireAuth,
  requireRoles,
} from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { escapeRegex } from "../../utils/slugify.js";
import { ManagerProfileModel } from "../managers/manager.model.js";
import { createNotification } from "../notifications/notification.service.js";
import { CateringPackageModel } from "../packages/package.model.js";
import { PaymentModel } from "../payments/payment.model.js";
import { ReviewModel } from "../reviews/review.model.js";
import { UserModel } from "../users/user.model.js";
import { BookingModel, type BookingStatus } from "./booking.model.js";

const router = Router();

const createBookingSchema = z.object({
  packageId: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid package ID"),
  eventType: z.string().trim().min(2, "Event type is required").max(100),
  eventDate: z.string().refine((val) => !Number.isNaN(Date.parse(val)), {
    message: "Valid event date is required",
  }),
  eventLocation: z
    .string()
    .trim()
    .min(5, "Event location is required")
    .max(300),
  guestCount: z.coerce
    .number()
    .int("Guest count must be a whole number")
    .min(1, "Guest count must be at least 1"),
  specialInstructions: z.string().trim().max(1500).optional().default(""),
});

const listBookingsQuerySchema = z.object({
  bookingStatus: z
    .enum([
      "Pending",
      "Confirmed",
      "Preparation",
      "In Progress",
      "Completed",
      "Rejected",
      "Cancelled",
      "all",
    ])
    .optional()
    .default("all"),
  paymentStatus: z
    .enum(["Pending", "Paid", "Failed", "Refunded", "all"])
    .optional()
    .default("all"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const adminBookingsQuerySchema = listBookingsQuerySchema.extend({
  search: z.string().trim().optional().default(""),
  managerId: z.string().trim().optional().default(""),
  dateFrom: z.string().optional().default(""),
  dateTo: z.string().optional().default(""),
});

const idParamSchema = z.object({
  id: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid booking ID"),
});

const decisionSchema = z.object({
  decision: z.enum(["Confirmed", "Rejected"]),
  rejectionReason: z.string().trim().max(500).optional().default(""),
});

const eventProgressSchema = z.object({
  status: z.enum(["Preparation", "In Progress", "Completed"]),
  note: z.string().trim().max(400).optional().default(""),
});

const adminModerateSchema = z
  .object({
    isFlagged: z.boolean().optional(),
    adminNotes: z.string().trim().max(1000).optional(),
    action: z.enum(["flag_only", "cancel_booking"]).optional().default("flag_only"),
  })
  .refine(
    (v) =>
      v.isFlagged !== undefined ||
      v.adminNotes !== undefined ||
      v.action === "cancel_booking",
    { message: "Provide moderation details or action" }
  );

const VALID_PROGRESS_TRANSITIONS: Record<string, BookingStatus> = {
  Confirmed: "Preparation",
  Preparation: "In Progress",
  "In Progress": "Completed",
};

router.post(
  "/",
  requireAuth,
  requireRoles("customer"),
  validateRequest({ body: createBookingSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof createBookingSchema>;
    const parsedEventDate = new Date(body.eventDate);

    // Event date must be in the future (start of tomorrow or later than now)
    if (parsedEventDate.getTime() <= Date.now()) {
      throw new BadRequestError("Event date must be in the future");
    }

    const pkg = await CateringPackageModel.findById(body.packageId)
      .populate("category", "name")
      .populate("managerProfile", "businessName approvalStatus activeStatus")
      .lean();

    if (!pkg || !pkg.publishedStatus || pkg.isArchived) {
      throw new NotFoundError("Catering package is unavailable or does not exist");
    }

    const managerProfile = pkg.managerProfile as unknown as {
      approvalStatus?: string;
      activeStatus?: boolean;
      businessName?: string;
    } | null;

    if (
      !managerProfile ||
      managerProfile.approvalStatus !== "Approved" ||
      !managerProfile.activeStatus
    ) {
      throw new BadRequestError("This catering partner is currently unavailable");
    }

    if (String(pkg.manager) === req.user!.id) {
      throw new BadRequestError("You cannot book your own catering package");
    }

    if (body.guestCount < pkg.minimumGuests) {
      throw new BadRequestError(
        `This package requires a minimum of ${pkg.minimumGuests} guests`
      );
    }

    // Authoritative server-side price calculation — never trust client totals
    const packagePriceSnapshot = pkg.pricePerPerson;
    const totalBookingAmount = packagePriceSnapshot * body.guestCount;
    const categoryDoc = pkg.category as unknown as { name?: string } | null;

    const booking = await BookingModel.create({
      customer: req.user!.id,
      manager: pkg.manager,
      package: pkg._id,
      packageSnapshot: {
        packageName: pkg.packageName,
        slug: pkg.slug,
        description: pkg.description,
        categoryName: categoryDoc?.name || "Catering",
        packageImages: pkg.packageImages,
        pricePerPerson: pkg.pricePerPerson,
        minimumGuests: pkg.minimumGuests,
        includedMenuItems: pkg.includedMenuItems,
        additionalInfo: pkg.additionalInfo || "",
      },
      eventType: body.eventType,
      eventDate: parsedEventDate,
      eventLocation: body.eventLocation,
      guestCount: body.guestCount,
      packagePriceSnapshot,
      totalBookingAmount,
      specialInstructions: body.specialInstructions,
      bookingStatus: "Pending",
      paymentStatus: "Pending",
      statusHistory: [
        {
          status: "Pending",
          changedBy: new mongoose.Types.ObjectId(req.user!.id),
          note: "Booking request submitted by customer",
          changedAt: new Date(),
        },
      ],
    });

    await Promise.all([
      createNotification({
        userId: req.user!.id,
        title: "Booking Request Submitted",
        message: `Your request for "${pkg.packageName}" (${body.guestCount} guests, ${totalBookingAmount.toLocaleString()} BDT) has been sent to ${managerProfile.businessName || "the caterer"}.`,
        notificationType: "BOOKING_SUBMITTED",
        relatedBookingId: booking._id,
      }),
      createNotification({
        userId: pkg.manager,
        title: "New Booking Request",
        message: `${req.user!.name} requested "${pkg.packageName}" for ${body.guestCount} guests on ${parsedEventDate.toDateString()}.`,
        notificationType: "BOOKING_SUBMITTED",
        relatedBookingId: booking._id,
      }),
    ]);

    return sendSuccess(res, booking, "Booking request submitted successfully", 201);
  })
);

router.get(
  "/my-bookings",
  requireAuth,
  validateRequest({ query: listBookingsQuerySchema }),
  asyncHandler(async (req, res) => {
    const { bookingStatus, paymentStatus, page, limit } =
      req.validatedQuery as z.infer<typeof listBookingsQuerySchema>;

    const filter: Record<string, unknown> = { customer: req.user!.id };
    if (bookingStatus !== "all") filter.bookingStatus = bookingStatus;
    if (paymentStatus !== "all") filter.paymentStatus = paymentStatus;

    const skip = (page - 1) * limit;
    const [bookings, total] = await Promise.all([
      BookingModel.find(filter)
        .populate("manager", "name email phone image")
        .populate("package", "packageName slug packageImages")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      BookingModel.countDocuments(filter),
    ]);

    return sendSuccess(res, bookings, "Customer bookings retrieved", 200, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  })
);

router.get(
  "/manager",
  requireAuth,
  requireActiveManager,
  validateRequest({ query: listBookingsQuerySchema }),
  asyncHandler(async (req, res) => {
    const { bookingStatus, paymentStatus, page, limit } =
      req.validatedQuery as z.infer<typeof listBookingsQuerySchema>;

    const filter: Record<string, unknown> = { manager: req.user!.id };
    if (bookingStatus !== "all") filter.bookingStatus = bookingStatus;
    if (paymentStatus !== "all") filter.paymentStatus = paymentStatus;

    const skip = (page - 1) * limit;
    const [bookings, total] = await Promise.all([
      BookingModel.find(filter)
        .populate("customer", "name email phone image")
        .populate("package", "packageName slug packageImages")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      BookingModel.countDocuments(filter),
    ]);

    return sendSuccess(res, bookings, "Manager bookings retrieved", 200, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  })
);

router.get(
  "/",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ query: adminBookingsQuerySchema }),
  asyncHandler(async (req, res) => {
    const {
      bookingStatus,
      paymentStatus,
      search,
      managerId,
      dateFrom,
      dateTo,
      page,
      limit,
    } = req.validatedQuery as z.infer<typeof adminBookingsQuerySchema>;

    const filter: Record<string, unknown> = {};
    if (bookingStatus !== "all") filter.bookingStatus = bookingStatus;
    if (paymentStatus !== "all") filter.paymentStatus = paymentStatus;

    if (managerId && managerId !== "all" && mongoose.isValidObjectId(managerId)) {
      filter.manager = new mongoose.Types.ObjectId(managerId);
    }

    if (dateFrom || dateTo) {
      const dateFilter: Record<string, Date> = {};
      if (dateFrom && !Number.isNaN(Date.parse(dateFrom))) {
        dateFilter.$gte = new Date(dateFrom);
      }
      if (dateTo && !Number.isNaN(Date.parse(dateTo))) {
        const end = new Date(dateTo);
        end.setUTCHours(23, 59, 59, 999);
        dateFilter.$lte = end;
      }
      if (Object.keys(dateFilter).length > 0) {
        filter.eventDate = dateFilter;
      }
    }

    if (search) {
      const safe = escapeRegex(search);
      const matchingUsers = await UserModel.find({
        $or: [
          { name: { $regex: safe, $options: "i" } },
          { email: { $regex: safe, $options: "i" } },
        ],
      })
        .select("_id")
        .lean();

      filter.$or = [
        { customer: { $in: matchingUsers.map((u) => u._id) } },
        { "packageSnapshot.packageName": { $regex: safe, $options: "i" } },
        { eventLocation: { $regex: safe, $options: "i" } },
      ];
    }

    const skip = (page - 1) * limit;
    const [bookings, total] = await Promise.all([
      BookingModel.find(filter)
        .populate("customer", "name email phone image")
        .populate("manager", "name email phone image")
        .populate("package", "packageName slug")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      BookingModel.countDocuments(filter),
    ]);

    return sendSuccess(res, bookings, "All bookings retrieved", 200, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  })
);

router.get(
  "/:id",
  requireAuth,
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const booking = await BookingModel.findById(id)
      .populate("customer", "name email phone image")
      .populate("manager", "name email phone image")
      .populate("package", "packageName slug packageImages")
      .lean();

    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    const customerId = String(
      (booking.customer as unknown as { _id?: unknown })?._id ?? booking.customer
    );
    const managerId = String(
      (booking.manager as unknown as { _id?: unknown })?._id ?? booking.manager
    );

    const isAllowed =
      req.user!.role === "admin" ||
      customerId === req.user!.id ||
      (req.user!.role === "manager" && managerId === req.user!.id);

    if (!isAllowed) {
      throw new ForbiddenError("You do not have access to this booking");
    }

    const [managerProfile, payments, review] = await Promise.all([
      ManagerProfileModel.findOne({ user: managerId })
        .select("businessName businessDescription contactNumber address businessImage")
        .lean(),
      PaymentModel.find({ booking: booking._id }).sort({ createdAt: -1 }).lean(),
      ReviewModel.findOne({ booking: booking._id }).lean(),
    ]);

    return sendSuccess(
      res,
      {
        booking,
        managerProfile: managerProfile ?? null,
        payments,
        review: review ?? null,
      },
      "Booking details retrieved"
    );
  })
);

router.patch(
  "/:id/cancel",
  requireAuth,
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const booking = await BookingModel.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (String(booking.customer) !== req.user!.id) {
      throw new ForbiddenError("You can only cancel your own booking requests");
    }

    if (booking.bookingStatus !== "Pending") {
      throw new BadRequestError(
        `Cannot cancel a booking that is already ${booking.bookingStatus}. Only Pending requests can be cancelled.`
      );
    }

    booking.bookingStatus = "Cancelled";
    booking.statusHistory.push({
      status: "Cancelled",
      changedBy: new mongoose.Types.ObjectId(req.user!.id),
      note: "Cancelled by customer while pending",
      changedAt: new Date(),
    });
    await booking.save();

    await Promise.all([
      createNotification({
        userId: booking.customer,
        title: "Booking Cancelled",
        message: `Your pending booking for "${booking.packageSnapshot.packageName}" has been cancelled.`,
        notificationType: "BOOKING_CANCELLED",
        relatedBookingId: booking._id,
      }),
      createNotification({
        userId: booking.manager,
        title: "Booking Cancelled by Customer",
        message: `${req.user!.name} cancelled the pending request for "${booking.packageSnapshot.packageName}".`,
        notificationType: "BOOKING_CANCELLED",
        relatedBookingId: booking._id,
      }),
    ]);

    return sendSuccess(res, booking, "Booking request cancelled successfully");
  })
);

router.patch(
  "/:id/decision",
  requireAuth,
  requireActiveManagerOrAdmin,
  validateRequest({ params: idParamSchema, body: decisionSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const { decision, rejectionReason } = req.body as z.infer<typeof decisionSchema>;
    const isAdmin = req.user!.role === "admin";

    const booking = await BookingModel.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (!isAdmin && String(booking.manager) !== req.user!.id) {
      throw new ForbiddenError("You can only respond to bookings for your own packages");
    }

    if (booking.bookingStatus !== "Pending") {
      throw new BadRequestError(
        `Booking has already been processed (current status: ${booking.bookingStatus})`
      );
    }

    booking.bookingStatus = decision;
    if (decision === "Rejected") {
      booking.rejectionReason =
        rejectionReason || "Unable to accommodate this booking date.";
    }
    booking.statusHistory.push({
      status: decision,
      changedBy: new mongoose.Types.ObjectId(req.user!.id),
      note:
        decision === "Confirmed"
          ? isAdmin
            ? "Booking request approved by administrator"
            : "Booking request accepted by manager"
          : booking.rejectionReason,
      changedAt: new Date(),
    });
    await booking.save();

    const approverLabel = isAdmin
      ? "a CaterPro administrator"
      : req.managerProfile!.businessName;

    const notificationTasks = [
      createNotification({
        userId: booking.customer,
        title:
          decision === "Confirmed"
            ? "Booking Request Accepted"
            : "Booking Request Rejected",
        message:
          decision === "Confirmed"
            ? `Great news! Your booking for "${booking.packageSnapshot.packageName}" has been confirmed by ${approverLabel}.`
            : `Your booking for "${booking.packageSnapshot.packageName}" was declined. Reason: ${booking.rejectionReason}`,
        notificationType:
          decision === "Confirmed" ? "BOOKING_ACCEPTED" : "BOOKING_REJECTED",
        relatedBookingId: booking._id,
      }),
    ];

    if (isAdmin) {
      notificationTasks.push(
        createNotification({
          userId: booking.manager,
          title:
            decision === "Confirmed"
              ? "Booking Approved by Administrator"
              : "Booking Rejected by Administrator",
          message:
            decision === "Confirmed"
              ? `An administrator approved the pending booking for "${booking.packageSnapshot.packageName}".`
              : `An administrator declined the pending booking for "${booking.packageSnapshot.packageName}". Reason: ${booking.rejectionReason}`,
          notificationType:
            decision === "Confirmed" ? "BOOKING_ACCEPTED" : "BOOKING_REJECTED",
          relatedBookingId: booking._id,
        })
      );
    }

    await Promise.all(notificationTasks);

    return sendSuccess(
      res,
      booking,
      `Booking ${decision.toLowerCase()} successfully`
    );
  })
);

router.patch(
  "/:id/status",
  requireAuth,
  requireActiveManager,
  validateRequest({ params: idParamSchema, body: eventProgressSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const { status, note } = req.body as z.infer<typeof eventProgressSchema>;

    const booking = await BookingModel.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (String(booking.manager) !== req.user!.id) {
      throw new ForbiddenError("You can only update events assigned to your business");
    }

    const expectedNext = VALID_PROGRESS_TRANSITIONS[booking.bookingStatus];
    if (!expectedNext || expectedNext !== status) {
      throw new BadRequestError(
        `Invalid status transition from "${booking.bookingStatus}" to "${status}". Expected next stage: "${expectedNext || "None"}".`
      );
    }

    booking.bookingStatus = status;
    booking.statusHistory.push({
      status,
      changedBy: new mongoose.Types.ObjectId(req.user!.id),
      note: note || `Event moved to ${status}`,
      changedAt: new Date(),
    });
    await booking.save();

    await createNotification({
      userId: booking.customer,
      title:
        status === "Completed"
          ? "Event Completed — Payment Now Open"
          : `Event Update: ${status}`,
      message:
        status === "Completed"
          ? `Your event for "${booking.packageSnapshot.packageName}" is marked Completed. You can now proceed to full payment (${booking.totalBookingAmount.toLocaleString()} BDT).`
          : `Your event for "${booking.packageSnapshot.packageName}" is now in "${status}" stage.`,
      notificationType:
        status === "Completed" ? "EVENT_COMPLETED" : "EVENT_PROGRESS",
      relatedBookingId: booking._id,
    });

    return sendSuccess(res, booking, `Event status updated to ${status}`);
  })
);

router.patch(
  "/:id/admin-moderate",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema, body: adminModerateSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const { isFlagged, adminNotes, action } = req.body as z.infer<
      typeof adminModerateSchema
    >;

    const booking = await BookingModel.findById(id);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (isFlagged !== undefined) {
      booking.isFlagged = isFlagged;
    }
    if (adminNotes !== undefined) {
      booking.adminNotes = adminNotes;
    }

    if (action === "cancel_booking") {
      if (booking.paymentStatus === "Paid") {
        throw new BadRequestError(
          "Cannot cancel a booking that already has a verified Paid transaction"
        );
      }
      booking.bookingStatus = "Cancelled";
      booking.rejectionReason =
        adminNotes || "Cancelled by platform administrator during compliance review.";
      booking.statusHistory.push({
        status: "Cancelled",
        changedBy: new mongoose.Types.ObjectId(req.user!.id),
        note: `Admin moderation: ${booking.rejectionReason}`,
        changedAt: new Date(),
      });

      await Promise.all([
        createNotification({
          userId: booking.customer,
          title: "Booking Cancelled by Administrator",
          message: `Booking for "${booking.packageSnapshot.packageName}" was cancelled by CaterPro Compliance. Note: ${booking.rejectionReason}`,
          notificationType: "BOOKING_CANCELLED",
          relatedBookingId: booking._id,
        }),
        createNotification({
          userId: booking.manager,
          title: "Booking Cancelled by Administrator",
          message: `Booking for "${booking.packageSnapshot.packageName}" was cancelled by CaterPro Compliance. Note: ${booking.rejectionReason}`,
          notificationType: "BOOKING_CANCELLED",
          relatedBookingId: booking._id,
        }),
      ]);
    }

    await booking.save();

    return sendSuccess(
      res,
      booking,
      action === "cancel_booking"
        ? "Booking cancelled by administrator"
        : "Booking moderation flags updated"
    );
  })
);

export default router;
