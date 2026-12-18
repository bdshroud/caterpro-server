import { Router } from "express";
import { z } from "zod";
import { getAuth } from "../../config/auth.js";
import {
  requireActiveManager,
  requireAuth,
  requireRoles,
} from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { escapeRegex } from "../../utils/slugify.js";
import { BookingModel } from "../bookings/booking.model.js";
import { createNotification } from "../notifications/notification.service.js";
import { CateringPackageModel } from "../packages/package.model.js";
import { UserModel } from "../users/user.model.js";
import { ManagerProfileModel } from "./manager.model.js";

const router = Router();

const applyManagerSchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  businessDescription: z.string().trim().min(20).max(2000),
  contactNumber: z.string().trim().min(6).max(30),
  address: z.string().trim().min(5).max(300),
  businessImage: z.string().trim().max(500).optional().default(""),
});

const updateManagerProfileSchema = z.object({
  businessName: z.string().trim().min(2).max(120).optional(),
  businessDescription: z.string().trim().min(20).max(2000).optional(),
  contactNumber: z.string().trim().min(6).max(30).optional(),
  address: z.string().trim().min(5).max(300).optional(),
  businessImage: z.string().trim().max(500).optional(),
  name: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().min(6).max(30).optional(),
  image: z.string().trim().max(500).optional().nullable(),
});

const adminManagerQuerySchema = z.object({
  search: z.string().trim().optional().default(""),
  approvalStatus: z
    .enum(["Pending", "Approved", "Rejected", "all"])
    .optional()
    .default("all"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const idParamSchema = z.object({
  id: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid manager profile ID"),
});

const approvalSchema = z.object({
  approvalStatus: z.enum(["Approved", "Rejected"]),
  rejectionReason: z.string().trim().max(500).optional().default(""),
});

const statusSchema = z.object({
  activeStatus: z.boolean(),
});

const adminCreateOrAuthorizeManagerSchema = z.object({
  email: z.string().trim().email("Valid email address is required"),
  name: z.string().trim().min(2).max(100).optional(),
  password: z.string().min(8).optional(),
  businessName: z.string().trim().min(2).max(120),
  businessDescription: z.string().trim().min(20).max(2000),
  contactNumber: z.string().trim().min(6).max(30),
  address: z.string().trim().min(5).max(300),
  businessImage: z.string().trim().max(500).optional().default(""),
});

router.post(
  "/apply",
  requireAuth,
  validateRequest({ body: applyManagerSchema }),
  asyncHandler(async (req, res) => {
    if (req.user!.role === "admin") {
      throw new BadRequestError("Administrators do not need a manager application");
    }

    const body = req.body as z.infer<typeof applyManagerSchema>;
    const existing = await ManagerProfileModel.findOne({ user: req.user!.id });

    if (existing) {
      if (existing.approvalStatus === "Approved") {
        throw new ConflictError("You already have an approved catering manager profile");
      }
      if (existing.approvalStatus === "Pending") {
        throw new ConflictError("Your catering manager application is already pending review");
      }

      // Allow re-application if previously rejected
      existing.businessName = body.businessName;
      existing.businessDescription = body.businessDescription;
      existing.contactNumber = body.contactNumber;
      existing.address = body.address;
      existing.businessImage = body.businessImage;
      existing.approvalStatus = "Pending";
      existing.activeStatus = false;
      existing.rejectionReason = "";
      await existing.save();

      return sendSuccess(
        res,
        existing,
        "Manager application re-submitted for admin review",
        200
      );
    }

    const profile = await ManagerProfileModel.create({
      user: req.user!.id,
      businessName: body.businessName,
      businessDescription: body.businessDescription,
      contactNumber: body.contactNumber,
      address: body.address,
      businessImage: body.businessImage,
      approvalStatus: "Pending",
      activeStatus: false,
    });

    return sendSuccess(
      res,
      profile,
      "Catering partner application submitted for admin review",
      201
    );
  })
);

router.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const profile = await ManagerProfileModel.findOne({ user: req.user!.id })
      .populate("user", "name email image phone role accountStatus")
      .lean();

    return sendSuccess(
      res,
      profile ?? null,
      profile ? "Manager profile retrieved" : "No manager profile found"
    );
  })
);

router.patch(
  "/me",
  requireAuth,
  requireActiveManager,
  validateRequest({ body: updateManagerProfileSchema }),
  asyncHandler(async (req, res) => {
    const updates = req.body as z.infer<typeof updateManagerProfileSchema>;

    const profileUpdates: Record<string, unknown> = {};
    if (updates.businessName !== undefined) profileUpdates.businessName = updates.businessName;
    if (updates.businessDescription !== undefined)
      profileUpdates.businessDescription = updates.businessDescription;
    if (updates.contactNumber !== undefined) profileUpdates.contactNumber = updates.contactNumber;
    if (updates.address !== undefined) profileUpdates.address = updates.address;
    if (updates.businessImage !== undefined) profileUpdates.businessImage = updates.businessImage;

    const userUpdates: Record<string, unknown> = {};
    if (updates.name !== undefined) userUpdates.name = updates.name;
    if (updates.phone !== undefined) userUpdates.phone = updates.phone;
    if (updates.image !== undefined) userUpdates.image = updates.image;

    const [profile] = await Promise.all([
      ManagerProfileModel.findByIdAndUpdate(
        req.managerProfile!.id,
        { $set: profileUpdates },
        { returnDocument: "after", runValidators: true }
      ).lean(),
      Object.keys(userUpdates).length > 0
        ? UserModel.findByIdAndUpdate(
            req.user!.id,
            { $set: userUpdates },
            { runValidators: true }
          )
        : Promise.resolve(null),
    ]);

    return sendSuccess(res, profile, "Manager profile updated successfully");
  })
);

router.get(
  "/",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ query: adminManagerQuerySchema }),
  asyncHandler(async (req, res) => {
    const { search, approvalStatus, page, limit } =
      req.validatedQuery as z.infer<typeof adminManagerQuerySchema>;

    const filter: Record<string, unknown> = {};
    if (approvalStatus !== "all") {
      filter.approvalStatus = approvalStatus;
    }
    if (search) {
      const safe = escapeRegex(search);
      filter.$or = [
        { businessName: { $regex: safe, $options: "i" } },
        { address: { $regex: safe, $options: "i" } },
      ];
    }

    const skip = (page - 1) * limit;
    const [profiles, total] = await Promise.all([
      ManagerProfileModel.find(filter)
        .populate("user", "name email image phone role accountStatus createdAt")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ManagerProfileModel.countDocuments(filter),
    ]);

    const userIds = profiles
      .map((p) => (p.user as unknown as { _id?: unknown })?._id)
      .filter(Boolean);

    const [pkgCounts, bookingCounts] = await Promise.all([
      CateringPackageModel.aggregate([
        { $match: { manager: { $in: userIds }, isArchived: false } },
        { $group: { _id: "$manager", count: { $sum: 1 } } },
      ]),
      BookingModel.aggregate([
        { $match: { manager: { $in: userIds } } },
        { $group: { _id: "$manager", count: { $sum: 1 } } },
      ]),
    ]);

    const pkgMap = new Map(pkgCounts.map((c) => [String(c._id), c.count]));
    const bookingMap = new Map(bookingCounts.map((c) => [String(c._id), c.count]));

    const enriched = profiles.map((p) => {
      const uid = String((p.user as unknown as { _id?: unknown })?._id ?? p.user);
      return {
        ...p,
        packageCount: pkgMap.get(uid) ?? 0,
        bookingCount: bookingMap.get(uid) ?? 0,
      };
    });

    return sendSuccess(res, enriched, "Managers retrieved", 200, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  })
);

router.post(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ body: adminCreateOrAuthorizeManagerSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof adminCreateOrAuthorizeManagerSchema>;
    const email = body.email.toLowerCase().trim();

    let user = await UserModel.findOne({ email });
    if (!user) {
      if (!body.name || !body.password) {
        throw new BadRequestError(
          "Full name and an initial password (min 8 characters) are required when creating a new manager account"
        );
      }
      await getAuth().api.signUpEmail({
        body: {
          name: body.name,
          email,
          password: body.password,
          phone: body.contactNumber,
        },
      });
      user = await UserModel.findOne({ email });
      if (!user) {
        throw new BadRequestError("Could not provision manager user account");
      }
    } else if (user.role === "admin") {
      throw new BadRequestError("Cannot reassign an administrator to manager");
    }

    user.role = "manager";
    user.accountStatus = "Active";
    user.emailVerified = true;
    await user.save();

    let profile = await ManagerProfileModel.findOne({ user: user._id });
    if (!profile) {
      profile = await ManagerProfileModel.create({
        user: user._id,
        businessName: body.businessName,
        businessDescription: body.businessDescription,
        contactNumber: body.contactNumber,
        address: body.address,
        businessImage: body.businessImage,
        approvalStatus: "Approved",
        activeStatus: true,
      });
    } else {
      profile.businessName = body.businessName;
      profile.businessDescription = body.businessDescription;
      profile.contactNumber = body.contactNumber;
      profile.address = body.address;
      if (body.businessImage) profile.businessImage = body.businessImage;
      profile.approvalStatus = "Approved";
      profile.activeStatus = true;
      profile.rejectionReason = "";
      await profile.save();
    }

    await createNotification({
      userId: user._id,
      title: "Authorized as Catering Manager",
      message: `An administrator has authorized "${profile.businessName}" on CaterPro. You can now publish catering packages and manage bookings.`,
      notificationType: "MANAGER_STATUS",
    });

    const populated = await ManagerProfileModel.findById(profile._id)
      .populate("user", "name email image phone role accountStatus createdAt")
      .lean();

    return sendSuccess(
      res,
      populated,
      "Catering manager created and authorized successfully",
      201
    );
  })
);

router.get(
  "/:id",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const profile = await ManagerProfileModel.findById(id)
      .populate("user", "name email image phone role accountStatus createdAt")
      .lean();

    if (!profile) {
      throw new NotFoundError("Manager profile not found");
    }

    const userId = (profile.user as unknown as { _id?: unknown })?._id ?? profile.user;

    const [packages, bookings] = await Promise.all([
      CateringPackageModel.find({ manager: userId, isArchived: false })
        .populate("category", "name slug")
        .sort({ createdAt: -1 })
        .lean(),
      BookingModel.find({ manager: userId })
        .populate("customer", "name email phone")
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
    ]);

    return sendSuccess(
      res,
      { profile, packages, bookings },
      "Manager details retrieved"
    );
  })
);

router.patch(
  "/:id/approval",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema, body: approvalSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const { approvalStatus, rejectionReason } = req.body as z.infer<
      typeof approvalSchema
    >;

    const profile = await ManagerProfileModel.findById(id);
    if (!profile) {
      throw new NotFoundError("Manager profile not found");
    }

    profile.approvalStatus = approvalStatus;
    if (approvalStatus === "Approved") {
      profile.activeStatus = true;
      profile.rejectionReason = "";
      await UserModel.findByIdAndUpdate(profile.user, {
        $set: { role: "manager", accountStatus: "Active" },
      });
      await createNotification({
        userId: profile.user,
        title: "Catering Manager Account Approved",
        message: `Congratulations! "${profile.businessName}" has been approved. You can now access the Catering Manager Dashboard and publish packages.`,
        notificationType: "MANAGER_STATUS",
      });
    } else {
      profile.activeStatus = false;
      profile.rejectionReason = rejectionReason || "Application did not meet criteria.";
      await createNotification({
        userId: profile.user,
        title: "Catering Manager Application Update",
        message: `Your application for "${profile.businessName}" was not approved. Reason: ${profile.rejectionReason}`,
        notificationType: "MANAGER_STATUS",
      });
    }

    await profile.save();

    return sendSuccess(
      res,
      profile,
      `Manager application ${approvalStatus.toLowerCase()} successfully`
    );
  })
);

router.patch(
  "/:id/status",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema, body: statusSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const { activeStatus } = req.body as z.infer<typeof statusSchema>;

    const profile = await ManagerProfileModel.findById(id);
    if (!profile) {
      throw new NotFoundError("Manager profile not found");
    }

    if (activeStatus && profile.approvalStatus !== "Approved") {
      throw new BadRequestError("Cannot activate a manager that is not approved");
    }

    profile.activeStatus = activeStatus;
    await profile.save();

    await createNotification({
      userId: profile.user,
      title: activeStatus
        ? "Manager Account Activated"
        : "Manager Account Deactivated",
      message: activeStatus
        ? `Your catering partner profile "${profile.businessName}" is now active.`
        : `Your catering partner profile "${profile.businessName}" has been deactivated by an administrator.`,
      notificationType: "MANAGER_STATUS",
    });

    return sendSuccess(
      res,
      profile,
      `Manager ${activeStatus ? "activated" : "deactivated"} successfully`
    );
  })
);

export default router;
