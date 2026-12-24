import type { Bindings } from "../types"
import { extractPrefix } from "../router"
import { hexToBytes, hmacSha256Hex, timingSafeEqual } from "./crypto"

/** Parse a JSON object body; returns null for invalid JSON or non-object payloads. */
export function parseJsonBody(rawBody: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function stringField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  return typeof value === "string" && value.trim().length > 0 ? value : undefined
}

export function objectField(obj: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = obj[key]
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** True only when the operator explicitly opts in to unverified webhooks (local dev). */
export function allowUnverified(env: Bindings): boolean {
  return env.ALLOW_UNVERIFIED_WEBHOOKS === "true"
}

/**
 * Candidate secrets for a gateway, in priority order:
 * 1. Per-product secret `<PREFIX><secretSuffix>` (e.g. DOMPIKU_PITI_WEBHOOK_SECRET),
 *    derived from the routingId prefix (or product hint from `/:gateway/:product`) —
 *    for gateways where each SaaS has its own app.
 * 2. Global env keys in the order given (e.g. live secret, then test secret).
 */
export function candidateSecrets(
  env: Bindings,
  routingId: string | undefined,
  perProductSuffix: string,
  globalKeys: string[],
  productHint?: string,
): string[] {
  const secrets: string[] = []
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim().length > 0 && !secrets.includes(value)) {
      secrets.push(value)
    }
  }

  const prefix = (routingId ? extractPrefix(routingId) : null) ?? (productHint ? productHint.toLowerCase() : null)
  if (prefix) push(env[`${prefix.toUpperCase()}${perProductSuffix}`])
  for (const key of globalKeys) push(env[key])
  return secrets
}

export interface TSignature {
  timestamp: string
  timestampSeconds: number
  signatureHex: string
}

/** Parse a `t=<unix-seconds>,v1=<hex>` signature header (Piti & Doit.id style). */
export function parseTSignatureHeader(header: string | undefined | null): TSignature | null {
  if (!header) return null

  let timestamp: string | undefined
  let signatureHex: string | undefined
  for (const part of header.split(",")) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf("=")
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim()
    if (key === "t") timestamp = value
    else if (key === "v1") signatureHex = value
  }

  if (!timestamp || !signatureHex || !/^\d+$/.test(timestamp)) return null
  const timestampSeconds = Number(timestamp)
  if (!Number.isSafeInteger(timestampSeconds)) return null
  return { timestamp, timestampSeconds, signatureHex }
}

/**
 * Verify a `t=<unix>,v1=<hex>` HMAC-SHA256 signature where
 * v1 = HMAC-SHA256(secret, `${t}.${rawBody}`) in hex.
 * `toleranceSeconds` optionally rejects timestamps further than that from now
 * (Piti docs: 300s. Doit.id docs: no tolerance specified, so none is enforced
 * there — its retries are re-signed, and enforcing an undocumented window
 * could drop legitimate late retries).
 */
export async function verifyTSignature(
  rawBody: string,
  header: string | undefined | null,
  secrets: string[],
  opts: { toleranceSeconds?: number; nowSeconds?: number } = {},
): Promise<boolean> {
  const parsed = parseTSignatureHeader(header)
  if (!parsed) return false

  if (opts.toleranceSeconds !== undefined) {
    const nowSeconds = opts.nowSeconds ?? Math.floor(Date.now() / 1000)
    if (Math.abs(nowSeconds - parsed.timestampSeconds) > opts.toleranceSeconds) return false
  }

  const provided = hexToBytes(parsed.signatureHex)
  if (!provided) return false

  for (const secret of secrets) {
    const expected = hexToBytes(await hmacSha256Hex(secret, `${parsed.timestamp}.${rawBody}`))
    if (expected && timingSafeEqual(provided, expected)) return true
  }
  return false
}

/** Constant-time string equality (for token headers). */
export function timingSafeStringEqual(a: string, b: string): boolean {
  return timingSafeEqual(a, b)
}
