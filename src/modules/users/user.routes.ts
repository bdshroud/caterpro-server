import { Router } from "express";
import { z } from "zod";
import {
  requireAuth,
  requireMasterAdmin,
  requireRoles,
} from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { getAuth } from "../../config/auth.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { escapeRegex } from "../../utils/slugify.js";
import { BookingModel } from "../bookings/booking.model.js";
import { ManagerProfileModel } from "../managers/manager.model.js";
import { createNotification } from "../notifications/notification.service.js";
import { CateringPackageModel } from "../packages/package.model.js";
import { UserModel } from "./user.model.js";

const router = Router();

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100).optional(),
  phone: z.string().trim().min(6).max(30).optional().or(z.literal("")),
  image: z.string().trim().max(500).optional().or(z.literal("")).nullable(),
});

const adminUserListQuerySchema = z.object({
  search: z.string().trim().optional().default(""),
  role: z.enum(["customer", "manager", "admin", "all"]).optional().default("all"),
  accountStatus: z.enum(["Active", "Suspended", "all"]).optional().default("all"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const idParamSchema = z.object({
  id: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid user ID"),
});

const adminUpdateUserSchema = z
  .object({
    role: z.enum(["customer", "manager", "admin"]).optional(),
    accountStatus: z.enum(["Active", "Suspended"]).optional(),
  })
  .refine((v) => v.role !== undefined || v.accountStatus !== undefined, {
    message: "Provide at least role or accountStatus to update",
  });

const masterCreateAdminSchema = z.object({
  email: z.string().trim().email("Valid email address is required"),
  name: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters")
    .max(100)
    .optional(),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128)
    .optional(),
  phone: z.string().trim().min(6).max(30).optional().or(z.literal("")),
});

router.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const [user, managerProfile] = await Promise.all([
      UserModel.findById(req.user!.id).lean(),
      ManagerProfileModel.findOne({ user: req.user!.id }).lean(),
    ]);

    if (!user) {
      throw new NotFoundError("User not found");
    }

    const role = user.role ?? "customer";
    const status = user.accountStatus ?? "Active";
    const currentUser = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      image: user.image ?? null,
      phone: user.phone ?? null,
      role,
      status,
      accountStatus: status,
      isMasterAdmin: Boolean(user.isMasterAdmin),
      wishlist: (user.wishlist || []).map((id) => String(id)),
      createdAt: user.createdAt,
    };

    return sendSuccess(
      res,
      {
        user: currentUser,
        managerProfile: managerProfile ?? null,
        id: currentUser.id,
        email: currentUser.email,
        name: currentUser.name,
        role: currentUser.role,
        status: currentUser.status,
      },
      "Current user profile retrieved"
    );
  })
);

router.patch(
  "/me",
  requireAuth,
  validateRequest({ body: updateProfileSchema }),
  asyncHandler(async (req, res) => {
    const updates = req.body as z.infer<typeof updateProfileSchema>;

    const user = await UserModel.findByIdAndUpdate(
      req.user!.id,
      {
        $set: {
          ...(updates.name !== undefined ? { name: updates.name } : {}),
          ...(updates.phone !== undefined ? { phone: updates.phone || null } : {}),
          ...(updates.image !== undefined ? { image: updates.image || null } : {}),
        },
      },
      { returnDocument: "after", runValidators: true }
    ).lean();

    if (!user) {
      throw new NotFoundError("User not found");
    }

    return sendSuccess(
      res,
      {
        id: String(user._id),
        name: user.name,
        email: user.email,
        image: user.image ?? null,
        phone: user.phone ?? null,
        role: user.role,
        isMasterAdmin: Boolean(user.isMasterAdmin),
        accountStatus: user.accountStatus,
      },
      "Profile updated successfully"
    );
  })
);

router.get(
  "/me/wishlist",
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await UserModel.findById(req.user!.id)
      .select("wishlist")
      .lean();
    if (!user) {
      throw new NotFoundError("User not found");
    }
    const wishlistIds = user.wishlist || [];
    const packages =
      wishlistIds.length > 0
        ? await CateringPackageModel.find({
            _id: { $in: wishlistIds },
            publishedStatus: true,
            isArchived: false,
          })
            .populate("category", "name slug image")
            .populate("managerProfile", "businessName businessImage address")
            .lean()
        : [];
    return sendSuccess(res, packages, "Saved catering packages retrieved");
  })
);

router.post(
  "/me/wishlist/:packageId",
  requireAuth,
  validateRequest({
    params: z.object({
      packageId: z
        .string()
        .regex(/^[a-fA-F0-9]{24}$/, "Invalid package ID"),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { packageId } = req.validatedParams as { packageId: string };
    const pkgExists = await CateringPackageModel.exists({
      _id: packageId,
      isArchived: false,
    });
    if (!pkgExists) {
      throw new NotFoundError("Catering package not found");
    }

    const user = await UserModel.findById(req.user!.id);
    if (!user) {
      throw new NotFoundError("User not found");
    }

    const existingIdx = (user.wishlist || []).findIndex(
      (id) => String(id) === packageId
    );
    let saved: boolean;
    if (existingIdx >= 0) {
      user.wishlist.splice(existingIdx, 1);
      saved = false;
    } else {
      user.wishlist.push(packageId as never);
      saved = true;
    }
    await user.save();

    return sendSuccess(
      res,
      {
        saved,
        wishlist: user.wishlist.map((id) => String(id)),
      },
      saved ? "Package saved to wishlist" : "Package removed from wishlist"
    );
  })
);

router.get(
  "/",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ query: adminUserListQuerySchema }),
  asyncHandler(async (req, res) => {
    const { search, role, accountStatus, page, limit } =
      req.validatedQuery as z.infer<typeof adminUserListQuerySchema>;

    const filter: Record<string, unknown> = {};
    if (role !== "all") filter.role = role;
    if (accountStatus !== "all") filter.accountStatus = accountStatus;
    if (search) {
      const safe = escapeRegex(search);
      filter.$or = [
        { name: { $regex: safe, $options: "i" } },
        { email: { $regex: safe, $options: "i" } },
      ];
    }

    const skip = (page - 1) * limit;
    const [users, total] = await Promise.all([
      UserModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      UserModel.countDocuments(filter),
    ]);

    return sendSuccess(
      res,
      users.map((u) => ({
        id: String(u._id),
        name: u.name,
        email: u.email,
        image: u.image ?? null,
        phone: u.phone ?? null,
        role: u.role,
        isMasterAdmin: Boolean(u.isMasterAdmin),
        accountStatus: u.accountStatus,
        createdAt: u.createdAt,
      })),
      "Users retrieved",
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

router.get(
  "/:id",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const [user, managerProfile, bookingCount] = await Promise.all([
      UserModel.findById(id).lean(),
      ManagerProfileModel.findOne({ user: id }).lean(),
      BookingModel.countDocuments({ customer: id }),
    ]);

    if (!user) {
      throw new NotFoundError("User not found");
    }

    return sendSuccess(
      res,
      {
        user: {
          id: String(user._id),
          name: user.name,
          email: user.email,
          image: user.image ?? null,
          phone: user.phone ?? null,
          role: user.role,
          isMasterAdmin: Boolean(user.isMasterAdmin),
          accountStatus: user.accountStatus,
          wishlist: (user.wishlist || []).map((id) => String(id)),
          createdAt: user.createdAt,
        },
        managerProfile: managerProfile ?? null,
        bookingCount,
      },
      "User details retrieved"
    );
  })
);

router.patch(
  "/:id/role",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema, body: adminUpdateUserSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof adminUpdateUserSchema>;

    if (id === req.user!.id) {
      if (body.role && body.role !== "admin") {
        throw new BadRequestError("Administrators cannot demote their own account");
      }
      if (body.accountStatus === "Suspended") {
        throw new BadRequestError("Administrators cannot suspend their own account");
      }
    }

    const user = await UserModel.findById(id);
    if (!user) {
      throw new NotFoundError("User not found");
    }

    if (user.isMasterAdmin) {
      if (body.role && body.role !== "admin") {
        throw new ForbiddenError(
          "The Master Administrator cannot be demoted from the admin role"
        );
      }
      if (body.accountStatus === "Suspended") {
        throw new ForbiddenError(
          "The Master Administrator account cannot be suspended"
        );
      }
    }

    const involvesAdminGovernance =
      body.role === "admin" || user.role === "admin";
    if (involvesAdminGovernance && !req.user!.isMasterAdmin) {
      throw new ForbiddenError(
        "Only the Master Administrator can appoint, demote, or suspend Admin accounts"
      );
    }

    if (body.role) user.role = body.role;
    if (body.accountStatus) user.accountStatus = body.accountStatus;
    await user.save();

    if (body.role === "manager") {
      const existingProfile = await ManagerProfileModel.findOne({ user: user._id });
      if (!existingProfile) {
        await ManagerProfileModel.create({
          user: user._id,
          businessName: `${user.name} Catering`,
          businessDescription: "Authorized CaterPro culinary partner.",
          contactNumber: user.phone || "Not specified",
          address: "Dhaka, Bangladesh",
          businessImage: user.image || "",
          approvalStatus: "Approved",
          activeStatus: true,
        });
      } else if (existingProfile.approvalStatus !== "Approved") {
        existingProfile.approvalStatus = "Approved";
        existingProfile.activeStatus = true;
        await existingProfile.save();
      }
    }

    return sendSuccess(
      res,
      {
        id: String(user._id),
        name: user.name,
        email: user.email,
        role: user.role,
        isMasterAdmin: Boolean(user.isMasterAdmin),
        accountStatus: user.accountStatus,
      },
      "User authorization updated successfully"
    );
  })
);

router.post(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  requireMasterAdmin,
  validateRequest({ body: masterCreateAdminSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof masterCreateAdminSchema>;
    const email = body.email.toLowerCase().trim();

    let user = await UserModel.findOne({ email });
    if (!user) {
      if (!body.name || !body.password) {
        throw new BadRequestError(
          "Full name and an initial password (min 8 characters) are required when creating a new administrator account"
        );
      }
      await getAuth().api.signUpEmail({
        body: {
          name: body.name,
          email,
          password: body.password,
          ...(body.phone ? { phone: body.phone } : {}),
        },
      });
      user = await UserModel.findOne({ email });
      if (!user) {
        throw new BadRequestError("Could not provision administrator account");
      }
    } else if (user.isMasterAdmin) {
      throw new BadRequestError(
        "This account is already designated as the Master Administrator"
      );
    }

    user.role = "admin";
    user.isMasterAdmin = false;
    user.accountStatus = "Active";
    user.emailVerified = true;
    await user.save();

    await createNotification({
      userId: user._id,
      title: "Appointed as Platform Administrator",
      message:
        "The Master Administrator has granted Administrator access to your CaterPro account.",
      notificationType: "SYSTEM",
    });

    return sendSuccess(
      res,
      {
        id: String(user._id),
        name: user.name,
        email: user.email,
        image: user.image ?? null,
        phone: user.phone ?? null,
        role: user.role,
        isMasterAdmin: Boolean(user.isMasterAdmin),
        accountStatus: user.accountStatus,
        createdAt: user.createdAt,
      },
      "Administrator account provisioned successfully",
      201
    );
  })
);

export default router;
