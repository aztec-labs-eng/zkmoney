import { isAddress, getAddress } from "viem"

export type ResolveResult =
  | { kind: "ok"; depositAddress: `0x${string}` }
  | { kind: "not_found" }
  | { kind: "error"; reason: string }

/**
 * Resolve a fresh stealth deposit address for `tag` from the gateway's
 * mobile-friendly endpoint (the same `GET /deposit-address/:tag` the app's
 * DepositAddressService uses). Never caches (plan R2 — every call mints a fresh
 * address). Maps 200 -> ok, 404 -> not_found, everything else -> error.
 *
 * v1 trusts the gateway's response over HTTPS — the page only renders a payment
 * address, and integrity is transport-level for now.
 *
 * FUTURE: resolve `{name}.zk.money` via viem's ENS CCIP-Read
 * (`getEnsAddress` → the OffchainResolver + `/ccip`) so the stealth address is
 * verified ON-CHAIN by the resolver contract rather than trusted from this HTTP
 * response. That's the canonical ENS path and removes the need to trust the
 * gateway here. See packages/backend/ens-gateway/src/routes/resolve.ts.
 */
export async function resolveDepositAddress(opts: {
  gatewayUrl: string
  tag: string
}): Promise<ResolveResult> {
  const { gatewayUrl, tag } = opts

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

  const depositAddress = (body as { depositAddress?: unknown })?.depositAddress
  if (typeof depositAddress !== "string" || !isAddress(depositAddress)) {
    return { kind: "error", reason: "malformed" }
  }

  return { kind: "ok", depositAddress: getAddress(depositAddress) }
}
