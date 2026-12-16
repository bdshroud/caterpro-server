import type { Types } from "mongoose";
import {
  NotificationModel,
  type NotificationType,
} from "./notification.model.js";

interface CreateNotificationInput {
  userId: string | Types.ObjectId;
  title: string;
  message: string;
  notificationType: NotificationType;
  relatedBookingId?: string | Types.ObjectId | null;
}

export async function createNotification(input: CreateNotificationInput) {
  try {
    return await NotificationModel.create({
      user: input.userId,
      title: input.title,
      message: input.message,
      notificationType: input.notificationType,
      relatedBooking: input.relatedBookingId ?? null,
      readStatus: false,
    });
  } catch (err) {
    console.error("[NotificationError]", err);
    return null;
  }
}
