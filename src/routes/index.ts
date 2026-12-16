import { Router } from "express";
import aiRoutes from "../modules/ai/ai.routes.js";
import analyticsRoutes from "../modules/analytics/analytics.routes.js";
import bookingRoutes from "../modules/bookings/booking.routes.js";
import categoryRoutes from "../modules/categories/category.routes.js";
import managerRoutes from "../modules/managers/manager.routes.js";
import notificationRoutes from "../modules/notifications/notification.routes.js";
import packageRoutes from "../modules/packages/package.routes.js";
import paymentRoutes from "../modules/payments/payment.routes.js";
import reviewRoutes from "../modules/reviews/review.routes.js";
import uploadRoutes from "../modules/uploads/upload.routes.js";
import userRoutes from "../modules/users/user.routes.js";

const router = Router();

router.use("/users", userRoutes);
router.use("/managers", managerRoutes);
router.use("/categories", categoryRoutes);
router.use("/packages", packageRoutes);
router.use("/bookings", bookingRoutes);
router.use("/payments", paymentRoutes);
router.use("/reviews", reviewRoutes);
router.use("/notifications", notificationRoutes);
router.use("/analytics", analyticsRoutes);
router.use("/ai", aiRoutes);
router.use("/uploads", uploadRoutes);

export default router;
