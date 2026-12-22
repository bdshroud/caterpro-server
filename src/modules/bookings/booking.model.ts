import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";
import { menuItemSchema, type IMenuItem } from "../packages/package.model.js";

export type BookingStatus =
  | "Pending"
  | "Approved"
  | "Confirmed"
  | "Preparation"
  | "In Progress"
  | "Completed"
  | "Rejected"
  | "Cancelled";

export type PaymentStatus = "Pending" | "Paid" | "Failed" | "Refunded";

export interface IPackageSnapshot {
  packageName: string;
  slug: string;
  description: string;
  categoryName: string;
  packageImages: string[];
  pricePerPerson: number;
  minimumGuests: number;
  includedMenuItems: IMenuItem[];
  additionalInfo?: string;
}

export interface IBookingStatusHistory {
  status: BookingStatus;
  changedBy: Types.ObjectId;
  note?: string;
  changedAt: Date;
}

export interface IBookingManagerHistory {
  manager: Types.ObjectId;
  changedBy: Types.ObjectId;
  note?: string;
  changedAt: Date;
}

export interface IBooking extends Document {
  customer: Types.ObjectId;
  manager: Types.ObjectId;
  package: Types.ObjectId;
  packageSnapshot: IPackageSnapshot;
  eventType: string;
  eventDate: Date;
  eventLocation: string;
  guestCount: number;
  packagePriceSnapshot: number;
  totalBookingAmount: number;
  specialInstructions: string;
  bookingStatus: BookingStatus;
  paymentStatus: PaymentStatus;
  rejectionReason: string;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  approvalKey?: string;
  isFlagged: boolean;
  adminNotes: string;
  statusHistory: IBookingStatusHistory[];
  managerHistory: IBookingManagerHistory[];
  createdAt: Date;
  updatedAt: Date;
}

const packageSnapshotSchema = new Schema<IPackageSnapshot>(
  {
    packageName: { type: String, required: true },
    slug: { type: String, required: true },
    description: { type: String, required: true },
    categoryName: { type: String, required: true },
    packageImages: { type: [String], required: true },
    pricePerPerson: { type: Number, required: true },
    minimumGuests: { type: Number, required: true },
    includedMenuItems: { type: [menuItemSchema], required: true },
    additionalInfo: { type: String, default: "" },
  },
  { _id: false }
);

const bookingStatusHistorySchema = new Schema<IBookingStatusHistory>(
  {
    status: {
      type: String,
      enum: [
        "Pending",
        "Approved",
        "Confirmed",
        "Preparation",
        "In Progress",
        "Completed",
        "Rejected",
        "Cancelled",
      ],
      required: true,
    },
    changedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    note: { type: String, default: "" },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const bookingManagerHistorySchema = new Schema<IBookingManagerHistory>(
  {
    manager: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    changedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    note: { type: String, default: "" },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const bookingSchema = new Schema<IBooking>(
  {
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
    package: {
      type: Schema.Types.ObjectId,
      ref: "CateringPackage",
      required: true,
    },
    packageSnapshot: {
      type: packageSnapshotSchema,
      required: true,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    eventDate: {
      type: Date,
      required: true,
    },
    eventLocation: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    guestCount: {
      type: Number,
      required: true,
      min: 1,
    },
    packagePriceSnapshot: {
      type: Number,
      required: true,
      min: 1,
    },
    totalBookingAmount: {
      type: Number,
      required: true,
      min: 1,
    },
    specialInstructions: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1500,
    },
    bookingStatus: {
      type: String,
      enum: [
        "Pending",
        "Approved",
        "Confirmed",
        "Preparation",
        "In Progress",
        "Completed",
        "Rejected",
        "Cancelled",
      ],
      default: "Pending",
      required: true,
    },
    paymentStatus: {
      type: String,
      enum: ["Pending", "Paid", "Failed", "Refunded"],
      default: "Pending",
      required: true,
    },
    rejectionReason: {
      type: String,
      default: "",
      trim: true,
      maxlength: 500,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    reviewedAt: {
      type: Date,
    },
    approvalKey: {
      type: String,
      default: undefined,
    },
    isFlagged: {
      type: Boolean,
      default: false,
      required: true,
    },
    adminNotes: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1000,
    },
    statusHistory: {
      type: [bookingStatusHistorySchema],
      default: [],
    },
    managerHistory: {
      type: [bookingManagerHistorySchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

bookingSchema.index({ customer: 1, createdAt: -1 });
bookingSchema.index({ manager: 1, bookingStatus: 1, eventDate: 1 });
bookingSchema.index({ bookingStatus: 1, paymentStatus: 1 });
bookingSchema.index({ eventDate: 1 });
bookingSchema.index(
  { approvalKey: 1 },
  { unique: true, sparse: true }
);

export const BookingModel: Model<IBooking> =
  mongoose.models.Booking ||
  mongoose.model<IBooking>("Booking", bookingSchema);
