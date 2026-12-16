import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export type ManagerApprovalStatus = "Pending" | "Approved" | "Rejected";

export interface IManagerProfile extends Document {
  user: Types.ObjectId;
  businessName: string;
  businessDescription: string;
  contactNumber: string;
  address: string;
  businessImage: string;
  approvalStatus: ManagerApprovalStatus;
  activeStatus: boolean;
  rejectionReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const managerProfileSchema = new Schema<IManagerProfile>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    businessName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    businessDescription: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    contactNumber: {
      type: String,
      required: true,
      trim: true,
      maxlength: 30,
    },
    address: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    businessImage: {
      type: String,
      default: "",
      trim: true,
    },
    approvalStatus: {
      type: String,
      enum: ["Pending", "Approved", "Rejected"],
      default: "Pending",
      required: true,
    },
    activeStatus: {
      type: Boolean,
      default: false,
      required: true,
    },
    rejectionReason: {
      type: String,
      default: "",
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

managerProfileSchema.index({ approvalStatus: 1, activeStatus: 1 });

export const ManagerProfileModel: Model<IManagerProfile> =
  mongoose.models.ManagerProfile ||
  mongoose.model<IManagerProfile>("ManagerProfile", managerProfileSchema);
