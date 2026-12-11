import type { GatewayAdapter, ParsedWebhook } from "./types"
import {
  candidateSecrets,
  parseJsonBody,
  stringField,
  timingSafeStringEqual,
} from "./shared"
import { hmacSha256Hex } from "./crypto"

/**
 * Duitku callback — https://docs.duitku.com/api/id/ (section "Callback")
 *
 * POST application/x-www-form-urlencoded. Routing key: `merchantOrderId`.
 * The `signature` field is lowercase-hex HMAC-SHA256(apiKey, stringToSign):
 *
 *   V1 (default): merchantCode + amount + merchantOrderId
 *   V2:           merchantCode + amount + merchantOrderId + reference
 *                 + paymentCode + resultCode + publisherOrderId
 *
 * Which version applies depends on the transaction's `signatureVersion`
 * inquiry parameter (not echoed in the callback), so both are accepted.
 * The legacy MD5 signature was deprecated by Duitku (April 2026, per docs)
 * and is intentionally NOT accepted. Note that doit.id's Duitku-compat mode
 * still signs callbacks with the legacy MD5 formula — callbacks from that
 * mode should use the native doit.id adapter (/doit) instead.
 */
export const duitkuAdapter: GatewayAdapter = {
  id: "duitku",
  label: "Duitku",
  path: "/duitku",

  parse(rawBody: string): ParsedWebhook | null {
    const trimmed = rawBody.trim()
    if (trimmed.startsWith("{")) {
      const payload = parseJsonBody(trimmed)
      if (!payload) return null
      return parsedFromFields(payload)
    }

    const params = new URLSearchParams(trimmed)
    const payload: Record<string, unknown> = {}
    params.forEach((value, key) => {
      payload[key] = value
    })
    if (Object.keys(payload).length === 0) return null
    return parsedFromFields(payload)
  },

  async verify(_input, parsed, env) {
    const keys = candidateSecrets(env, parsed?.routingId, "_DUITKU_API_KEY", [
      "DUITKU_API_KEY",
    ])
    if (keys.length === 0) return true // dev fallback (no api key configured)

    const payload = parsed?.payload
    if (!payload) return false
    const merchantCode = stringField(payload, "merchantCode")
    const amount = stringField(payload, "amount")
    const merchantOrderId = stringField(payload, "merchantOrderId")
    const signature = stringField(payload, "signature")
    if (!merchantCode || !amount || !merchantOrderId || !signature) return false

    const reference = stringField(payload, "reference") || ""
    const paymentCode = stringField(payload, "paymentCode") || ""
    const resultCode = stringField(payload, "resultCode") || ""
    const publisherOrderId = stringField(payload, "publisherOrderId") || ""

    const candidates = [
      `${merchantCode}${amount}${merchantOrderId}`, // V1
      `${merchantCode}${amount}${merchantOrderId}${reference}${paymentCode}${resultCode}${publisherOrderId}`, // V2
    ]

    for (const key of keys) {
      for (const stringToSign of candidates) {
        const expected = await hmacSha256Hex(key, stringToSign)
        if (timingSafeStringEqual(signature.toLowerCase(), expected)) return true
      }
    }
    return false
  },
}

function parsedFromFields(payload: Record<string, unknown>): ParsedWebhook {
  return {
    payload,
    routingId: stringField(payload, "merchantOrderId"),
    eventType: stringField(payload, "resultCode"),
    eventId: stringField(payload, "reference"),
  }
}
