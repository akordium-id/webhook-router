import type { GatewayAdapter, ParsedWebhook } from "./types"
import {
  candidateSecrets,
  parseJsonBody,
  stringField,
  timingSafeStringEqual,
} from "./shared"

/**
 * Xendit Invoice webhook/callback
 *
 * POST JSON with the invoice object and header `x-callback-token` holding the
 * webhook verification token configured in the Xendit dashboard. There is no
 * body signature. Routing key: `external_id` (fallback: invoice `id`, as before).
 *
 * The same format is used by Piti's and doit.id's Xendit-compat modes, so
 * callbacks from those modes also land here (verify with the compat token
 * issued by that provider, per-product if needed).
 *
 * Dashboard test simulations use external ids like "invoice_123..." — the
 * generic handler ACKs those via the TEST_SIMULATION route sentinel.
 */
export const xenditAdapter: GatewayAdapter = {
  id: "xendit",
  label: "Xendit",
  path: "/xendit",

  parse(rawBody: string): ParsedWebhook | null {
    const payload = parseJsonBody(rawBody)
    if (!payload) return null
    return {
      payload,
      routingId: stringField(payload, "external_id") || stringField(payload, "id"),
      eventType: stringField(payload, "status"),
      eventId: stringField(payload, "id"),
    }
  },

  async verify(input, parsed, env) {
    const tokens = candidateSecrets(env, parsed?.routingId, "_XENDIT_WEBHOOK_TOKEN", [
      "XENDIT_WEBHOOK_TOKEN",
    ])
    if (tokens.length === 0) return true // dev fallback (no token configured)
    const provided = input.header("x-callback-token")
    if (!provided) return false
    return tokens.some((token) => timingSafeStringEqual(provided, token))
  },
}
