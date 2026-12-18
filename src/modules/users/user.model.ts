import mongoose, { Schema, type Document, type Model } from "mongoose";
import type { AccountStatus, UserRole } from "../../types/auth.types.js";

export interface IUser extends Document {
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string | null;
  phone?: string | null;
  role: UserRole;
  isMasterAdmin: boolean;
  accountStatus: AccountStatus;
  wishlist: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    image: {
      type: String,
      default: null,
    },
    phone: {
      type: String,
      default: null,
      trim: true,
    },
    role: {
      type: String,
      enum: ["customer", "manager", "admin"],
      default: "customer",
      required: true,
    },
    isMasterAdmin: {
      type: Boolean,
      default: false,
    },
    accountStatus: {
      type: String,
      enum: ["Active", "Suspended"],
      default: "Active",
      required: true,
    },
    wishlist: {
      type: [Schema.Types.ObjectId],
      ref: "CateringPackage",
      default: [],
    },
  },
  {
    collection: "user",
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        const obj = ret as unknown as Record<string, unknown>;
        obj.id = String(obj._id);
        delete obj.__v;
        return obj;
      },
    },
  }
);

userSchema.index({ role: 1, accountStatus: 1 });
userSchema.index({ name: 1 });

export const UserModel: Model<IUser> =
  mongoose.models.User || mongoose.model<IUser>("User", userSchema);
