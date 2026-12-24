export interface Bindings {
  // --- Gateway secrets (global). Per-product variants follow the pattern
  // `<PREFIX>_<SECRET_NAME>`, e.g. DOMPIKU_PITI_WEBHOOK_SECRET. ---
  /** Xendit (+ Piti/doit Xendit-compat) callback token. */
  XENDIT_WEBHOOK_TOKEN?: string
  /** Piti signing secret (whsec_...) for live mode. */
  PITI_WEBHOOK_SECRET?: string
  /** Piti signing secret (whsec_...) for test mode, if the test app differs. */
  PITI_WEBHOOK_SECRET_TEST?: string
  /** Fallback target for Piti events without a routable `reference` (e.g. refund.*). */
  PITI_DEFAULT_WEBHOOK_URL?: string
  /** doit.id webhook signing secret (portal Developer menu). */
  DOIT_WEBHOOK_SECRET?: string
  /** Fallback target for doit events without a routable `reference` (e.g. submerchant.updated). */
  DOIT_DEFAULT_WEBHOOK_URL?: string
  /** Midtrans server key, for SHA512 signature_key verification. */
  MIDTRANS_SERVER_KEY?: string
  /** DOKU secret key (Back Office), for HMACSHA256 signature verification. */
  DOKU_SECRET_KEY?: string
  /** DOKU Client-Id; if set, the Client-Id header must match. */
  DOKU_CLIENT_ID?: string
  /** Duitku API key, for HMAC-SHA256 callback signature verification. */
  DUITKU_API_KEY?: string
  /** Optional explicit opt-in to skip signature verification when no secret is configured (local dev only). */
  ALLOW_UNVERIFIED_WEBHOOKS?: string
  ROUTES_CONFIG?: string
  VISTEO_WEBHOOK_URL?: string
  CRM_WEBHOOK_URL?: string
  [key: string]: unknown
}

export interface RouteMatch {
  product: string
  targetUrl: string
  /** Gateway adapter id that produced this match, when known. */
  gateway?: string
}
