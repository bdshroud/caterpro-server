import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRoles } from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { BadRequestError, NotFoundError } from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { escapeRegex } from "../../utils/slugify.js";
import { BookingModel } from "../bookings/booking.model.js";
import { ManagerProfileModel } from "../managers/manager.model.js";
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
          accountStatus: user.accountStatus,
          createdAt: user.createdAt,
        },
        managerProfile: managerProfile ?? null,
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
        accountStatus: user.accountStatus,
      },
      "Profile updated successfully"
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
          accountStatus: user.accountStatus,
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
        accountStatus: user.accountStatus,
      },
      "User authorization updated successfully"
    );
  })
);

export default router;
