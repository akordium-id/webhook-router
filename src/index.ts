import { Hono } from "hono"
import type { Context } from "hono"
import type { Bindings, RouteMatch } from "./types"
import { resolveTargetUrl } from "./router"
import { gateways } from "./gateways"
import type { GatewayAdapter } from "./gateways/types"

const app = new Hono<{ Bindings: Bindings }>()

/** Forward the raw request body (verbatim, so downstream signature checks still pass) to the target SaaS. */
async function forwardWebhook(c: Context<{ Bindings: Bindings }>, match: RouteMatch, rawBody: string) {
  try {
    const headers = new Headers(c.req.raw.headers)
    // Hindari header host/content-length bawaan Cloudflare Worker menimpa target
    headers.delete("host")
    headers.delete("content-length")

    const res = await fetch(match.targetUrl, {
      method: "POST",
      headers,
      body: rawBody,
    })

    const responseText = await res.text()
    return new Response(responseText, {
      status: res.status,
      headers: {
        "content-type": res.headers.get("content-type") || "application/json",
      },
    })
  } catch (err) {
    return c.json(
      {
        error: "Failed to forward webhook to downstream service",
        product: match.product,
        gateway: match.gateway,
        message: (err as Error).message,
      },
      502,
    )
  }
}

/**
 * Generic gateway pipeline shared by every adapter in src/gateways/*:
 * parse (adapter) -> verify (adapter) -> ACK test events -> resolve routing
 * prefix (`<produk>-...`) -> forward raw body verbatim.
 * Adding/swapping a gateway = implementing GatewayAdapter + registering it;
 * no handler code changes needed here.
 */
async function handleGateway(c: Context<{ Bindings: Bindings }>, gateway: GatewayAdapter) {
  const rawBody = await c.req.text()
  const parsed = gateway.parse(rawBody)

  const valid = await gateway.verify(
    {
      rawBody,
      path: c.req.path,
      header: (name: string) => c.req.header(name),
    },
    parsed,
    c.env,
  )
  if (!valid) {
    return c.json({ error: "Invalid signature", gateway: gateway.id }, 401)
  }

  if (!parsed) {
    return c.json({ error: "Invalid request body", gateway: gateway.id }, 400)
  }

  // Dashboard test/ping events (Piti & Doit `webhook.test`): ACK 2xx, jangan teruskan.
  if (parsed.isTest) {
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

  return forwardWebhook(c, match, rawBody)
}

for (const gateway of gateways) {
  app.post(gateway.path, (c) => handleGateway(c, gateway))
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
