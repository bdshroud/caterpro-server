import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import {
  optionalAuth,
  requireActiveManager,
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
import { escapeRegex, uniqueSlug } from "../../utils/slugify.js";
import { BookingModel } from "../bookings/booking.model.js";
import { CategoryModel } from "../categories/category.model.js";
import { ManagerProfileModel } from "../managers/manager.model.js";
import { ReviewModel } from "../reviews/review.model.js";
import { CateringPackageModel } from "./package.model.js";

const router = Router();

const menuItemSchema = z.object({
  name: z.string().trim().min(2).max(120),
  image: z.string().trim().max(500).optional().or(z.literal("")).default(""),
  description: z.string().trim().min(5).max(500),
  foodCategory: z.string().trim().min(2).max(60),
  additionalInfo: z.string().trim().max(300).optional().default(""),
});

const createPackageSchema = z.object({
  packageName: z.string().trim().min(3).max(140),
  description: z.string().trim().min(20).max(3000),
  category: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid category ID"),
  packageImages: z
    .array(z.string().trim().min(1))
    .min(1, "At least one package image is required")
    .max(8),
  pricePerPerson: z.coerce.number().positive("Price per person must be positive"),
  minimumGuests: z.coerce.number().int().min(1, "Minimum guests must be at least 1"),
  includedMenuItems: z
    .array(menuItemSchema)
    .min(1, "Include at least one menu item"),
  additionalInfo: z.string().trim().max(2000).optional().default(""),
  publishedStatus: z.boolean().optional().default(true),
});

const updatePackageSchema = createPackageSchema.partial().extend({
  featuredStatus: z.boolean().optional(),
});

const listPackagesQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(""),
  category: z.string().trim().max(100).optional().default(""),
  minPrice: z.coerce.number().nonnegative().optional(),
  maxPrice: z.coerce.number().nonnegative().optional(),
  featured: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  sort: z
    .enum(["price_asc", "price_desc", "newest", "rating"])
    .optional()
    .default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(9),
});

const adminPackagesQuerySchema = listPackagesQuerySchema.extend({
  publishedStatus: z.enum(["true", "false", "all"]).optional().default("all"),
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(50).default(9),
});

const idParamSchema = z.object({
  id: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid package ID"),
});

// Public package discovery with server-side search, filtering, sorting & pagination
router.get(
  "/",
  validateRequest({ query: listPackagesQuerySchema }),
  asyncHandler(async (req, res) => {
    const {
      search,
      category,
      minPrice,
      maxPrice,
      featured,
      sort,
      page,
      limit,
    } = req.validatedQuery as z.infer<typeof listPackagesQuerySchema>;

    if (
      minPrice !== undefined &&
      maxPrice !== undefined &&
      minPrice > maxPrice
    ) {
      throw new BadRequestError("Minimum price cannot exceed maximum price");
    }

    const activeManagers = await ManagerProfileModel.find({
      approvalStatus: "Approved",
      activeStatus: true,
    })
      .select("_id")
      .lean();
    const activeManagerProfileIds = activeManagers.map((m) => m._id);

    const filter: Record<string, unknown> = {
      publishedStatus: true,
      isArchived: false,
      managerProfile: { $in: activeManagerProfileIds },
    };

    if (search) {
      const safe = escapeRegex(search);
      filter.$or = [
        { packageName: { $regex: safe, $options: "i" } },
        { description: { $regex: safe, $options: "i" } },
      ];
    }

    if (category && category !== "all") {
      if (mongoose.isValidObjectId(category)) {
        filter.category = new mongoose.Types.ObjectId(category);
      } else {
        const catDoc = await CategoryModel.findOne({
          slug: category.toLowerCase(),
        })
          .select("_id")
          .lean();
        if (!catDoc) {
          return sendSuccess(res, [], "Packages retrieved", 200, {
            page,
            limit,
            total: 0,
            totalPages: 1,
          });
        }
        filter.category = catDoc._id;
      }
    }

    if (minPrice !== undefined || maxPrice !== undefined) {
      const priceFilter: Record<string, number> = {};
      if (minPrice !== undefined) priceFilter.$gte = minPrice;
      if (maxPrice !== undefined) priceFilter.$lte = maxPrice;
      filter.pricePerPerson = priceFilter;
    }

    if (featured !== undefined) {
      filter.featuredStatus = featured;
    }

    const sortStage: Record<string, 1 | -1> =
      sort === "price_asc"
        ? { pricePerPerson: 1, createdAt: -1 }
        : sort === "price_desc"
        ? { pricePerPerson: -1, createdAt: -1 }
        : sort === "rating"
        ? { averageRating: -1, reviewCount: -1, createdAt: -1 }
        : { featuredStatus: -1, createdAt: -1 };

    const skip = (page - 1) * limit;
    const [packages, total] = await Promise.all([
      CateringPackageModel.find(filter)
        .populate("category", "name slug image")
        .populate("managerProfile", "businessName businessImage address")
        .sort(sortStage)
        .skip(skip)
        .limit(limit)
        .lean(),
      CateringPackageModel.countDocuments(filter),
    ]);

    return sendSuccess(res, packages, "Packages retrieved", 200, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  })
);

router.get(
  "/manager/my-packages",
  requireAuth,
  requireActiveManager,
  asyncHandler(async (req, res) => {
    const packages = await CateringPackageModel.find({
      manager: req.user!.id,
      isArchived: false,
    })
      .populate("category", "name slug")
      .sort({ createdAt: -1 })
      .lean();

    return sendSuccess(res, packages, "Manager packages retrieved");
  })
);

router.get(
  "/admin/all",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ query: adminPackagesQuerySchema }),
  asyncHandler(async (req, res) => {
    const {
      search,
      category,
      publishedStatus,
      includeArchived,
      page,
      limit,
    } = req.validatedQuery as z.infer<typeof adminPackagesQuerySchema>;

    const filter: Record<string, unknown> = {};
    if (!includeArchived) filter.isArchived = false;
    if (publishedStatus === "true") filter.publishedStatus = true;
    if (publishedStatus === "false") filter.publishedStatus = false;

    if (search) {
      const safe = escapeRegex(search);
      filter.$or = [
        { packageName: { $regex: safe, $options: "i" } },
        { description: { $regex: safe, $options: "i" } },
      ];
    }
    if (category && category !== "all" && mongoose.isValidObjectId(category)) {
      filter.category = category;
    }

    const skip = (page - 1) * limit;
    const [packages, total] = await Promise.all([
      CateringPackageModel.find(filter)
        .populate("category", "name slug")
        .populate("manager", "name email")
        .populate("managerProfile", "businessName approvalStatus activeStatus")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      CateringPackageModel.countDocuments(filter),
    ]);

    return sendSuccess(res, packages, "All packages retrieved", 200, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  })
);

router.get(
  "/:idOrSlug",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const idOrSlug = Array.isArray(req.params.idOrSlug)
      ? req.params.idOrSlug[0]
      : req.params.idOrSlug;
    const query = mongoose.isValidObjectId(idOrSlug)
      ? { _id: idOrSlug }
      : { slug: idOrSlug.toLowerCase() };

    const pkg = await CateringPackageModel.findOne(query)
      .populate("category", "name slug description image")
      .populate(
        "managerProfile",
        "businessName businessDescription contactNumber address businessImage approvalStatus activeStatus"
      )
      .lean();

    if (!pkg) {
      throw new NotFoundError("Catering package not found");
    }

    const isOwnerOrAdmin =
      req.user?.role === "admin" ||
      (req.user && String(pkg.manager) === req.user.id);

    if ((!pkg.publishedStatus || pkg.isArchived) && !isOwnerOrAdmin) {
      throw new NotFoundError("Catering package is not available");
    }

    const reviews = await ReviewModel.find({ package: pkg._id })
      .populate("customer", "name image")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    return sendSuccess(
      res,
      { package: pkg, reviews },
      "Package details retrieved"
    );
  })
);

router.post(
  "/",
  requireAuth,
  requireActiveManager,
  validateRequest({ body: createPackageSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof createPackageSchema>;

    const category = await CategoryModel.findById(body.category).lean();
    if (!category || !category.activeStatus) {
      throw new BadRequestError("Selected category does not exist or is inactive");
    }

    const pkg = await CateringPackageModel.create({
      ...body,
      slug: uniqueSlug(body.packageName),
      manager: req.user!.id,
      managerProfile: req.managerProfile!.id,
      featuredStatus: false,
      isArchived: false,
    });

    const populated = await CateringPackageModel.findById(pkg._id)
      .populate("category", "name slug")
      .populate("managerProfile", "businessName businessImage address")
      .lean();

    return sendSuccess(res, populated, "Catering package created successfully", 201);
  })
);

router.patch(
  "/:id",
  requireAuth,
  requireRoles("manager", "admin"),
  validateRequest({ params: idParamSchema, body: updatePackageSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof updatePackageSchema>;

    const pkg = await CateringPackageModel.findById(id);
    if (!pkg || pkg.isArchived) {
      throw new NotFoundError("Catering package not found");
    }

    if (req.user!.role === "manager") {
      const profile = await ManagerProfileModel.findOne({ user: req.user!.id }).lean();
      if (!profile || profile.approvalStatus !== "Approved" || !profile.activeStatus) {
        throw new ForbiddenError("Only approved and active managers can update packages");
      }
      if (String(pkg.manager) !== req.user!.id) {
        throw new ForbiddenError("You can only edit your own catering packages");
      }
      // Prevent managers from self-featuring packages
      delete body.featuredStatus;
    }

    if (body.category) {
      const cat = await CategoryModel.findById(body.category).lean();
      if (!cat) {
        throw new BadRequestError("Selected category does not exist");
      }
    }

    Object.assign(pkg, body);
    await pkg.save();

    const populated = await CateringPackageModel.findById(pkg._id)
      .populate("category", "name slug")
      .populate("managerProfile", "businessName businessImage address")
      .lean();

    return sendSuccess(res, populated, "Catering package updated successfully");
  })
);

router.delete(
  "/:id",
  requireAuth,
  requireRoles("manager", "admin"),
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const pkg = await CateringPackageModel.findById(id);
    if (!pkg || pkg.isArchived) {
      throw new NotFoundError("Catering package not found");
    }

    if (req.user!.role === "manager") {
      const profile = await ManagerProfileModel.findOne({ user: req.user!.id }).lean();
      if (!profile || profile.approvalStatus !== "Approved" || !profile.activeStatus) {
        throw new ForbiddenError("Only approved and active managers can delete packages");
      }
      if (String(pkg.manager) !== req.user!.id) {
        throw new ForbiddenError("You can only delete your own catering packages");
      }
    }

    const hasBookings = await BookingModel.exists({ package: pkg._id });
    if (hasBookings) {
      // Soft archive to protect historical booking records
      pkg.isArchived = true;
      pkg.publishedStatus = false;
      await pkg.save();
      return sendSuccess(
        res,
        { id: String(pkg._id), archived: true },
        "Package archived to preserve existing booking records"
      );
    }

    await CateringPackageModel.findByIdAndDelete(pkg._id);
    return sendSuccess(
      res,
      { id: String(pkg._id), archived: false },
      "Package deleted successfully"
    );
  })
);

export default router;
