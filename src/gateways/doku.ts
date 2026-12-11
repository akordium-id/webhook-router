import type { GatewayAdapter, ParsedWebhook } from "./types"
import {
  candidateSecrets,
  objectField,
  parseJsonBody,
  stringField,
  timingSafeStringEqual,
} from "./shared"
import { hmacSha256Base64, sha256Base64 } from "./crypto"

/**
 * DOKU (Jokul) HTTP notification, non-SNAP —
 * https://developers.doku.com/get-started-with-doku-api/notification/http-notification-sample-non-snap
 * https://developers.doku.com/get-started-with-doku-api/notification/best-practice
 *
 * POST JSON. Routing key: `order.invoice_number` (the invoice number sent at
 * payment initiation; some flows also expose it as `order.id`).
 *
 * Headers: Client-Id, Request-Id, Request-Timestamp (ISO8601 UTC), Signature.
 * Signature components (one `Key:Value` per line, no trailing newline):
 *
 *   Client-Id:<Client-Id header>
 *   Request-Id:<Request-Id header>
 *   Request-Timestamp:<Request-Timestamp header>
 *   Request-Target:<path of this endpoint, e.g. /doku>
 *   Digest:<base64(SHA256(rawBody))>
 *
 * Signature = "HMACSHA256=" + base64(HMAC-SHA256(secretKey, components)).
 */
export const dokuAdapter: GatewayAdapter = {
  id: "doku",
  label: "DOKU",
  path: "/doku",

  parse(rawBody: string): ParsedWebhook | null {
    const payload = parseJsonBody(rawBody)
    if (!payload) return null
    const order = objectField(payload, "order")
    const transaction = objectField(payload, "transaction")
    return {
      payload,
      routingId: order
        ? stringField(order, "invoice_number") || stringField(order, "id")
        : undefined,
      eventType: transaction ? stringField(transaction, "status") : undefined,
      eventId: transaction ? stringField(transaction, "original_request_id") : undefined,
    }
  },

  async verify(input, parsed, env) {
    const secrets = candidateSecrets(env, parsed?.routingId, "_DOKU_SECRET_KEY", [
      "DOKU_SECRET_KEY",
    ])
    if (secrets.length === 0) return true // dev fallback (no secret configured)

    const clientId = input.header("Client-Id")
    const requestId = input.header("Request-Id")
    const requestTimestamp = input.header("Request-Timestamp")
    const signature = input.header("Signature")
    if (!clientId || !requestId || !requestTimestamp || !signature) return false

    const configuredClientId = env.DOKU_CLIENT_ID
    if (
      typeof configuredClientId === "string" &&
      configuredClientId.length > 0 &&
      !timingSafeStringEqual(clientId, configuredClientId)
    ) {
      return false
    }

    const digest = await sha256Base64(input.rawBody)
    const stringToSign = [
      `Client-Id:${clientId}`,
      `Request-Id:${requestId}`,
      `Request-Timestamp:${requestTimestamp}`,
      `Request-Target:${input.path}`,
      `Digest:${digest}`,
    ].join("\n")

    const provided = signature.startsWith("HMACSHA256=")
      ? signature.slice("HMACSHA256=".length)
      : signature
    for (const secret of secrets) {
      const expected = await hmacSha256Base64(secret, stringToSign)
      if (timingSafeStringEqual(provided, expected)) return true
    }
    return false
  },
}
