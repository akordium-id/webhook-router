import { Hono } from "hono"
import type { Context } from "hono"
import type { Bindings, RouteMatch } from "./types"
import { resolveTargetUrl } from "./router"
import { gateways } from "./gateways"
import type { GatewayAdapter } from "./gateways/types"

const app = new Hono<{ Bindings: Bindings }>()

const FORWARD_TIMEOUT_MS = 10_000
const PRODUCT_PARAM_RE = /^[a-z0-9]+$/

interface WebhookLogFields {
  event: string
  gateway: string
  product?: string
  eventType?: string
  eventId?: string
  routingId?: string
  status?: number
  durationMs?: number
  error?: string
}

/** Emit a single structured JSON log line (never includes raw body, headers, or secrets). */
function logWebhookEvent(level: "info" | "warn" | "error", fields: WebhookLogFields) {
  const payload = JSON.stringify({ level, ts: new Date().toISOString(), ...fields })
  if (level === "error") console.error(payload)
  else console.log(payload)
}

/** Forward the raw request body (verbatim, so downstream signature checks still pass) to the target SaaS. */
async function forwardWebhook(
  c: Context<{ Bindings: Bindings }>,
  match: RouteMatch,
  rawBody: string,
  meta: { gateway: string; eventType?: string; eventId?: string; routingId?: string },
) {
  const startedAt = Date.now()
  try {
    const headers = new Headers(c.req.raw.headers)
    // Hindari header host/content-length bawaan Cloudflare Worker menimpa target
    headers.delete("host")
    headers.delete("content-length")

    const res = await fetch(match.targetUrl, {
      method: "POST",
      headers,
      body: rawBody,
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    })

    const responseText = await res.text()
    logWebhookEvent(res.ok ? "info" : "warn", {
      event: "webhook.forwarded",
      gateway: meta.gateway,
      product: match.product,
      eventType: meta.eventType,
      eventId: meta.eventId,
      routingId: meta.routingId,
      status: res.status,
      durationMs: Date.now() - startedAt,
    })

    return new Response(responseText, {
      status: res.status,
      headers: {
        "content-type": res.headers.get("content-type") || "application/json",
      },
    })
  } catch (err) {
    const message = (err as Error).message
    logWebhookEvent("error", {
      event: "webhook.forward_failed",
      gateway: meta.gateway,
      product: match.product,
      eventType: meta.eventType,
      eventId: meta.eventId,
      routingId: meta.routingId,
      status: 502,
      durationMs: Date.now() - startedAt,
      error: message,
    })

    return c.json(
      {
        error: "Failed to forward webhook to downstream service",
        product: match.product,
        gateway: match.gateway,
        message,
      },
      502,
    )
  }
}

/**
 * Generic gateway pipeline shared by every adapter in src/gateways/*:
 * parse (adapter) -> verify (adapter) -> ACK test events -> resolve routing
 * prefix (`<produk>-...` or `/:gateway/:product` hint) -> forward raw body verbatim.
 * Adding/swapping a gateway = implementing GatewayAdapter + registering it;
 * no handler code changes needed here.
 */
async function handleGateway(
  c: Context<{ Bindings: Bindings }>,
  gateway: GatewayAdapter,
  productHint?: string,
) {
  const rawBody = await c.req.text()
  const parsed = gateway.parse(rawBody)

  const valid = await gateway.verify(
    {
      rawBody,
      path: c.req.path,
      header: (name: string) => c.req.header(name),
      productHint,
    },
    parsed,
    c.env,
  )
  if (!valid) {
    logWebhookEvent("warn", {
      event: "webhook.rejected",
      gateway: gateway.id,
      product: productHint,
      eventType: parsed?.eventType,
      eventId: parsed?.eventId,
      routingId: parsed?.routingId,
      status: 401,
    })
    return c.json({ error: "Invalid signature", gateway: gateway.id }, 401)
  }

  if (!parsed) {
    return c.json({ error: "Invalid request body", gateway: gateway.id }, 400)
  }

  // Dashboard test/ping events (Piti & Doit `webhook.test`): ACK 2xx, jangan teruskan.
  if (parsed.isTest) {
    logWebhookEvent("info", {
      event: "webhook.test_acked",
      gateway: gateway.id,
      product: productHint,
      eventType: parsed.eventType,
      eventId: parsed.eventId,
      status: 200,
    })
    return c.json({
      status: "ok",
      gateway: gateway.id,
      message: `${gateway.label} webhook test verified by akordium-webhook-router`,
    })
  }

  const routingId = parsed.routingId
  const resolved = routingId ? resolveTargetUrl(routingId, c.env) : null

  // Test-simulation sentinel (e.g. Xendit dashboard dummy "invoice_123*").
  if (resolved?.targetUrl === "TEST_SIMULATION") {
    return c.json({
      status: "ok",
      gateway: gateway.id,
      message: "Test webhook verified by akordium-webhook-router",
    })
  }

  let match: RouteMatch | null = resolved
  if (!match && !routingId && productHint) {
    // Route-scoped product hint (`POST /:gateway/:product`): allows routing
    // gateway events that lack a reference (e.g. Piti refund.*, merchant.*).
    match = resolveTargetUrl(`${productHint}-`, c.env)
  }
  if (!match && !routingId && gateway.allowDefaultFallback) {
    // Events without a routing id (Piti refund.*, Doit submerchant.updated):
    // only forwarded when <GATEWAY>_DEFAULT_WEBHOOK_URL is configured.
    const fallbackUrl = c.env[`${gateway.id.toUpperCase()}_DEFAULT_WEBHOOK_URL`]
    if (typeof fallbackUrl === "string" && fallbackUrl.trim().length > 0) {
      match = { product: "default", targetUrl: fallbackUrl.trim(), gateway: gateway.id }
    }
  }
  if (match && !match.gateway) match = { ...match, gateway: gateway.id }

  if (!match) {
    logWebhookEvent("warn", {
      event: "webhook.unrouted",
      gateway: gateway.id,
      product: productHint,
      eventType: parsed.eventType,
      eventId: parsed.eventId,
      routingId,
      status: 404,
    })
    return c.json(
      {
        error: "Target service not found for routing id",
        gateway: gateway.id,
        routingId,
        eventType: parsed.eventType,
        eventId: parsed.eventId,
      },
      404,
    )
  }

  return forwardWebhook(c, match, rawBody, {
    gateway: gateway.id,
    eventType: parsed.eventType,
    eventId: parsed.eventId,
    routingId,
  })
}

for (const gateway of gateways) {
  app.post(gateway.path, (c) => handleGateway(c, gateway))
  app.post(`${gateway.path}/:product`, (c) => {
    const product = c.req.param("product").trim().toLowerCase()
    if (!PRODUCT_PARAM_RE.test(product)) {
      return c.json({ error: "Invalid product route parameter", gateway: gateway.id }, 400)
    }
    return handleGateway(c, gateway, product)
  })
}

// Root information endpoint
app.get("/", (c) => {
  return c.json({
    name: "Akordium Webhook Router",
    description: "Centralized webhook router for Akordium Lab SaaS and services",
    status: "active",
    endpoints: {
      health: "GET /health",
      ...Object.fromEntries(gateways.map((gateway) => [gateway.id, `POST ${gateway.path}`])),
    },
    gateways: gateways.map((gateway) => ({
      id: gateway.id,
      label: gateway.label,
      endpoint: `POST ${gateway.path}`,
    })),
    documentation: "https://github.com/akordium-id/akordium-webhook-router",
  })
})

// Health check endpoint
app.get("/health", (c) => {
  return c.json({
    status: "ok",
    service: "akordium-webhook-router",
    gateways: gateways.map((gateway) => gateway.id),
    timestamp: new Date().toISOString(),
  })
})

export default app
