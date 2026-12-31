import {
  createLocalJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
} from "jose";
import { getAuth } from "../config/auth.js";
import { env } from "../config/env.js";
import { UnauthorizedError } from "../utils/errors.js";

const ALLOWED_ALGS = ["EdDSA", "RS256", "ES256", "ES512", "PS256"];
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedJwks {
  keySet: JSONWebKeySet;
  fetchedAt: number;
}

let cachedJwks: CachedJwks | null = null;

export function clearJwksCache(): void {
  cachedJwks = null;
}

async function loadJwks(forceRefresh = false): Promise<JSONWebKeySet> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedJwks &&
    now - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS
  ) {
    return cachedJwks.keySet;
  }

  let keySet: JSONWebKeySet;
  try {
    keySet = await getAuth().api.getJwks();
  } catch {
    throw new UnauthorizedError("Authentication signing keys are unavailable");
  }
  if (!keySet || !Array.isArray(keySet.keys) || keySet.keys.length === 0) {
    throw new UnauthorizedError("Authentication signing keys are unavailable");
  }

  cachedJwks = { keySet, fetchedAt: now };
  return keySet;
}

export interface VerifiedJwtPayload extends JWTPayload {
  sub: string;
  id?: string;
  email?: string;
  name?: string;
  role?: string;
}

export async function verifyBetterAuthJwt(
  token: string
): Promise<VerifiedJwtPayload> {
  if (!token || token.split(".").length !== 3) {
    throw new UnauthorizedError("Malformed authentication token");
  }

  let header;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    throw new UnauthorizedError("Invalid token header");
  }

  if (!header.alg || header.alg.toLowerCase() === "none") {
    throw new UnauthorizedError("Unsupported token signature algorithm");
  }

  if (!ALLOWED_ALGS.includes(header.alg)) {
    throw new UnauthorizedError("Unsupported token signature algorithm");
  }

  if (!header.kid) {
    throw new UnauthorizedError("Token missing key identifier");
  }

  let keySet = await loadJwks(false);
  const hasKid = keySet.keys.some((k) => k.kid === header.kid);
  if (!hasKid) {
    keySet = await loadJwks(true);
  }

  try {
    const localJwkSet = createLocalJWKSet(keySet);
    const { payload } = await jwtVerify(token, localJwkSet, {
      issuer: env.BETTER_AUTH_URL,
      audience: env.BETTER_AUTH_URL,
      algorithms: ALLOWED_ALGS,
    });

    if (!payload.sub || typeof payload.sub !== "string") {
      throw new UnauthorizedError("Token missing subject claim");
    }

    return payload as VerifiedJwtPayload;
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    const errCode = (err as { code?: string })?.code;
    if (errCode === "ERR_JWT_EXPIRED") {
      throw new UnauthorizedError("Authentication token has expired");
    }
    throw new UnauthorizedError("Invalid or unverified authentication token");
  }
}
