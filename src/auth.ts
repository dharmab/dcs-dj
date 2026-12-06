// Session tokens are HS256 JWTs. The signing key is a SHA-256 hash of the access password,
// so changing the password invalidates all sessions.

import { parseCookie, stringifySetCookie } from "cookie";
import { SignJWT, jwtVerify } from "jose";
import { timingSafeEqual } from "node:crypto";

const encoder = new TextEncoder();

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(s)),
  );
}

function signingKey(password: string): Promise<Uint8Array> {
  return sha256(`dcs-dj:${password}`);
}

/** Compares a password attempt to the password in constant time. */
export async function passwordMatches(
  attempt: string,
  password: string,
): Promise<boolean> {
  return timingSafeEqual(await sha256(attempt), await sha256(password));
}

/** Creates a session token for a server that expires at the given time in seconds since the epoch. */
export async function createToken(
  password: string,
  serverId: string,
  expiresAt: number,
): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(serverId)
    .setExpirationTime(expiresAt)
    .sign(await signingKey(password));
}

export async function verifyToken(
  token: string,
  password: string,
  serverId: string,
): Promise<boolean> {
  try {
    await jwtVerify(token, await signingKey(password), {
      algorithms: ["HS256"],
      audience: serverId,
      requiredClaims: ["exp"],
    });
    return true;
  } catch {
    return false;
  }
}

export function cookieName(serverId: string): string {
  return `dj_${serverId.replaceAll("-", "_")}`;
}

export function readCookie(request: Request, name: string): string | undefined {
  return parseCookie(request.headers.get("Cookie") ?? "")[name];
}

export function sessionCookie(
  serverId: string,
  token: string,
  maxAgeSeconds: number,
): string {
  return stringifySetCookie({
    name: cookieName(serverId),
    value: token,
    path: `/s/${serverId}`,
    maxAge: maxAgeSeconds,
    httpOnly: true,
    secure: true,
    sameSite: "strict",
  });
}
