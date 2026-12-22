import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export type TransactionStatus =
  | "Pending"
  | "Paid"
  | "Failed"
  | "Cancelled"
  | "Refunded";

export interface IPayment extends Document {
  booking: Types.ObjectId;
  customer: Types.ObjectId;
  manager: Types.ObjectId;
  transactionId: string;
  amount: number;
  currency: string;
  paymentGateway: string;
  paymentMethod: string;
  transactionStatus: TransactionStatus;
  activePaymentKey?: string;
  gatewayTransactionRef: string;
  sessionKey: string;
  verificationDetails: Record<string, unknown> | null;
  paymentTimestamp: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    booking: {
      type: Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    manager: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    transactionId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 1,
    },
    currency: {
      type: String,
      default: "BDT",
      required: true,
    },
    paymentGateway: {
      type: String,
      default: "SSLCommerz",
      required: true,
    },
    paymentMethod: {
      type: String,
      default: "Pending",
      trim: true,
    },
    transactionStatus: {
      type: String,
      enum: ["Pending", "Paid", "Failed", "Cancelled", "Refunded"],
      default: "Pending",
      required: true,
    },
    activePaymentKey: {
      type: String,
      default: undefined,
      trim: true,
    },
    gatewayTransactionRef: {
      type: String,
      default: "",
      trim: true,
    },
    sessionKey: {
      type: String,
      default: "",
      trim: true,
    },
    verificationDetails: {
      type: Schema.Types.Mixed,
      default: null,
    },
    paymentTimestamp: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

paymentSchema.index({ booking: 1, createdAt: -1 });
paymentSchema.index({ customer: 1, createdAt: -1 });
paymentSchema.index({ manager: 1, transactionStatus: 1, createdAt: -1 });
paymentSchema.index(
  { booking: 1, transactionStatus: 1 },
  {
    unique: true,
    partialFilterExpression: { transactionStatus: "Paid" },
  }
);
paymentSchema.index(
  { activePaymentKey: 1 },
  {
    unique: true,
    partialFilterExpression: { activePaymentKey: { $exists: true } },
  }
);

export const PaymentModel: Model<IPayment> =
  mongoose.models.Payment ||
  mongoose.model<IPayment>("Payment", paymentSchema);
