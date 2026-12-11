/**
 * Backwards-compatible re-export. The Piti implementation now lives in
 * `src/gateways/piti.ts` behind the shared GatewayAdapter interface;
 * this shim keeps existing imports (`from "./piti"`) working.
 */
export { extractPitiReference, getPitiWebhookSecrets, verifyPitiSignature, pitiAdapter } from "./gateways/piti"
