import { Hono } from "hono"
import type { Context } from "hono"
import type { Bindings, RouteMatch } from "./types"
import { resolveTargetUrl } from "./router"
import { extractPitiReference, getPitiWebhookSecrets, verifyPitiSignature } from "./piti"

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
        message: (err as Error).message,
      },
      502,
    )
  }
}

function parseJsonBody(rawBody: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(rawBody)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// Root information endpoint
app.get("/", (c) => {
  return c.json({
    name: "Akordium Webhook Router",
    description: "Centralized webhook router for Akordium Lab SaaS and services",
    status: "active",
    endpoints: {
      health: "GET /health",
      piti: "POST /piti",
      xendit: "POST /xendit",
      midtrans: "POST /midtrans",
    },
    documentation: "https://github.com/akordium-id/akordium-webhook-router",
  })
})

// Health check endpoint
app.get("/health", (c) => {
  return c.json({
    status: "ok",
    service: "akordium-webhook-router",
    timestamp: new Date().toISOString(),
  })
})

// Piti Webhook Handler (native /v1 events, replaces Xendit/Midtrans)
// Docs: https://docs.piti.id/id/webhooks/
app.post("/piti", async (c) => {
  const rawBody = await c.req.text()
  const event = parseJsonBody(rawBody)
  const reference = event ? extractPitiReference(event) : undefined

  // Verifikasi LayerbeatPay-Signature. Jika tidak ada secret yang terkonfigurasi
  // (lokal/dev), verifikasi dilewati — sama seperti XENDIT_WEBHOOK_TOKEN opsional.
  // Di production WAJIB set PITI_WEBHOOK_SECRET.
  const secrets = getPitiWebhookSecrets(c.env, reference)
  if (secrets.length > 0) {
    const valid = await verifyPitiSignature(
      rawBody,
      c.req.header("LayerbeatPay-Signature"),
      secrets,
    )
    if (!valid) {
      return c.json({ error: "Invalid signature" }, 401)
    }
  }

  if (!event) {
    return c.json({ error: "Invalid JSON body" }, 400)
  }

  // Event test dari dashboard Piti ("Kirim event test" / simpan URL webhook):
  // balas 2xx dan abaikan isinya, tidak diteruskan ke SaaS mana pun.
  if (event.type === "webhook.test") {
    return c.json({ status: "ok", message: "Piti webhook test verified by akordium-webhook-router" })
  }

  let match = reference ? resolveTargetUrl(reference, c.env) : null

  // Event tanpa reference (refund.*, subscription.* tanpa reference, merchant.*)
  // hanya bisa diteruskan bila PITI_DEFAULT_WEBHOOK_URL diset. Event dengan
  // reference yang prefix-nya tidak dikenal tetap 404 agar salah konfigurasi terlihat.
  if (!match && !reference) {
    const fallbackUrl = c.env.PITI_DEFAULT_WEBHOOK_URL
    if (typeof fallbackUrl === "string" && fallbackUrl.trim().length > 0) {
      match = { product: "default", targetUrl: fallbackUrl.trim() }
    }
  }

  if (!match) {
    return c.json(
      {
        error: "Target service not found for reference",
        reference,
        eventType: event.type,
        eventId: event.id,
      },
      404,
    )
  }

  return forwardWebhook(c, match, rawBody)
})

// Xendit Webhook Handler
// Catatan: callback mode kompatibel Xendit di Piti (https://docs.piti.id/id/compat/xendit/)
// juga masuk ke sini — formatnya sama persis dengan Xendit, termasuk header x-callback-token.
app.post("/xendit", async (c) => {
  const token = c.req.header("x-callback-token")
  const expectedToken = c.env.XENDIT_WEBHOOK_TOKEN

  if (expectedToken && token !== expectedToken) {
    return c.json({ error: "Invalid callback token" }, 401)
  }

  const rawBody = await c.req.text()
  const body = parseJsonBody(rawBody)
  if (!body) {
    return c.json({ error: "Invalid JSON body" }, 400)
  }

  const externalId = (body.external_id || body.id) as string | undefined
  const match = resolveTargetUrl(externalId, c.env)

  if (!match) {
    return c.json(
      {
        error: "Target service not found for external_id",
        externalId,
      },
      404,
    )
  }

  // Handle dummy test simulation
  if (match.targetUrl === "TEST_SIMULATION") {
    return c.json({
      status: "ok",
      message: "Test webhook verified by akordium-webhook-router",
    })
  }

  return forwardWebhook(c, match, rawBody)
})

// Midtrans Webhook Handler
app.post("/midtrans", async (c) => {
  const rawBody = await c.req.text()
  const body = parseJsonBody(rawBody)
  if (!body) {
    return c.json({ error: "Invalid JSON body" }, 400)
  }

  const orderId = body.order_id as string | undefined
  const match = resolveTargetUrl(orderId, c.env)

  if (!match) {
    return c.json(
      {
        error: "Target service not found for order_id",
        orderId,
      },
      404,
    )
  }

  return forwardWebhook(c, match, rawBody)
})

export default app
