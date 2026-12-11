import type { GatewayAdapter, ParsedWebhook } from "./types"
import {
  candidateSecrets,
  objectField,
  parseJsonBody,
  stringField,
  verifyTSignature,
} from "./shared"

/**
 * doit.id native webhooks — https://doit.id/docs/ (section "Menerima webhook")
 *
 * Every event is a POST with JSON envelope:
 *   { id: "evt_...", type: "payment.paid", created_at, data: {...payment} }
 * and header `PayBridge-Signature: t=<unix-seconds>,v1=<hex>`, where v1 is
 * HMAC-SHA256(signingSecret, `${t}.${rawBody}`) in hex. Unlike Piti, the
 * doit.id docs do not specify a timestamp tolerance, so none is enforced.
 *
 * Routing key: `data.reference` (the `reference` sent to POST /v1/payments),
 * e.g. "dompiku-INV-1042" (≤128 chars). Present on payment events; absent on
 * `webhook.test` and `submerchant.updated` (hence allowDefaultFallback).
 *
 * Note: doit.id also offers Duitku/Xendit compat modes. Those callbacks use
 * the native Duitku/Xendit formats and should be pointed at /duitku resp.
 * /xendit — not at this adapter.
 */
export const doitAdapter: GatewayAdapter = {
  id: "doit",
  label: "doit.id",
  path: "/doit",
  allowDefaultFallback: true,

  parse(rawBody: string): ParsedWebhook | null {
    const payload = parseJsonBody(rawBody)
    if (!payload) return null
    const type = stringField(payload, "type")
    const data = objectField(payload, "data")
    return {
      payload,
      routingId: data ? stringField(data, "reference") : undefined,
      eventType: type,
      eventId: stringField(payload, "id"),
      isTest: type === "webhook.test",
    }
  },

  async verify(input, parsed, env) {
    const secrets = candidateSecrets(env, parsed?.routingId, "_DOIT_WEBHOOK_SECRET", [
      "DOIT_WEBHOOK_SECRET",
    ])
    if (secrets.length === 0) return true // dev fallback (no secret configured)
    return verifyTSignature(input.rawBody, input.header("PayBridge-Signature"), secrets)
  },
}
