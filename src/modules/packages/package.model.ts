import mongoose, { Schema, type Document, type Model, type Types } from "mongoose";

export interface IMenuItem {
  _id?: Types.ObjectId;
  name: string;
  image: string;
  description: string;
  foodCategory: string;
  additionalInfo?: string;
}

export interface ICateringPackage extends Document {
  packageName: string;
  slug: string;
  description: string;
  category: Types.ObjectId;
  packageImages: string[];
  pricePerPerson: number;
  minimumGuests: number;
  includedMenuItems: IMenuItem[];
  additionalInfo?: string;
  manager: Types.ObjectId;
  managerProfile: Types.ObjectId;
  featuredStatus: boolean;
  publishedStatus: boolean;
  isArchived: boolean;
  averageRating: number;
  reviewCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export const menuItemSchema = new Schema<IMenuItem>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    image: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    foodCategory: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    additionalInfo: {
      type: String,
      default: "",
      trim: true,
      maxlength: 300,
    },
  },
  { _id: true }
);

const cateringPackageSchema = new Schema<ICateringPackage>(
  {
    packageName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 3000,
    },
    category: {
      type: Schema.Types.ObjectId,
      ref: "Category",
      required: true,
    },
    packageImages: {
      type: [String],
      required: true,
      validate: {
        validator: (arr: string[]) => Array.isArray(arr) && arr.length >= 1,
        message: "At least one package image is required",
      },
    },
    pricePerPerson: {
      type: Number,
      required: true,
      min: 1,
    },
    minimumGuests: {
      type: Number,
      required: true,
      min: 1,
    },
    includedMenuItems: {
      type: [menuItemSchema],
      required: true,
      validate: {
        validator: (arr: IMenuItem[]) => Array.isArray(arr) && arr.length >= 1,
        message: "At least one menu item is required",
      },
    },
    additionalInfo: {
      type: String,
      default: "",
      trim: true,
      maxlength: 2000,
    },
    manager: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    managerProfile: {
      type: Schema.Types.ObjectId,
      ref: "ManagerProfile",
      required: true,
    },
    featuredStatus: {
      type: Boolean,
      default: false,
      required: true,
    },
    publishedStatus: {
      type: Boolean,
      default: true,
      required: true,
    },
    isArchived: {
      type: Boolean,
      default: false,
      required: true,
    },
    averageRating: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },
    reviewCount: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

cateringPackageSchema.index({
  publishedStatus: 1,
  isArchived: 1,
  category: 1,
  pricePerPerson: 1,
});
cateringPackageSchema.index({ manager: 1, isArchived: 1, createdAt: -1 });
cateringPackageSchema.index({
  featuredStatus: 1,
  publishedStatus: 1,
  isArchived: 1,
});

export const CateringPackageModel: Model<ICateringPackage> =
  mongoose.models.CateringPackage ||
  mongoose.model<ICateringPackage>("CateringPackage", cateringPackageSchema);
