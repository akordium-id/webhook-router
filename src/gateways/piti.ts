import type { Bindings } from "../types"
import type { GatewayAdapter, ParsedWebhook } from "./types"
import { allowUnverified, candidateSecrets, objectField, parseJsonBody, stringField, verifyTSignature } from "./shared"

/**
 * Piti (Layerbeat Pay) native webhooks — https://docs.piti.id/id/webhooks/
 *
 * Every event is a POST with JSON envelope:
 *   { id: "evt_...", object: "event", type: "payment.paid", mode, created_at, data: {...} }
 * and header `LayerbeatPay-Signature: t=<unix-seconds>,v1=<hex>`, where v1 is
 * HMAC-SHA256(signingSecret, `${t}.${rawBody}`). Reject if |now - t| > 5 minutes.
 */

const SIGNATURE_TOLERANCE_SECONDS = 300

/**
 * Candidate signing secrets for an incoming Piti event, in priority order:
 * 1. Per-product secret: `<PREFIX>_PITI_WEBHOOK_SECRET` (separate Piti app per SaaS)
 * 2. `PITI_WEBHOOK_SECRET` (live mode of the shared app)
 * 3. `PITI_WEBHOOK_SECRET_TEST` (test mode of the shared app)
 */
export function getPitiWebhookSecrets(env: Bindings, reference?: string | null, productHint?: string): string[] {
  return candidateSecrets(
    env,
    reference ?? undefined,
    "_PITI_WEBHOOK_SECRET",
    ["PITI_WEBHOOK_SECRET", "PITI_WEBHOOK_SECRET_TEST"],
    productHint,
  )
}

export async function verifyPitiSignature(
  rawBody: string,
  header: string | undefined | null,
  secrets: string | string[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const candidates = (Array.isArray(secrets) ? secrets : [secrets]).filter(
    (secret) => typeof secret === "string" && secret.length > 0,
  )
  return verifyTSignature(rawBody, header, candidates, {
    toleranceSeconds: SIGNATURE_TOLERANCE_SECONDS,
    nowSeconds,
  })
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
  const data = objectField(event as Record<string, unknown>, "data")
  return data ? stringField(data, "reference") : undefined
}

export const pitiAdapter: GatewayAdapter = {
  id: "piti",
  label: "Piti (Layerbeat Pay)",
  path: "/piti",
  allowDefaultFallback: true,

  parse(rawBody: string): ParsedWebhook | null {
    const payload = parseJsonBody(rawBody)
    if (!payload) return null
    const type = stringField(payload, "type")
    return {
      payload,
      routingId: extractPitiReference(payload),
      eventType: type,
      eventId: stringField(payload, "id"),
      isTest: type === "webhook.test",
    }
  },

  async verify(input, parsed, env) {
    const secrets = getPitiWebhookSecrets(env, parsed?.routingId, input.productHint)
    if (secrets.length === 0) return allowUnverified(env)
    return verifyPitiSignature(input.rawBody, input.header("LayerbeatPay-Signature"), secrets)
  },
}
