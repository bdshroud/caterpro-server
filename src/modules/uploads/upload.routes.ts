import { Router } from "express";
import multer from "multer";
import { uploadImageBuffer } from "../../config/cloudinary.js";
import { requireAuth } from "../../middleware/auth.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { BadRequestError } from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";

const router = Router();

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(new BadRequestError("Only JPEG, PNG, and WebP images are allowed"));
      return;
    }
    cb(null, true);
  },
});

router.post(
  "/image",
  requireAuth,
  upload.single("image"),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new BadRequestError("Please provide an image file under the 'image' field");
    }

    const folderParam =
      typeof req.body?.folder === "string" && /^[a-z0-9/_-]+$/i.test(req.body.folder)
        ? `caterpro/${req.body.folder}`
        : "caterpro/uploads";

    const result = await uploadImageBuffer(req.file.buffer, folderParam);
    return sendSuccess(res, result, "Image uploaded successfully", 201);
  })
);

export default router;
