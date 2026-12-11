export interface Bindings {
  XENDIT_WEBHOOK_TOKEN?: string
  /** Piti signing secret (whsec_...) for live mode. */
  PITI_WEBHOOK_SECRET?: string
  /** Piti signing secret (whsec_...) for test mode, if the test app differs. */
  PITI_WEBHOOK_SECRET_TEST?: string
  /** Fallback target for Piti events without a routable `reference` (e.g. refund.*). */
  PITI_DEFAULT_WEBHOOK_URL?: string
  ROUTES_CONFIG?: string
  VISTEO_WEBHOOK_URL?: string
  CRM_WEBHOOK_URL?: string
  [key: string]: unknown
}

export interface RouteMatch {
  product: string
  targetUrl: string
}
