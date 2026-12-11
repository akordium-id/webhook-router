import type { Bindings } from "./types"
import { extractPrefix } from "./router"

/**
 * Piti (Layerbeat Pay) native webhooks — https://docs.piti.id/id/webhooks/
 *
 * Every event is a POST with JSON envelope:
 *   { id: "evt_...", object: "event", type: "payment.paid", mode, created_at, data: {...} }
 * and header `LayerbeatPay-Signature: t=<unix-seconds>,v1=<hex>`, where v1 is
 * HMAC-SHA256(signingSecret, `${t}.${rawBody}`). Reject if |now - t| > 5 minutes.
 */

const SIGNATURE_TOLERANCE_SECONDS = 300

interface ParsedSignature {
  timestamp: string
  timestampSeconds: number
  signatureHex: string
}

function parseSignatureHeader(header: string | undefined | null): ParsedSignature | null {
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

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload))
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
}

export async function verifyPitiSignature(
  rawBody: string,
  header: string | undefined | null,
  secrets: string | string[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const parsed = parseSignatureHeader(header)
  if (!parsed) return false
  if (Math.abs(nowSeconds - parsed.timestampSeconds) > SIGNATURE_TOLERANCE_SECONDS) {
    return false
  }

  const provided = hexToBytes(parsed.signatureHex)
  if (!provided) return false

  const candidates = (Array.isArray(secrets) ? secrets : [secrets]).filter(
    (secret) => typeof secret === "string" && secret.length > 0,
  )
  for (const secret of candidates) {
    const expectedHex = await hmacSha256Hex(secret, `${parsed.timestamp}.${rawBody}`)
    const expected = hexToBytes(expectedHex)
    if (expected && timingSafeEqual(provided, expected)) return true
  }
  return false
}

/**
 * Candidate signing secrets for an incoming Piti event, in priority order:
 * 1. Per-product secret: `<PREFIX>_PITI_WEBHOOK_SECRET` (separate Piti app per SaaS)
 * 2. `PITI_WEBHOOK_SECRET` (live mode of the shared app)
 * 3. `PITI_WEBHOOK_SECRET_TEST` (test mode of the shared app)
 */
export function getPitiWebhookSecrets(env: Bindings, reference?: string | null): string[] {
  const secrets: string[] = []
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim().length > 0 && !secrets.includes(value)) {
      secrets.push(value)
    }
  }

  const prefix = reference ? extractPrefix(reference) : null
  if (prefix) push(env[`${prefix.toUpperCase()}_PITI_WEBHOOK_SECRET`])
  push(env.PITI_WEBHOOK_SECRET)
  push(env.PITI_WEBHOOK_SECRET_TEST)
  return secrets
}

/**
 * Routing key of a Piti event: `data.reference` (the `reference` sent to
 * POST /v1/payments), e.g. "dompiku-123". Present on payment events
 * (`payment.paid`, `payment.expired`, `invoice.created`) and on subscription
 * events that carry a reference. Absent on `refund.*` (data only has
 * `payment_id`), `webhook.test`, and `merchant.*` events.
 */
export function extractPitiReference(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined
  const data = (event as { data?: unknown }).data
  if (!data || typeof data !== "object") return undefined
  const reference = (data as { reference?: unknown }).reference
  return typeof reference === "string" && reference.trim().length > 0 ? reference : undefined
}
