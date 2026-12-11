import { afterEach, describe, expect, it, vi } from "vitest"
import app from "../src/index"
import { gateways, getGatewayById } from "../src/gateways"

const encoder = new TextEncoder()

async function hmacHex(secret: string, payload: string, hash: "SHA-256" | "SHA-512"): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash }, false, ["sign"])
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("")
}

async function sha512Hex(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-512", encoder.encode(payload))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

async function dokuSignature(secret: string, headers: Record<string, string>, rawBody: string, path = "/doku") {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(rawBody))
  const stringToSign = [
    `Client-Id:${headers["Client-Id"]}`,
    `Request-Id:${headers["Request-Id"]}`,
    `Request-Timestamp:${headers["Request-Timestamp"]}`,
    `Request-Target:${path}`,
    `Digest:${toBase64(new Uint8Array(digest))}`,
  ].join("\n")
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(stringToSign))
  return `HMACSHA256=${toBase64(new Uint8Array(sig))}`
}

type Env = Record<string, string>

function post(path: string, rawBody: string, headers: Record<string, string>, env: Env) {
  return app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: rawBody }, env)
}

function stubDownstream() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ received: true }), { status: 200 }))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const DOMPIKU = "https://dompiku.akordium.id/api/webhooks/gateway"

describe("gateway registry", () => {
  it("registers all six adapters with unique paths", () => {
    expect(gateways.map((g) => g.id)).toEqual(["piti", "doit", "xendit", "midtrans", "doku", "duitku"])
    expect(new Set(gateways.map((g) => g.path)).size).toBe(gateways.length)
    expect(getGatewayById("doku")?.path).toBe("/doku")
    expect(getGatewayById("nope")).toBeUndefined()
  })

  it("lists every gateway endpoint on GET /", async () => {
    const res = await app.request("/")
    const body = (await res.json()) as { endpoints: Record<string,string> }
    for (const id of ["piti", "doit", "xendit", "midtrans", "doku", "duitku"]) {
      expect(body.endpoints[id]).toBe(`POST /${id}`)
    }
  })
})

describe("POST /doit", () => {
  const env: Env = { DOIT_WEBHOOK_SECRET: "doit-whsec", DOMPIKU_WEBHOOK_URL: DOMPIKU }
  const body = JSON.stringify({
    id: "evt_doit1",
    type: "payment.paid",
    created_at: "2026-12-01T03:01:12Z",
    data: { id: "pay_1", status: "paid", reference: "dompiku-INV-9", amount: 150000 },
  })

  afterEach(() => vi.unstubAllGlobals())

  async function sign(secret: string, t: number, raw: string) {
    return `t=${t},v1=${await hmacHex(secret, `${t}.${raw}`, "SHA-256")}`
  }

  it("forwards validly signed payment.paid by data.reference", async () => {
    const fetchMock = stubDownstream()
    const header = await sign("doit-whsec", Math.floor(Date.now() / 1000), body)
    const res = await post("/doit", body, { "PayBridge-Signature": header }, env)
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url).toBe(DOMPIKU)
  })

  it("accepts old timestamps when HMAC is valid (doit docs specify no tolerance)", async () => {
    stubDownstream()
    const header = await sign("doit-whsec", Math.floor(Date.now() / 1000) - 86400, body)
    const res = await post("/doit", body, { "PayBridge-Signature": header }, env)
    expect(res.status).toBe(200)
  })

  it("rejects bad signatures and ACKs webhook.test without forwarding", async () => {
    const fetchMock = stubDownstream()
    const bad = await post("/doit", body, { "PayBridge-Signature": await sign("wrong", Math.floor(Date.now() / 1000), body) }, env)
    expect(bad.status).toBe(401)

    const testBody = JSON.stringify({ id: "evt_t", type: "webhook.test", created_at: "2026-12-01T03:01:12Z", data: { message: "ping" } })
    const ok = await post("/doit", testBody, { "PayBridge-Signature": await sign("doit-whsec", Math.floor(Date.now() / 1000), testBody) }, env)
    expect(ok.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("POST /xendit", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("verifies x-callback-token and forwards by external_id", async () => {
    const fetchMock = stubDownstream()
    const body = JSON.stringify({ id: "inv_1", external_id: "dompiku-INV-1", status: "PAID", amount: 150000 })
    const res = await post("/xendit", body, { "x-callback-token": "tok123" }, {
      XENDIT_WEBHOOK_TOKEN: "tok123",
      DOMPIKU_WEBHOOK_URL: DOMPIKU,
    })
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const bad = await post("/xendit", body, { "x-callback-token": "wrong" }, {
      XENDIT_WEBHOOK_TOKEN: "tok123",
      DOMPIKU_WEBHOOK_URL: DOMPIKU,
    })
    expect(bad.status).toBe(401)
  })

  it("accepts a per-product token and ACKs dashboard test simulations", async () => {
    const fetchMock = stubDownstream()
    const body = JSON.stringify({ id: "x", external_id: "dompiku-INV-2", status: "PAID" })
    const perProduct = await post("/xendit", body, { "x-callback-token": "prod-tok" }, {
      XENDIT_WEBHOOK_TOKEN: "global-tok",
      DOMPIKU_XENDIT_WEBHOOK_TOKEN: "prod-tok",
      DOMPIKU_WEBHOOK_URL: DOMPIKU,
    })
    expect(perProduct.status).toBe(200)

    const testBody = JSON.stringify({ id: "invoice_123124123", external_id: "invoice_123124123", status: "PAID" })
    const sim = await post("/xendit", testBody, {}, {})
    expect(sim.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1) // only the per-product forward
  })
})

describe("POST /midtrans", () => {
  afterEach(() => vi.unstubAllGlobals())
  const env: Env = { MIDTRANS_SERVER_KEY: "SB-Mid-server-key", DOMPIKU_WEBHOOK_URL: DOMPIKU }

  async function signedBody(overrides: Record<string, string> = {}) {
    const fields = {
      order_id: "dompiku-INV-7",
      status_code: "200",
      gross_amount: "150000.00",
      transaction_status: "settlement",
      transaction_id: "tx-1",
      ...overrides,
    }
    const signature_key = await sha512Hex(`${fields.order_id}${fields.status_code}${fields.gross_amount}SB-Mid-server-key`)
    return JSON.stringify({ ...fields, signature_key })
  }

  it("forwards when SHA512 signature_key matches the server key", async () => {
    const fetchMock = stubDownstream()
    const res = await post("/midtrans", await signedBody(), {}, env)
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("rejects a tampered gross_amount with 401", async () => {
    const fetchMock = stubDownstream()
    const body = await signedBody()
    const tampered = body.replace("150000.00", "1.00")
    const res = await post("/midtrans", tampered, {}, env)
    expect(res.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("forwards unverified when no server key is configured (dev fallback)", async () => {
    const fetchMock = stubDownstream()
    const res = await post("/midtrans", await signedBody(), {}, { DOMPIKU_WEBHOOK_URL: DOMPIKU })
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("POST /doku", () => {
  afterEach(() => vi.unstubAllGlobals())
  const env: Env = { DOKU_SECRET_KEY: "doku-secret", DOMPIKU_WEBHOOK_URL: DOMPIKU }
  const body = JSON.stringify({
    order: { invoice_number: "dompiku-INV-55", amount: 150000 },
    transaction: { status: "SUCCESS", date: "2026-12-01T03:01:12Z", original_request_id: "req-orig-1" },
    service: { id: "VIRTUAL_ACCOUNT" },
  })
  const baseHeaders = {
    "Client-Id": "MCH-0001-123",
    "Request-Id": "479b663f-5c9d-400d-8e80-3e548a8f7639",
    "Request-Timestamp": "2026-12-01T03:01:12Z",
  }

  it("forwards when the HMACSHA256 signature over the components matches", async () => {
    const fetchMock = stubDownstream()
    const signature = await dokuSignature("doku-secret", baseHeaders, body)
    const res = await post("/doku", body, { ...baseHeaders, Signature: signature }, env)
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(DOMPIKU)
    expect(init.body).toBe(body)
  })

  it("rejects wrong signature and missing headers with 401", async () => {
    const fetchMock = stubDownstream()
    const wrong = await dokuSignature("other-secret", baseHeaders, body)
    expect((await post("/doku", body, { ...baseHeaders, Signature: wrong }, env)).status).toBe(401)
    expect((await post("/doku", body, { ...baseHeaders }, env)).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("POST /duitku", () => {
  afterEach(() => vi.unstubAllGlobals())
  const apiKey = "duitku-api-key"
  const env: Env = { DUITKU_API_KEY: apiKey, DOMPIKU_WEBHOOK_URL: DOMPIKU }

  function formBody(params: Record<string, string>): string {
    return new URLSearchParams(params).toString()
  }

  it("accepts V1 HMAC signatures and forwards the raw form body", async () => {
    const fetchMock = stubDownstream()
    const params = {
      merchantCode: "D12345",
      amount: "150000",
      merchantOrderId: "dompiku-INV-31",
      resultCode: "00",
      reference: "DREF123",
      paymentCode: "VA",
      publisherOrderId: "PUB123",
    }
    const signature = await hmacHex(apiKey, `${params.merchantCode}${params.amount}${params.merchantOrderId}`, "SHA-256")
    const raw = formBody({ ...params, signature })
    const res = await post("/duitku", raw, { "content-type": "application/x-www-form-urlencoded" }, env)
    expect(res.status).toBe(200)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(DOMPIKU)
    expect(init.body).toBe(raw)
  })

  it("accepts V2 HMAC signatures and rejects tampered callbacks", async () => {
    const fetchMock = stubDownstream()
    const params = {
      merchantCode: "D12345",
      amount: "150000",
      merchantOrderId: "dompiku-INV-32",
      resultCode: "00",
      reference: "DREF124",
      paymentCode: "VA",
      publisherOrderId: "PUB124",
    }
    const v2 = `${params.merchantCode}${params.amount}${params.merchantOrderId}${params.reference}${params.paymentCode}${params.resultCode}${params.publisherOrderId}`
    const signature = await hmacHex(apiKey, v2, "SHA-256")
    const raw = formBody({ ...params, signature })
    expect((await post("/duitku", raw, {}, env)).status).toBe(200)

    const tampered = raw.replace("150000", "150001")
    expect((await post("/duitku", tampered, {}, env)).status).toBe(401)
  })

  it("returns 404 for a validly signed callback with an unknown prefix", async () => {
    stubDownstream()
    const params = { merchantCode: "D12345", amount: "10000", merchantOrderId: "unknown-999", resultCode: "00" }
    const signature = await hmacHex(apiKey, `${params.merchantCode}${params.amount}${params.merchantOrderId}`, "SHA-256")
    const res = await post("/duitku", formBody({ ...params, signature }), {}, env)
    expect(res.status).toBe(404)
  })
})
