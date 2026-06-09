import { verifyMessage, keccak256, encodePacked, isAddress, getAddress } from "viem"

export interface DepositResolution {
  depositAddress: `0x${string}`
  token: `0x${string}`
  chainId: number
}

export type ResolveResult =
  | { kind: "ok"; data: DepositResolution }
  | { kind: "not_found" }
  | { kind: "error"; reason: string }

/**
 * Canonical signed tuple for the deposit-address response.
 *
 * MUST match the gateway side byte-for-byte
 * (`packages/backend/ens-gateway/src/services/SigningService.ts`
 * `signDepositResponse`, Unit 6): the EIP-191 personal-sign of
 * `keccak256(abi.encodePacked(tag, depositAddress, token, chainId, expires))`.
 *
 * `tag` is the normalized tag the client requested (the gateway normalizes
 * identically); any divergence makes verification fail closed.
 */
export function depositDigest(
  tag: string,
  depositAddress: `0x${string}`,
  token: `0x${string}`,
  chainId: number,
  expires: number,
): `0x${string}` {
  return keccak256(
    encodePacked(
      ["string", "address", "address", "uint256", "uint64"],
      [tag, depositAddress, token, BigInt(chainId), BigInt(expires)],
    ),
  )
}

/**
 * Resolve a fresh stealth deposit address for `tag` from the gateway and verify
 * its signature before returning it. Never caches (plan R2 — every call mints a
 * fresh address). An unverifiable / expired / tampered response fails closed as
 * `error` so a substituted address is never rendered.
 */
export async function resolveDepositAddress(opts: {
  gatewayUrl: string
  tag: string
  signerAddress: `0x${string}`
  nowSec?: number
}): Promise<ResolveResult> {
  const { gatewayUrl, tag, signerAddress } = opts
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000)

  let res: Response
  try {
    res = await fetch(`${gatewayUrl.replace(/\/$/, "")}/deposit-address/${encodeURIComponent(tag)}`, {
      cache: "no-store",
    })
  } catch {
    return { kind: "error", reason: "network" }
  }

  if (res.status === 404) return { kind: "not_found" }
  if (!res.ok) return { kind: "error", reason: `http_${res.status}` }

  let body: unknown
  try {
    body = await res.json()
  } catch {
    return { kind: "error", reason: "malformed" }
  }

  const b = (body ?? {}) as Record<string, unknown>
  const { depositAddress, token, chainId, expires, signature } = b

  if (
    typeof depositAddress !== "string" ||
    !isAddress(depositAddress) ||
    typeof token !== "string" ||
    !isAddress(token) ||
    typeof chainId !== "number" ||
    typeof expires !== "number" ||
    typeof signature !== "string"
  ) {
    return { kind: "error", reason: "malformed" }
  }

  if (expires <= now) return { kind: "error", reason: "expired" }

  let valid = false
  try {
    valid = await verifyMessage({
      address: signerAddress,
      message: { raw: depositDigest(tag, depositAddress, token, chainId, expires) },
      signature: signature as `0x${string}`,
    })
  } catch {
    return { kind: "error", reason: "bad_signature" }
  }
  if (!valid) return { kind: "error", reason: "signer_mismatch" }

  return {
    kind: "ok",
    data: { depositAddress: getAddress(depositAddress), token: getAddress(token), chainId },
  }
}
