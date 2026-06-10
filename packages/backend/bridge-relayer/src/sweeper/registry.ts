/**
 * Fetch shared config (relayer set + L1 contract addresses) from the public
 * address registry — the single source of truth so every sweeper instance
 * agrees on membership and addresses (decentralized-relayer.md §9). Env vars are
 * local-only overrides, handled by the entrypoint.
 *
 * Light + isolated: a direct fetch mirroring `ContractService`'s pointer
 * resolution (a `/latest.json` URL is a `{ version }` pointer; the payload lives
 * at `<base>/<version>.json`). No ContractService / PXE — keeps the sweeper
 * L1-only, which is what lets it run as a tiny standalone container.
 *
 * Registry schema (per network):
 *   {
 *     "l1Addresses": { "<net>": { "token", "portal", "factory" } },
 *     "relayers":    { "<net>": ["0x…", …] }     // populated in CI/CD from KMS keys
 *   }
 */

import type { Address } from "viem"

type FetchLike = typeof fetch

export interface RegistryPayload {
  l1Addresses?: Record<string, { token?: string; portal?: string; factory?: string }>
  relayers?: Record<string, string[]>
}

export interface L1Addresses {
  token?: Address
  portal?: Address
  factory?: Address
}

/** Follow the `/latest.json` → `<base>/<version>.json` pointer; pass any other URL through. */
async function resolveRegistryUrl(url: string, doFetch: FetchLike): Promise<string> {
  if (!url.endsWith("/latest.json")) return url
  const res = await doFetch(url)
  if (!res.ok) throw new Error(`registry pointer ${url} returned ${res.status}`)
  const ptr = (await res.json()) as { version?: unknown }
  if (typeof ptr?.version !== "string" || ptr.version.length === 0) {
    throw new Error(`malformed registry pointer at ${url}: expected { version: string }`)
  }
  return `${url.slice(0, -"/latest.json".length)}/${ptr.version}.json`
}

/** Fetch + resolve the registry payload once. Throws on transport / pointer errors. */
export async function fetchRegistry(
  registryUrl: string,
  doFetch: FetchLike = fetch,
): Promise<RegistryPayload> {
  const resolved = await resolveRegistryUrl(registryUrl, doFetch)
  const res = await doFetch(resolved)
  if (!res.ok) throw new Error(`registry ${resolved} returned ${res.status}`)
  return (await res.json()) as RegistryPayload
}

/** Relayer EOA set for `network` (the rendezvous membership). `[]` if absent. */
export function relayerSetFor(payload: RegistryPayload, network: string): Address[] {
  return (payload.relayers?.[network] ?? []).map((a) => a as Address)
}

/** L1 contract addresses for `network`. Missing keys are `undefined`. */
export function l1AddressesFor(payload: RegistryPayload, network: string): L1Addresses {
  const a = payload.l1Addresses?.[network] ?? {}
  return {
    token: a.token as Address | undefined,
    portal: a.portal as Address | undefined,
    factory: a.factory as Address | undefined,
  }
}
