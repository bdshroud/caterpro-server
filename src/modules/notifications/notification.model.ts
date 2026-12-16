import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export type NotificationType =
  | "BOOKING_SUBMITTED"
  | "BOOKING_ACCEPTED"
  | "BOOKING_REJECTED"
  | "BOOKING_CANCELLED"
  | "EVENT_PROGRESS"
  | "EVENT_COMPLETED"
  | "PAYMENT_SUCCEEDED"
  | "MANAGER_STATUS"
  | "SYSTEM";

export interface INotification extends Document {
  user: Types.ObjectId;
  title: string;
  message: string;
  notificationType: NotificationType;
  relatedBooking?: Types.ObjectId | null;
  readStatus: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 600,
    },
    notificationType: {
      type: String,
      enum: [
        "BOOKING_SUBMITTED",
        "BOOKING_ACCEPTED",
        "BOOKING_REJECTED",
        "BOOKING_CANCELLED",
        "EVENT_PROGRESS",
        "EVENT_COMPLETED",
        "PAYMENT_SUCCEEDED",
        "MANAGER_STATUS",
        "SYSTEM",
      ],
      default: "SYSTEM",
      required: true,
    },
    relatedBooking: {
      type: Schema.Types.ObjectId,
      ref: "Booking",
      default: null,
    },
    readStatus: {
      type: Boolean,
      default: false,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

notificationSchema.index({ user: 1, readStatus: 1, createdAt: -1 });

export const NotificationModel: Model<INotification> =
  mongoose.models.Notification ||
  mongoose.model<INotification>("Notification", notificationSchema);
