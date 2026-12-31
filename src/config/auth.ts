import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { APIError } from "better-auth/api";
import type { Db, MongoClient } from "mongodb";
import { authCookieSameSite, env, trustedOrigins } from "./env.js";
import { UserModel } from "../modules/users/user.model.js";

function createAuthInstance(db: Db, client: MongoClient) {
  const isProd = env.NODE_ENV === "production";
  const hasGoogle = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

  return betterAuth({
    appName: "CaterPro",
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins,
    database: mongodbAdapter(db, {
      client,
      transaction: env.MONGODB_USE_TRANSACTIONS,
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
    },
    ...(hasGoogle
      ? {
          socialProviders: {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            },
          },
        }
      : {}),
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "customer",
          input: false,
          returned: true,
        },
        isMasterAdmin: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
          returned: true,
        },
        phone: {
          type: "string",
          required: false,
          input: true,
          returned: true,
        },
        accountStatus: {
          type: "string",
          required: false,
          defaultValue: "Active",
          input: false,
          returned: true,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            return {
              data: {
                ...user,
                role: "customer",
                isMasterAdmin: false,
                accountStatus: "Active",
              },
            };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const dbUser = await UserModel.findById(session.userId)
              .select("accountStatus")
              .lean();
            if (dbUser && dbUser.accountStatus === "Suspended") {
              throw new APIError("FORBIDDEN", {
                message: "Your account has been suspended. Please contact support.",
              });
            }
          },
        },
      },
    },
    advanced: {
      useSecureCookies: isProd,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProd,
        sameSite: authCookieSameSite,
      },
    },
    plugins: [
      jwt({
        jwt: {
          issuer: env.BETTER_AUTH_URL,
          audience: env.BETTER_AUTH_URL,
          expirationTime: "15m",
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            role: (user as Record<string, unknown>).role ?? "customer",
            isMasterAdmin: Boolean(
              (user as Record<string, unknown>).isMasterAdmin
            ),
          }),
        },
      }),
    ],
  });
}

export type AppAuth = ReturnType<typeof createAuthInstance>;

let authInstance: AppAuth | null = null;

export function initAuth(db: Db, client: MongoClient): AppAuth {
  authInstance = createAuthInstance(db, client);
  return authInstance;
}

export function getAuth(): AppAuth {
  if (!authInstance) {
    throw new Error("Auth has not been initialized. Connect database first.");
  }
  return authInstance;
}
