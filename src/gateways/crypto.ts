/**
 * Crypto helpers shared by gateway adapters (WebCrypto, Cloudflare Workers-safe).
 */

const encoder = new TextEncoder()

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/** Constant-time equality for byte arrays / strings. */
export function timingSafeEqual(a: Uint8Array | string, b: Uint8Array | string): boolean {
  const bytesA = typeof a === "string" ? encoder.encode(a) : a
  const bytesB = typeof b === "string" ? encoder.encode(b) : b
  if (bytesA.length !== bytesB.length) return false
  let diff = 0
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i]
  }
  return diff === 0
}

async function hmacKey(secret: string, hash: "SHA-256" | "SHA-512"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash },
    false,
    ["sign"],
  )
}

export async function hmacHex(secret: string, payload: string, hash: "SHA-256" | "SHA-512"): Promise<string> {
  const key = await hmacKey(secret, hash)
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload))
  return bytesToHex(new Uint8Array(signature))
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  return hmacHex(secret, payload, "SHA-256")
}

export async function hmacSha256Base64(secret: string, payload: string): Promise<string> {
  const key = await hmacKey(secret, "SHA-256")
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload))
  return bytesToBase64(new Uint8Array(signature))
}

/** Plain (non-HMAC) SHA-512 hex digest — used by Midtrans signature_key. */
export async function sha512Hex(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-512", encoder.encode(payload))
  return bytesToHex(new Uint8Array(digest))
}

/** Base64-encoded SHA-256 digest of the raw body — DOKU `Digest` component. */
export async function sha256Base64(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(payload))
  return bytesToBase64(new Uint8Array(digest))
}
