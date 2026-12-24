import type { Bindings } from "../types"

/**
 * Gateway adapter interface.
 *
 * Every payment gateway gets ONE adapter file implementing this contract.
 * The generic handler in `src/index.ts` then takes care of the shared
 * pipeline: parse -> verify -> resolve routing prefix -> forward raw body.
 *
 * To add a new gateway:
 * 1. Create `src/gateways/<id>.ts` implementing `GatewayAdapter`.
 * 2. Register it in `src/gateways/index.ts`.
 * 3. Document its secret env vars (see README + .dev.vars.example).
 *
 * Payloads are forwarded to downstream services UNCHANGED (native format,
 * raw body). The interface only normalizes how the router verifies the
 * request and finds the routing key, so each SaaS can switch gateways
 * independently and still verify signatures itself downstream.
 */

export interface WebhookInput {
  /** Exact raw request body as received — signatures are computed over this. */
  rawBody: string
  /** Request path, e.g. "/doku" (part of some signature schemes, e.g. DOKU Request-Target). */
  path: string
  /** Case-insensitive header lookup. */
  header: (name: string) => string | undefined
  /** Optional product hint from a route like `POST /:gateway/:product` (e.g. "dompiku"). */
  productHint?: string
}

export interface ParsedWebhook {
  /** Native payload, forwarded verbatim to downstream. */
  payload: Record<string, unknown>
  /** Order/reference id whose prefix routes to a SaaS, e.g. "dompiku-INV-1042". */
  routingId?: string
  /** Gateway-native event/status type, e.g. "payment.paid", "SUCCESS", "00". */
  eventType?: string
  /** Gateway-native event/transaction id, useful for dedupe/logging. */
  eventId?: string
  /** True for dashboard test/ping events that should be ACKed 200 without forwarding. */
  isTest?: boolean
}

export interface GatewayAdapter {
  /** Stable machine id, used for env var names and logs. Lowercase, e.g. "piti". */
  id: string
  /** Human-readable label, e.g. "Piti (Layerbeat Pay)". */
  label: string
  /** Hono route path this adapter serves, e.g. "/piti". */
  path: string
  /**
   * Parse the raw body into a ParsedWebhook, or null if the body cannot be
   * understood at all (e.g. invalid JSON for a JSON gateway).
   */
  parse(rawBody: string): ParsedWebhook | null
  /**
   * Verify authenticity (signature/token) of the request.
   * Return true when valid — including when no secret is configured in env
   * (dev fallback, same convention as the original Xendit token check).
   * Production deployments MUST configure the gateway's secret env vars.
   */
  verify(input: WebhookInput, parsed: ParsedWebhook | null, env: Bindings): Promise<boolean>
  /**
   * When true, events without a routingId are forwarded to
   * `<ID>_DEFAULT_WEBHOOK_URL` (e.g. PITI_DEFAULT_WEBHOOK_URL) if set.
   * Use for gateways whose non-payment events may lack a reference
   * (Piti refund.*, Doit submerchant.updated).
   */
  allowDefaultFallback?: boolean
}
