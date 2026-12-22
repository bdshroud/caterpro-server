import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import {
  requireActiveManager,
  requireAuth,
  requireRoles,
} from "../../middleware/auth.js";
import { validateRequest } from "../../middleware/validate.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/errors.js";
import { sendSuccess } from "../../utils/response.js";
import { escapeRegex } from "../../utils/slugify.js";
import { BookingModel } from "../bookings/booking.model.js";
import { createNotification } from "../notifications/notification.service.js";
import { PaymentModel } from "./payment.model.js";

const router = Router();

const initiatePaymentSchema = z.object({
  bookingId: z.string().regex(/^[a-fA-F0-9]{24}$/, "Invalid booking ID"),
});

const verifyQueryOrBodySchema = z.object({
  tran_id: z.string().trim().min(1).optional(),
  val_id: z.string().trim().min(1).optional(),
});

const adminTransactionsQuerySchema = z.object({
  transactionStatus: z
    .enum(["Pending", "Paid", "Failed", "Cancelled", "Refunded", "all"])
    .optional()
    .default("all"),
  search: z.string().trim().optional().default(""),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

function getSslBaseUrl(): string {
  return env.SSL_IS_SANDBOX
    ? "https://sandbox.sslcommerz.com"
    : "https://securepay.sslcommerz.com";
}

function isSslConfigured(): boolean {
  return Boolean(env.SSL_STORE_ID && env.SSL_STORE_PASSWORD);
}

interface SslValidationResponse {
  status?: string;
  tran_id?: string;
  val_id?: string;
  amount?: string | number;
  currency?: string;
  bank_tran_id?: string;
  card_type?: string;
  card_issuer?: string;
  card_brand?: string;
  tran_date?: string;
  risk_level?: string;
  risk_title?: string;
}

export async function verifyAndFinalizeSslPayment(
  valId: string,
  tranId: string
): Promise<{ alreadyPaid: boolean; bookingId: string; transactionId: string }> {
  if (!isSslConfigured()) {
    throw new AppError(
      "SSLCommerz store credentials are not configured",
      503,
      "PAYMENT_GATEWAY_NOT_CONFIGURED"
    );
  }

  const payment = await PaymentModel.findOne({ transactionId: tranId });
  if (!payment) {
    throw new NotFoundError("Payment transaction not found");
  }

  if (payment.transactionStatus === "Paid") {
    return {
      alreadyPaid: true,
      bookingId: String(payment.booking),
      transactionId: payment.transactionId,
    };
  }

  const booking = await BookingModel.findById(payment.booking);
  if (!booking) {
    throw new NotFoundError("Associated booking not found");
  }

  if (booking.bookingStatus !== "Completed") {
    throw new BadRequestError(
      "Cannot verify payment for an event that is not Completed"
    );
  }

  if (booking.paymentStatus === "Paid") {
    throw new ConflictError("Booking has already been paid");
  }

  const validationUrl = `${getSslBaseUrl()}/validator/api/validationserverAPI.php?val_id=${encodeURIComponent(
    valId
  )}&store_id=${encodeURIComponent(env.SSL_STORE_ID)}&store_passwd=${encodeURIComponent(
    env.SSL_STORE_PASSWORD
  )}&format=json`;

  const response = await fetch(validationUrl, { method: "GET" });
  if (!response.ok) {
    throw new AppError(
      "Failed to communicate with SSLCommerz Validation API",
      502,
      "PAYMENT_VERIFICATION_FAILED"
    );
  }

  const validation = (await response.json()) as SslValidationResponse;

  const isStatusValid =
    validation.status === "VALID" || validation.status === "VALIDATED";
  const isTranIdMatch = validation.tran_id === payment.transactionId;
  const validatedAmount = Number(validation.amount);
  const isAmountMatch =
    Number.isFinite(validatedAmount) &&
    Math.abs(validatedAmount - payment.amount) < 0.01;
  const isCurrencyMatch = (validation.currency || "BDT") === payment.currency;

  if (!isStatusValid || !isTranIdMatch || !isAmountMatch || !isCurrencyMatch) {
    await PaymentModel.findOneAndUpdate(
      { _id: payment._id, transactionStatus: "Pending" },
      {
        $set: {
          transactionStatus: "Failed",
          verificationDetails: {
            reason: "Gateway verification mismatch",
            status: validation.status,
            tran_id: validation.tran_id,
            amount: validation.amount,
            currency: validation.currency,
          },
        },
        $unset: { activePaymentKey: 1 },
      }
    );
    throw new BadRequestError(
      "Payment verification failed: transaction details did not match gateway records"
    );
  }

  // Atomic conditional update to prevent double payment across concurrent callbacks
  const updatedPayment = await PaymentModel.findOneAndUpdate(
    { _id: payment._id, transactionStatus: "Pending" },
    {
      $set: {
        transactionStatus: "Paid",
        gatewayTransactionRef: validation.val_id || valId,
        paymentMethod:
          validation.card_type || validation.card_issuer || "SSLCommerz",
        paymentTimestamp: new Date(),
        verificationDetails: {
          status: validation.status,
          val_id: validation.val_id,
          bank_tran_id: validation.bank_tran_id,
          card_type: validation.card_type,
          card_issuer: validation.card_issuer,
          card_brand: validation.card_brand,
          tran_date: validation.tran_date,
          risk_title: validation.risk_title,
        },
      },
      $unset: { activePaymentKey: 1 },
    },
    { returnDocument: "after" }
  );

  if (!updatedPayment) {
    return {
      alreadyPaid: true,
      bookingId: String(payment.booking),
      transactionId: payment.transactionId,
    };
  }

  await BookingModel.findOneAndUpdate(
    { _id: booking._id, paymentStatus: { $ne: "Paid" } },
    { $set: { paymentStatus: "Paid" } }
  );

  await Promise.all([
    createNotification({
      userId: booking.customer,
      title: "Payment Confirmed",
      message: `Your payment of ${payment.amount.toLocaleString()} BDT (Ref: ${payment.transactionId}) for "${booking.packageSnapshot.packageName}" has been verified.`,
      notificationType: "PAYMENT_SUCCEEDED",
      relatedBookingId: booking._id,
    }),
    createNotification({
      userId: booking.manager,
      title: "Payment Received",
      message: `Verified payment of ${payment.amount.toLocaleString()} BDT received for "${booking.packageSnapshot.packageName}" (Ref: ${payment.transactionId}).`,
      notificationType: "PAYMENT_SUCCEEDED",
      relatedBookingId: booking._id,
    }),
  ]);

  return {
    alreadyPaid: false,
    bookingId: String(booking._id),
    transactionId: payment.transactionId,
  };
}

router.post(
  "/initiate",
  requireAuth,
  validateRequest({ body: initiatePaymentSchema }),
  asyncHandler(async (req, res) => {
    const { bookingId } = req.body as z.infer<typeof initiatePaymentSchema>;

    const booking = await BookingModel.findById(bookingId);
    if (!booking) {
      throw new NotFoundError("Booking not found");
    }

    if (String(booking.customer) !== req.user!.id) {
      throw new ForbiddenError("You can only pay for your own bookings");
    }

    if (booking.bookingStatus !== "Completed") {
      throw new BadRequestError(
        "Payment is only permitted after the catering event is marked Completed"
      );
    }

    if (booking.paymentStatus === "Paid") {
      throw new ConflictError("This booking has already been paid");
    }

    const alreadyPaid = await PaymentModel.exists({
      booking: booking._id,
      transactionStatus: "Paid",
    });
    if (alreadyPaid) {
      throw new ConflictError("A verified payment already exists for this booking");
    }

    const alreadyPending = await PaymentModel.exists({
      booking: booking._id,
      transactionStatus: "Pending",
    });
    if (alreadyPending) {
      throw new ConflictError(
        "A pending payment session already exists for this booking"
      );
    }

    if (!isSslConfigured()) {
      throw new AppError(
        "SSLCommerz sandbox credentials (SSL_STORE_ID and SSL_STORE_PASSWORD) are not configured on the server. Payment session cannot be initiated without valid gateway credentials.",
        503,
        "PAYMENT_GATEWAY_NOT_CONFIGURED"
      );
    }

    const transactionId = `CP-${Date.now()}-${crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase()}`;

    // Authoritative amount always comes from the database booking record
    const authoritativeAmount = booking.totalBookingAmount;

    const payment = await PaymentModel.create({
      booking: booking._id,
      customer: booking.customer,
      manager: booking.manager,
      transactionId,
      amount: authoritativeAmount,
      currency: "BDT",
      paymentGateway: "SSLCommerz",
      paymentMethod: "Pending",
      transactionStatus: "Pending",
      activePaymentKey: String(booking._id),
    });

    const callbackBase = `${env.BETTER_AUTH_URL}/api/payments/sslcommerz`;
    const params = new URLSearchParams({
      store_id: env.SSL_STORE_ID,
      store_passwd: env.SSL_STORE_PASSWORD,
      total_amount: String(authoritativeAmount),
      currency: "BDT",
      tran_id: transactionId,
      success_url: `${callbackBase}/success`,
      fail_url: `${callbackBase}/fail`,
      cancel_url: `${callbackBase}/cancel`,
      ipn_url: `${callbackBase}/ipn`,
      shipping_method: "NO",
      product_name: booking.packageSnapshot.packageName.slice(0, 100),
      product_category: "Catering",
      product_profile: "general",
      cus_name: req.user!.name,
      cus_email: req.user!.email,
      cus_add1: booking.eventLocation.slice(0, 100),
      cus_city: "Dhaka",
      cus_country: "Bangladesh",
      cus_phone: req.user!.phone || "01700000000",
    });

    let sslData: {
      status?: string;
      GatewayPageURL?: string;
      sessionkey?: string;
      failedreason?: string;
    };

    try {
      const response = await fetch(`${getSslBaseUrl()}/gwprocess/v4/api.php`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      sslData = (await response.json()) as typeof sslData;
    } catch {
      payment.transactionStatus = "Failed";
      await payment.save();
      throw new AppError(
        "Unable to reach SSLCommerz payment gateway",
        502,
        "PAYMENT_GATEWAY_UNREACHABLE"
      );
    }

    if (sslData.status !== "SUCCESS" || !sslData.GatewayPageURL) {
      payment.transactionStatus = "Failed";
      payment.verificationDetails = {
        reason: sslData.failedreason || "Session initialization failed",
      };
      await payment.save();
      throw new AppError(
        sslData.failedreason || "Failed to initialize SSLCommerz payment session",
        502,
        "PAYMENT_INIT_FAILED"
      );
    }

    payment.sessionKey = sslData.sessionkey || "";
    await payment.save();

    return sendSuccess(
      res,
      {
        gatewayUrl: sslData.GatewayPageURL,
        transactionId: payment.transactionId,
        amount: authoritativeAmount,
        currency: "BDT",
      },
      "SSLCommerz payment session created",
      201
    );
  })
);

async function handleSslSuccessCallback(req: {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
}) {
  const raw = { ...req.query, ...req.body };
  const parsed = verifyQueryOrBodySchema.safeParse(raw);
  const tranId = parsed.success ? parsed.data.tran_id : undefined;
  const valId = parsed.success ? parsed.data.val_id : undefined;

  if (!tranId || !valId) {
    return `${env.CLIENT_URL}/payment/fail?reason=missing_verification_params`;
  }

  try {
    const result = await verifyAndFinalizeSslPayment(valId, tranId);
    return `${env.CLIENT_URL}/payment/success?tranId=${encodeURIComponent(
      result.transactionId
    )}&bookingId=${encodeURIComponent(result.bookingId)}`;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "verification_failed";
    return `${env.CLIENT_URL}/payment/fail?tranId=${encodeURIComponent(
      tranId
    )}&reason=${encodeURIComponent(message)}`;
  }
}

router.post(
  "/sslcommerz/success",
  asyncHandler(async (req, res) => {
    const redirectUrl = await handleSslSuccessCallback(req);
    return res.redirect(303, redirectUrl);
  })
);

router.get(
  "/sslcommerz/success",
  asyncHandler(async (req, res) => {
    const redirectUrl = await handleSslSuccessCallback(req);
    return res.redirect(303, redirectUrl);
  })
);

router.post(
  "/sslcommerz/ipn",
  asyncHandler(async (req, res) => {
    const tranId = typeof req.body?.tran_id === "string" ? req.body.tran_id : "";
    const valId = typeof req.body?.val_id === "string" ? req.body.val_id : "";
    if (!tranId || !valId) {
      throw new BadRequestError("Missing tran_id or val_id in IPN payload");
    }
    const result = await verifyAndFinalizeSslPayment(valId, tranId);
    return sendSuccess(res, result, "IPN verified");
  })
);

async function handleSslFailureOrCancel(
  req: { body?: Record<string, unknown>; query?: Record<string, unknown> },
  kind: "Failed" | "Cancelled"
) {
  const raw = { ...req.query, ...req.body };
  const tranId = typeof raw.tran_id === "string" ? raw.tran_id.trim() : "";

  if (tranId) {
    const payment = await PaymentModel.findOneAndUpdate(
      { transactionId: tranId, transactionStatus: "Pending" },
      {
        $set: { transactionStatus: kind },
        $unset: { activePaymentKey: 1 },
      },
      { returnDocument: "after" }
    );

    if (payment && kind === "Failed") {
      await BookingModel.findOneAndUpdate(
        { _id: payment.booking, paymentStatus: { $ne: "Paid" } },
        { $set: { paymentStatus: "Failed" } }
      );
    }
  }

  const targetPath = kind === "Failed" ? "fail" : "cancel";
  return `${env.CLIENT_URL}/payment/${targetPath}${
    tranId ? `?tranId=${encodeURIComponent(tranId)}` : ""
  }`;
}

router.post(
  "/sslcommerz/fail",
  asyncHandler(async (req, res) => {
    const redirectUrl = await handleSslFailureOrCancel(req, "Failed");
    return res.redirect(303, redirectUrl);
  })
);

router.get(
  "/sslcommerz/fail",
  asyncHandler(async (req, res) => {
    const redirectUrl = await handleSslFailureOrCancel(req, "Failed");
    return res.redirect(303, redirectUrl);
  })
);

router.post(
  "/sslcommerz/cancel",
  asyncHandler(async (req, res) => {
    const redirectUrl = await handleSslFailureOrCancel(req, "Cancelled");
    return res.redirect(303, redirectUrl);
  })
);

router.get(
  "/sslcommerz/cancel",
  asyncHandler(async (req, res) => {
    const redirectUrl = await handleSslFailureOrCancel(req, "Cancelled");
    return res.redirect(303, redirectUrl);
  })
);

router.get(
  "/my-payments",
  requireAuth,
  asyncHandler(async (req, res) => {
    const payments = await PaymentModel.find({ customer: req.user!.id })
      .populate(
        "booking",
        "eventType eventDate eventLocation guestCount bookingStatus paymentStatus packageSnapshot.packageName"
      )
      .sort({ createdAt: -1 })
      .lean();

    return sendSuccess(res, payments, "Customer payment history retrieved");
  })
);

router.get(
  "/manager",
  requireAuth,
  requireActiveManager,
  asyncHandler(async (req, res) => {
    const [payments, awaitingPaymentBookings] = await Promise.all([
      PaymentModel.find({ manager: req.user!.id })
        .populate("customer", "name email phone")
        .populate(
          "booking",
          "eventType eventDate guestCount bookingStatus packageSnapshot.packageName"
        )
        .sort({ createdAt: -1 })
        .lean(),
      BookingModel.find({
        manager: req.user!.id,
        bookingStatus: "Completed",
        paymentStatus: { $ne: "Paid" },
      })
        .populate("customer", "name email phone")
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    const totalReceivedRevenue = payments
      .filter((p) => p.transactionStatus === "Paid")
      .reduce((acc, p) => acc + p.amount, 0);

    return sendSuccess(
      res,
      {
        payments,
        awaitingPaymentBookings,
        summary: {
          totalReceivedRevenue,
          successfulTransactions: payments.filter(
            (p) => p.transactionStatus === "Paid"
          ).length,
          pendingPaymentsCount: awaitingPaymentBookings.length,
        },
      },
      "Manager payment records retrieved"
    );
  })
);

router.get(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  validateRequest({ query: adminTransactionsQuerySchema }),
  asyncHandler(async (req, res) => {
    const { transactionStatus, search, page, limit } =
      req.validatedQuery as z.infer<typeof adminTransactionsQuerySchema>;

    const filter: Record<string, unknown> = {};
    if (transactionStatus !== "all") {
      filter.transactionStatus = transactionStatus;
    }
    if (search) {
      const safe = escapeRegex(search);
      filter.$or = [
        { transactionId: { $regex: safe, $options: "i" } },
        { gatewayTransactionRef: { $regex: safe, $options: "i" } },
      ];
    }

    const skip = (page - 1) * limit;
    const [payments, total, stats, awaitingPaymentBookings] = await Promise.all([
      PaymentModel.find(filter)
        .populate("customer", "name email")
        .populate("manager", "name email")
        .populate("booking", "eventType eventDate packageSnapshot.packageName")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PaymentModel.countDocuments(filter),
      PaymentModel.aggregate([
        {
          $group: {
            _id: "$transactionStatus",
            count: { $sum: 1 },
            amount: { $sum: "$amount" },
          },
        },
      ]),
      BookingModel.find({
        bookingStatus: "Completed",
        paymentStatus: { $ne: "Paid" },
      })
        .populate("customer", "name email phone")
        .populate("manager", "name email")
        .sort({ updatedAt: -1 })
        .limit(50)
        .lean(),
    ]);

    return sendSuccess(
      res,
      { payments, stats, awaitingPaymentBookings },
      "Platform transactions retrieved",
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

export default router;
