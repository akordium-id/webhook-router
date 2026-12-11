import type { GatewayAdapter, ParsedWebhook } from "./types"
import {
  candidateSecrets,
  parseJsonBody,
  stringField,
  timingSafeStringEqual,
} from "./shared"
import { sha512Hex } from "./crypto"

/**
 * Midtrans HTTP notification — https://docs.midtrans.com/docs/https-notification-webhooks
 *
 * POST JSON with (among others) `order_id`, `status_code`, `gross_amount`
 * (string, e.g. "150000.00") and `signature_key`. Authenticity formula
 * (docs, "Verifying Authenticity of Notification"):
 *
 *   signature_key == SHA512(order_id + status_code + gross_amount + serverKey)
 *
 * Routing key: `order_id`.
 *
 * Verification is opt-in via env (MIDTRANS_SERVER_KEY / per-product
 * `<PREFIX>_MIDTRANS_SERVER_KEY`): when no key is configured the request is
 * accepted unverified — preserving this router's previous behavior, where
 * /midtrans performed no verification at all. Set the key in production.
 */
export const midtransAdapter: GatewayAdapter = {
  id: "midtrans",
  label: "Midtrans",
  path: "/midtrans",

  parse(rawBody: string): ParsedWebhook | null {
    const payload = parseJsonBody(rawBody)
    if (!payload) return null
    return {
      payload,
      routingId: stringField(payload, "order_id"),
      eventType: stringField(payload, "transaction_status"),
      eventId: stringField(payload, "transaction_id"),
    }
  },

  async verify(_input, parsed, env) {
    const keys = candidateSecrets(env, parsed?.routingId, "_MIDTRANS_SERVER_KEY", [
      "MIDTRANS_SERVER_KEY",
    ])
    if (keys.length === 0) return true // dev fallback (no server key configured)

    const payload = parsed?.payload
    if (!payload) return false
    const orderId = stringField(payload, "order_id")
    const statusCode = stringField(payload, "status_code")
    const grossAmount = stringField(payload, "gross_amount")
    const signatureKey = stringField(payload, "signature_key")
    if (!orderId || !statusCode || !grossAmount || !signatureKey) return false

    for (const key of keys) {
      const expected = await sha512Hex(`${orderId}${statusCode}${grossAmount}${key}`)
      if (timingSafeStringEqual(signatureKey.toLowerCase(), expected)) return true
    }
    return false
  },
}
