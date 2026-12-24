import { afterEach, describe, expect, it, vi } from "vitest"
import app from "../src/index"
import { extractPitiReference, verifyPitiSignature } from "../src/piti"

const SECRET = "whsec_test-secret-for-piti"

async function sign(secret: string, timestamp: number, rawBody: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`))
  const v1 = Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("")
  return `t=${timestamp},v1=${v1}`
}

function paymentPaidBody(reference = "dompiku-INV-1042"): string {
  return JSON.stringify({
    id: "evt_3G5g...",
    object: "event",
    type: "payment.paid",
    mode: "test",
    created_at: "2026-12-01T03:01:12Z",
    data: {
      id: "pay_8Fq2...",
      object: "payment",
      status: "paid",
      reference,
      amount: 150000,
    },
  })
}

function postPiti(rawBody: string, signature: string | null, env: Record<string, string>) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (signature !== null) headers["LayerbeatPay-Signature"] = signature
  return app.request(
    "/piti",
    { method: "POST", headers, body: rawBody },
    env,
  )
}

describe("verifyPitiSignature", () => {
  const body = paymentPaidBody()
  const now = Math.floor(Date.now() / 1000)

  it("accepts a valid signature over the raw body", async () => {
    expect(await verifyPitiSignature(body, await sign(SECRET, now, body), SECRET, now)).toBe(true)
  })

  it("rejects a tampered body and a wrong secret", async () => {
    expect(await verifyPitiSignature(`${body} `, await sign(SECRET, now, body), SECRET, now)).toBe(false)
    expect(await verifyPitiSignature(body, await sign("whsec_other", now, body), SECRET, now)).toBe(false)
  })

  it("rejects stale timestamps (>5 minutes) even with a valid HMAC", async () => {
    const stale = now - 301
    expect(await verifyPitiSignature(body, await sign(SECRET, stale, body), SECRET, now)).toBe(false)
  })

  it("rejects missing / malformed headers", async () => {
    expect(await verifyPitiSignature(body, undefined, SECRET, now)).toBe(false)
    expect(await verifyPitiSignature(body, "garbage", SECRET, now)).toBe(false)
    expect(await verifyPitiSignature(body, `t=${now},v1=zz`, SECRET, now)).toBe(false)
    expect(await verifyPitiSignature(body, `t=abc,v1=${"0".repeat(64)}`, SECRET, now)).toBe(false)
  })

  it("accepts when any candidate secret matches (test/live/per-product)", async () => {
    const header = await sign("whsec_product", now, body)
    expect(await verifyPitiSignature(body, header, ["whsec_global", "whsec_product"], now)).toBe(true)
  })
})

describe("extractPitiReference", () => {
  it("reads data.reference from payment events", () => {
    expect(extractPitiReference(JSON.parse(paymentPaidBody("visteo-9")))).toBe("visteo-9")
  })

  it("returns undefined for refund / webhook.test events without a reference", () => {
    expect(
      extractPitiReference({ type: "refund.succeeded", data: { id: "ref_1", payment_id: "pay_1" } }),
    ).toBeUndefined()
    expect(
      extractPitiReference({ type: "webhook.test", data: { object: "webhook_test", message: "hi" } }),
    ).toBeUndefined()
  })
})

describe("POST /piti", () => {
  const env = {
    PITI_WEBHOOK_SECRET: SECRET,
    DOMPIKU_WEBHOOK_URL: "https://dompiku.akordium.id/api/webhooks/piti",
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubDownstream(status = 200) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ received: true }), { status }))
    vi.stubGlobal("fetch", fetchMock)
    return fetchMock
  }

  it("routes payment.paid by data.reference prefix and forwards the raw body + signature verbatim", async () => {
    const fetchMock = stubDownstream()
    const rawBody = paymentPaidBody()
    const signature = await sign(SECRET, Math.floor(Date.now() / 1000), rawBody)

    const res = await postPiti(rawBody, signature, env)
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://dompiku.akordium.id/api/webhooks/piti")
    expect(init.body).toBe(rawBody)
    expect(new Headers(init.headers).get("layerbeatpay-signature")).toBe(signature)
  })

  it("rejects invalid signatures with 401 and does not forward", async () => {
    const fetchMock = stubDownstream()
    const rawBody = paymentPaidBody()
    const res = await postPiti(rawBody, await sign("whsec_wrong", Math.floor(Date.now() / 1000), rawBody), env)
    expect(res.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects stale signatures (>5 minutes)", async () => {
    const fetchMock = stubDownstream()
    const rawBody = paymentPaidBody()
    const res = await postPiti(rawBody, await sign(SECRET, Math.floor(Date.now() / 1000) - 3600, rawBody), env)
    expect(res.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("acks webhook.test with 200 without forwarding", async () => {
    const fetchMock = stubDownstream()
    const rawBody = JSON.stringify({
      id: "evt_test",
      object: "event",
      type: "webhook.test",
      mode: "test",
      created_at: "2026-12-01T03:01:12Z",
      data: { object: "webhook_test", endpoint_id: "we_1", message: "Tes webhook dari Layerbeat Pay." },
    })
    const res = await postPiti(rawBody, await sign(SECRET, Math.floor(Date.now() / 1000), rawBody), env)
    expect(res.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns 404 for a reference with an unknown prefix", async () => {
    stubDownstream()
    const rawBody = paymentPaidBody("unknown-123")
    const res = await postPiti(rawBody, await sign(SECRET, Math.floor(Date.now() / 1000), rawBody), env)
    expect(res.status).toBe(404)
  })

  it("forwards events without a reference (refund.*) only to PITI_DEFAULT_WEBHOOK_URL", async () => {
    const fetchMock = stubDownstream()
    const rawBody = JSON.stringify({
      id: "evt_refund",
      object: "event",
      type: "refund.succeeded",
      mode: "test",
      created_at: "2026-12-01T03:01:12Z",
      data: { id: "ref_1", object: "refund", payment_id: "pay_8Fq2", amount: 150000, status: "succeeded" },
    })
    const signature = await sign(SECRET, Math.floor(Date.now() / 1000), rawBody)

    const withoutDefault = await postPiti(rawBody, signature, env)
    expect(withoutDefault.status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()

    const withDefault = await postPiti(rawBody, signature, {
      ...env,
      PITI_DEFAULT_WEBHOOK_URL: "https://dompiku.akordium.id/api/webhooks/piti",
    })
    expect(withDefault.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("verifies with the per-product secret (<PREFIX>_PITI_WEBHOOK_SECRET) when set", async () => {
    const fetchMock = stubDownstream()
    const rawBody = paymentPaidBody()
    const signature = await sign("whsec_dompiku", Math.floor(Date.now() / 1000), rawBody)
    const res = await postPiti(rawBody, signature, {
      ...env,
      DOMPIKU_PITI_WEBHOOK_SECRET: "whsec_dompiku",
    })
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("fails closed with 401 when no secret is configured and opt-in flag is unset", async () => {
    const fetchMock = stubDownstream()
    const res = await postPiti(paymentPaidBody(), null, {
      DOMPIKU_WEBHOOK_URL: env.DOMPIKU_WEBHOOK_URL,
    })
    expect(res.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("skips verification only when ALLOW_UNVERIFIED_WEBHOOKS is explicitly true", async () => {
    const fetchMock = stubDownstream()
    const res = await postPiti(paymentPaidBody(), null, {
      DOMPIKU_WEBHOOK_URL: env.DOMPIKU_WEBHOOK_URL,
      ALLOW_UNVERIFIED_WEBHOOKS: "true",
    })
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("routes events without reference via POST /piti/:product using per-product secret", async () => {
    const fetchMock = stubDownstream()
    const rawBody = JSON.stringify({
      id: "evt_refund_scoped",
      object: "event",
      type: "refund.succeeded",
      mode: "live",
      created_at: "2026-12-01T03:01:12Z",
      data: { id: "ref_2", object: "refund", payment_id: "pay_9", amount: 50000, status: "succeeded" },
    })
    const signature = await sign("whsec_dompiku_only", Math.floor(Date.now() / 1000), rawBody)

    const res = await app.request(
      "/piti/dompiku",
      { method: "POST", headers: { "content-type": "application/json", "LayerbeatPay-Signature": signature }, body: rawBody },
      {
        DOMPIKU_PITI_WEBHOOK_SECRET: "whsec_dompiku_only",
        DOMPIKU_WEBHOOK_URL: env.DOMPIKU_WEBHOOK_URL,
      },
    )
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url).toBe(env.DOMPIKU_WEBHOOK_URL)
  })

  it("rejects invalid product route parameters with 400", async () => {
    stubDownstream()
    const res = await app.request(
      "/piti/bad-name!",
      { method: "POST", headers: { "content-type": "application/json" }, body: paymentPaidBody() },
      env,
    )
    expect(res.status).toBe(400)
  })

  it("returns 400 for malformed JSON with no/invalid routing after passing signature check", async () => {
    stubDownstream()
    const rawBody = "{ not json"
    const res = await postPiti(rawBody, await sign(SECRET, Math.floor(Date.now() / 1000), rawBody), env)
    expect(res.status).toBe(400)
  })
})
