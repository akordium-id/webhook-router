import type { GatewayAdapter } from "./types"
import { pitiAdapter } from "./piti"
import { doitAdapter } from "./doit"
import { xenditAdapter } from "./xendit"
import { midtransAdapter } from "./midtrans"
import { dokuAdapter } from "./doku"
import { duitkuAdapter } from "./duitku"

export type { GatewayAdapter, ParsedWebhook, WebhookInput } from "./types"
export { pitiAdapter } from "./piti"
export { doitAdapter } from "./doit"
export { xenditAdapter } from "./xendit"
export { midtransAdapter } from "./midtrans"
export { dokuAdapter } from "./doku"
export { duitkuAdapter } from "./duitku"

/**
 * Gateway registry — the single place that wires adapters into the router.
 * To add/swap a gateway: implement GatewayAdapter in `src/gateways/<id>.ts`
 * and add it here. The generic handler in src/index.ts serves every
 * registered adapter at its `path` with identical routing/forwarding logic.
 */
export const gateways: GatewayAdapter[] = [
  pitiAdapter,
  doitAdapter,
  xenditAdapter,
  midtransAdapter,
  dokuAdapter,
  duitkuAdapter,
]

export function getGatewayById(id: string): GatewayAdapter | undefined {
  return gateways.find((gateway) => gateway.id === id)
}
