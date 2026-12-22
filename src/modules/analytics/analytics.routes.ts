import { Router } from "express";
import mongoose from "mongoose";
import {
  requireActiveManager,
  requireAuth,
  requireRoles,
} from "../../middleware/auth.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { sendSuccess } from "../../utils/response.js";
import { BookingModel } from "../bookings/booking.model.js";
import { ManagerProfileModel } from "../managers/manager.model.js";
import { CateringPackageModel } from "../packages/package.model.js";
import { PaymentModel } from "../payments/payment.model.js";
import { UserModel } from "../users/user.model.js";

const router = Router();

router.get(
  "/customer",
  requireAuth,
  asyncHandler(async (req, res) => {
    const customerId = new mongoose.Types.ObjectId(req.user!.id);

    const [bookingAgg, paidAgg, recentBookings] = await Promise.all([
      BookingModel.aggregate([
        { $match: { customer: customerId } },
        {
          $group: {
            _id: "$bookingStatus",
            count: { $sum: 1 },
          },
        },
      ]),
      PaymentModel.aggregate([
        { $match: { customer: customerId, transactionStatus: "Paid" } },
        {
          $group: {
            _id: null,
            totalPaid: { $sum: "$amount" },
            transactions: { $sum: 1 },
          },
        },
      ]),
      BookingModel.find({ customer: customerId })
        .populate("package", "packageName slug packageImages")
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);

    const statusCounts = new Map(
      bookingAgg.map((row) => [row._id as string, row.count as number])
    );

    const totalBookings = bookingAgg.reduce((acc, r) => acc + (r.count as number), 0);

    return sendSuccess(
      res,
      {
        kpis: {
          totalBookings,
          pendingRequests: statusCounts.get("Pending") ?? 0,
          confirmedBookings:
            (statusCounts.get("Approved") ?? 0) +
            (statusCounts.get("Confirmed") ?? 0),
          completedEvents: statusCounts.get("Completed") ?? 0,
          totalAmountPaid: paidAgg[0]?.totalPaid ?? 0,
        },
        recentBookings,
      },
      "Customer analytics retrieved"
    );
  })
);

router.get(
  "/manager",
  requireAuth,
  requireActiveManager,
  asyncHandler(async (req, res) => {
    const managerId = new mongoose.Types.ObjectId(req.user!.id);

    const [
      totalPackages,
      bookingStatusAgg,
      awaitingPaymentCount,
      revenueAgg,
      monthlyRevenueAgg,
      popularPackagesAgg,
    ] = await Promise.all([
      CateringPackageModel.countDocuments({
        manager: managerId,
        isArchived: false,
      }),
      BookingModel.aggregate([
        { $match: { manager: managerId } },
        { $group: { _id: "$bookingStatus", count: { $sum: 1 } } },
      ]),
      BookingModel.countDocuments({
        manager: managerId,
        bookingStatus: "Completed",
        paymentStatus: { $ne: "Paid" },
      }),
      PaymentModel.aggregate([
        { $match: { manager: managerId, transactionStatus: "Paid" } },
        {
          $group: {
            _id: null,
            totalRevenueReceived: { $sum: "$amount" },
            successfulTransactions: { $sum: 1 },
          },
        },
      ]),
      PaymentModel.aggregate([
        { $match: { manager: managerId, transactionStatus: "Paid" } },
        {
          $group: {
            _id: {
              $dateToString: {
                format: "%Y-%m",
                date: { $ifNull: ["$paymentTimestamp", "$createdAt"] },
              },
            },
            revenue: { $sum: "$amount" },
            transactions: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      BookingModel.aggregate([
        {
          $match: {
            manager: managerId,
            bookingStatus: { $nin: ["Rejected", "Cancelled"] },
          },
        },
        {
          $group: {
            _id: "$package",
            packageName: { $first: "$packageSnapshot.packageName" },
            bookings: { $sum: 1 },
            guests: { $sum: "$guestCount" },
            verifiedRevenue: {
              $sum: {
                $cond: [
                  { $eq: ["$paymentStatus", "Paid"] },
                  "$totalBookingAmount",
                  0,
                ],
              },
            },
          },
        },
        { $sort: { bookings: -1, verifiedRevenue: -1 } },
        { $limit: 5 },
      ]),
    ]);

    const statusMap = new Map(
      bookingStatusAgg.map((r) => [r._id as string, r.count as number])
    );
    const totalBookings = bookingStatusAgg.reduce(
      (acc, r) => acc + (r.count as number),
      0
    );

    return sendSuccess(
      res,
      {
        kpis: {
          totalPackages,
          totalBookings,
          bookingRequests: statusMap.get("Pending") ?? 0,
          confirmedBookings:
            (statusMap.get("Approved") ?? 0) +
            (statusMap.get("Confirmed") ?? 0),
          completedEvents: statusMap.get("Completed") ?? 0,
          completedAwaitingPayment: awaitingPaymentCount,
          totalRevenueReceived: revenueAgg[0]?.totalRevenueReceived ?? 0,
          successfulTransactions: revenueAgg[0]?.successfulTransactions ?? 0,
        },
        monthlyRevenue: monthlyRevenueAgg.map((m) => ({
          month: m._id,
          revenue: m.revenue,
          transactions: m.transactions,
        })),
        bookingStatusDistribution: bookingStatusAgg.map((s) => ({
          status: s._id,
          count: s.count,
        })),
        mostPopularPackages: popularPackagesAgg.map((p) => ({
          packageId: String(p._id),
          packageName: p.packageName,
          bookings: p.bookings,
          guests: p.guests,
          revenue: p.verifiedRevenue,
        })),
      },
      "Manager analytics retrieved"
    );
  })
);

router.get(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  asyncHandler(async (_req, res) => {
    const [
      totalCustomers,
      totalManagers,
      approvedManagers,
      pendingManagers,
      totalPackages,
      bookingStatusAgg,
      paymentStatusAgg,
      revenueAgg,
      monthlyRevenueAgg,
      popularPackagesAgg,
    ] = await Promise.all([
      UserModel.countDocuments({ role: "customer" }),
      ManagerProfileModel.countDocuments({}),
      ManagerProfileModel.countDocuments({
        approvalStatus: "Approved",
        activeStatus: true,
      }),
      ManagerProfileModel.countDocuments({ approvalStatus: "Pending" }),
      CateringPackageModel.countDocuments({ isArchived: false }),
      BookingModel.aggregate([
        { $group: { _id: "$bookingStatus", count: { $sum: 1 } } },
      ]),
      PaymentModel.aggregate([
        {
          $group: {
            _id: "$transactionStatus",
            count: { $sum: 1 },
            amount: { $sum: "$amount" },
          },
        },
      ]),
      PaymentModel.aggregate([
        { $match: { transactionStatus: "Paid" } },
        {
          $group: {
            _id: null,
            totalRevenueReceived: { $sum: "$amount" },
            successfulTransactions: { $sum: 1 },
          },
        },
      ]),
      PaymentModel.aggregate([
        { $match: { transactionStatus: "Paid" } },
        {
          $group: {
            _id: {
              $dateToString: {
                format: "%Y-%m",
                date: { $ifNull: ["$paymentTimestamp", "$createdAt"] },
              },
            },
            revenue: { $sum: "$amount" },
            transactions: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      BookingModel.aggregate([
        {
          $match: {
            bookingStatus: { $nin: ["Rejected", "Cancelled"] },
          },
        },
        {
          $group: {
            _id: "$package",
            packageName: { $first: "$packageSnapshot.packageName" },
            bookings: { $sum: 1 },
            verifiedRevenue: {
              $sum: {
                $cond: [
                  { $eq: ["$paymentStatus", "Paid"] },
                  "$totalBookingAmount",
                  0,
                ],
              },
            },
          },
        },
        { $sort: { bookings: -1, verifiedRevenue: -1 } },
        { $limit: 5 },
      ]),
    ]);

    const bookingMap = new Map(
      bookingStatusAgg.map((r) => [r._id as string, r.count as number])
    );
    const totalBookings = bookingStatusAgg.reduce(
      (acc, r) => acc + (r.count as number),
      0
    );

    return sendSuccess(
      res,
      {
        kpis: {
          totalCustomers,
          totalManagers,
          approvedManagers,
          pendingManagers,
          totalPackages,
          totalBookings,
          completedEvents: bookingMap.get("Completed") ?? 0,
          totalRevenueReceived: revenueAgg[0]?.totalRevenueReceived ?? 0,
          successfulTransactions: revenueAgg[0]?.successfulTransactions ?? 0,
        },
        monthlyRevenue: monthlyRevenueAgg.map((m) => ({
          month: m._id,
          revenue: m.revenue,
          transactions: m.transactions,
        })),
        paymentStatusDistribution: paymentStatusAgg.map((p) => ({
          status: p._id,
          count: p.count,
          amount: p.amount,
        })),
        bookingStatusDistribution: bookingStatusAgg.map((b) => ({
          status: b._id,
          count: b.count,
        })),
        mostPopularPackages: popularPackagesAgg.map((p) => ({
          packageId: String(p._id),
          packageName: p.packageName,
          bookings: p.bookings,
          revenue: p.verifiedRevenue,
        })),
      },
      "Admin analytics retrieved"
    );
  })
);

export default router;
