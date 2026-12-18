import { getAuth } from "../config/auth.js";
import { env } from "../config/env.js";
import { UserModel } from "../modules/users/user.model.js";

export async function bootstrapAdmin(): Promise<void> {
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) {
    console.info(
      "[Bootstrap] Skipping admin seed: ADMIN_EMAIL or ADMIN_PASSWORD not configured."
    );
    return;
  }

  const normalizedEmail = env.ADMIN_EMAIL.toLowerCase().trim();
  const existing = await UserModel.findOne({ email: normalizedEmail });

  if (!existing) {
    await getAuth().api.signUpEmail({
      body: {
        name: env.ADMIN_NAME || "CaterPro Administrator",
        email: normalizedEmail,
        password: env.ADMIN_PASSWORD,
      },
    });
  }

  await UserModel.updateOne(
    { email: normalizedEmail },
    {
      $set: {
        role: "admin",
        isMasterAdmin: true,
        accountStatus: "Active",
        emailVerified: true,
      },
    }
  );

  console.info(
    `[Bootstrap] Master Admin account verified for ${normalizedEmail}`
  );
}
