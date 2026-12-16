import { Router } from "express";
import { z } from "zod";
import {
  optionalAuth,
  requireAuth,
  requireRoles,
} from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ConflictError, NotFoundError } from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { slugify } from "../../utils/slugify.js";
import { CateringPackageModel } from "../packages/package.model.js";
import { CategoryModel } from "./category.model.js";

const router = Router();

const categoryBodySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().min(10).max(500),
  image: z.string().trim().min(1, "Category image or icon is required").max(500),
  activeStatus: z.boolean().optional().default(true),
});

const updateCategorySchema = categoryBodySchema.partial();

const idParamSchema = z.object({
  id: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid category ID"),
});

router.get(
  "/",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const includeInactive =
      req.query.includeInactive === "true" && req.user?.role === "admin";

    const filter: Record<string, unknown> = includeInactive
      ? {}
      : { activeStatus: true };

    const [categories, packageCounts] = await Promise.all([
      CategoryModel.find(filter).sort({ name: 1 }).lean(),
      CateringPackageModel.aggregate([
        { $match: { publishedStatus: true, isArchived: false } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
      ]),
    ]);

    const countMap = new Map(
      packageCounts.map((item) => [String(item._id), item.count as number])
    );

    const result = categories.map((cat) => ({
      ...cat,
      packageCount: countMap.get(String(cat._id)) ?? 0,
    }));

    return sendSuccess(res, result, "Categories retrieved");
  })
);

router.post(
  "/",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ body: categoryBodySchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof categoryBodySchema>;
    const slug = slugify(body.name);

    const existing = await CategoryModel.findOne({
      $or: [{ slug }, { name: new RegExp(`^${body.name}$`, "i") }],
    });
    if (existing) {
      throw new ConflictError("A category with this name already exists");
    }

    const category = await CategoryModel.create({
      ...body,
      slug,
    });

    return sendSuccess(res, category, "Category created successfully", 201);
  })
);

router.patch(
  "/:id",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema, body: updateCategorySchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;
    const body = req.body as z.infer<typeof updateCategorySchema>;

    const updates: Record<string, unknown> = { ...body };
    if (body.name) {
      updates.slug = slugify(body.name);
    }

    const category = await CategoryModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: "after", runValidators: true }
    ).lean();

    if (!category) {
      throw new NotFoundError("Category not found");
    }

    return sendSuccess(res, category, "Category updated successfully");
  })
);

router.delete(
  "/:id",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const { id } = req.validatedParams as z.infer<typeof idParamSchema>;

    const pkgExists = await CateringPackageModel.exists({
      category: id,
      isArchived: false,
    });
    if (pkgExists) {
      throw new ConflictError(
        "Cannot delete a category with active packages. Deactivate it or reassign packages first."
      );
    }

    const deleted = await CategoryModel.findByIdAndDelete(id).lean();
    if (!deleted) {
      throw new NotFoundError("Category not found");
    }

    return sendSuccess(res, deleted, "Category deleted successfully");
  })
);

export default router;
