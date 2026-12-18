export type UserRole = "customer" | "manager" | "admin";
export type AccountStatus = "Active" | "Suspended";

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  phone?: string | null;
  role: UserRole;
  isMasterAdmin?: boolean;
  accountStatus: AccountStatus;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      managerProfile?: {
        id: string;
        user: string;
        businessName: string;
        approvalStatus: "Pending" | "Approved" | "Rejected";
        activeStatus: boolean;
      };
    }
  }
}
