import type { NextFunction, Request, Response } from "express";
import type { IncomingHttpHeaders } from "node:http";
import mongoose from "mongoose";
import { getAuth } from "../config/auth.js";
import { verifyBetterAuthJwt } from "../services/jwtVerifier.js";
import { UserModel } from "../modules/users/user.model.js";
import { ManagerProfileModel } from "../modules/managers/manager.model.js";
import type { UserRole } from "../types/auth.types.js";
import { ForbiddenError, UnauthorizedError } from "../utils/errors.js";

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

function toWebHeaders(headers: IncomingHttpHeaders): Headers {
  const webHeaders = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      webHeaders.set(name, value.join(", "));
    } else if (value !== undefined) {
      webHeaders.set(name, value);
    }
  }
  return webHeaders;
}

async function getSessionUserId(req: Request): Promise<string | null> {
  const session = await getAuth().api.getSession({
    headers: toWebHeaders(req.headers),
  });
  return session?.session.userId ?? null;
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    let userId: string;

    if (token) {
      const payload = await verifyBetterAuthJwt(token);
      if (!mongoose.isValidObjectId(payload.sub)) {
        throw new UnauthorizedError("Invalid authenticated user identifier");
      }
      userId = payload.sub;
    } else {
      const sessionUserId = await getSessionUserId(req);
      if (!sessionUserId) {
        throw new UnauthorizedError("Authentication token is required");
      }
      userId = sessionUserId;
    }

    if (!mongoose.isValidObjectId(userId)) {
      throw new UnauthorizedError("Invalid authenticated user identifier");
    }
    const user = await UserModel.findById(userId).lean();

    if (!user) {
      throw new UnauthorizedError("Authenticated user account no longer exists");
    }

    if (user.accountStatus === "Suspended") {
      throw new ForbiddenError("Your account is suspended. Contact an administrator.");
    }

    req.user = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      image: user.image ?? null,
      phone: user.phone ?? null,
      role: user.role ?? "customer",
      isMasterAdmin: Boolean(user.isMasterAdmin),
      accountStatus: user.accountStatus ?? "Active",
    };

    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);

  try {
    let userId: string | null = null;
    if (token) {
      const payload = await verifyBetterAuthJwt(token);
      if (mongoose.isValidObjectId(payload.sub)) {
        userId = payload.sub;
      }
    } else {
      userId = await getSessionUserId(req);
    }

    if (!userId) {
      next();
      return;
    }

    const user = await UserModel.findById(userId).lean();
    if (user && user.accountStatus === "Active") {
      req.user = {
        id: String(user._id),
        name: user.name,
        email: user.email,
        image: user.image ?? null,
        phone: user.phone ?? null,
        role: user.role ?? "customer",
        isMasterAdmin: Boolean(user.isMasterAdmin),
        accountStatus: user.accountStatus ?? "Active",
      };
    }
  } catch {
    // Guest fallback on optional endpoints when token is stale/absent
  }
  next();
}

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError("Authentication required"));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(
        new ForbiddenError(
          `Access restricted to: ${allowedRoles.join(", ")}`
        )
      );
      return;
    }

    next();
  };
}

export function requireMasterAdmin(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    next(new UnauthorizedError("Authentication required"));
    return;
  }

  if (req.user.role !== "admin" || !req.user.isMasterAdmin) {
    next(
      new ForbiddenError(
        "Master Administrator privileges are required for this operation"
      )
    );
    return;
  }

  next();
}

async function loadActiveManagerProfile(userId: string) {
  const profile = await ManagerProfileModel.findOne({ user: userId }).lean();
  if (!profile) {
    throw new ForbiddenError("Manager business profile not found");
  }

  if (profile.approvalStatus !== "Approved") {
    throw new ForbiddenError(
      `Your manager application status is ${profile.approvalStatus}. Admin approval is required.`
    );
  }

  if (!profile.activeStatus) {
    throw new ForbiddenError(
      "Your manager account is currently deactivated. Contact an administrator."
    );
  }

  return {
    id: String(profile._id),
    user: String(profile.user),
    businessName: profile.businessName,
    approvalStatus: profile.approvalStatus,
    activeStatus: profile.activeStatus,
  };
}

export async function requireActiveManager(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError("Authentication required");
    }

    if (req.user.role !== "manager") {
      throw new ForbiddenError("Manager role is required");
    }

    req.managerProfile = await loadActiveManagerProfile(req.user.id);
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireActiveManagerOrAdmin(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError("Authentication required");
    }

    if (req.user.role === "admin") {
      next();
      return;
    }

    if (req.user.role !== "manager") {
      throw new ForbiddenError("Manager or admin role is required");
    }

    req.managerProfile = await loadActiveManagerProfile(req.user.id);
    next();
  } catch (err) {
    next(err);
  }
}
