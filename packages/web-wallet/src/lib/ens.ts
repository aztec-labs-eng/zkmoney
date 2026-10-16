import type { EnsClient } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  zeroAddress,
  type Address,
} from "viem"
import { normalize } from "viem/ens"
import { getConfig, l1ChainFor, l1Transport } from "../config/env"

/** A client for the active L1, or null when that chain has no ENS registry (a local chain). */
export function ensClient(): EnsClient | null {
  const config = getConfig()
  const chain = l1ChainFor(config.l1ChainId)
  if (!chain.contracts?.ensUniversalResolver) return null
  return createPublicClient({ chain, transport: l1Transport(config) })
}

/** Dotted text with no empty label: what ENS's guidelines say to look up. */
function looksLikeName(text: string): boolean {
  return text.includes(".") && !text.split(".").includes("")
}

/** Typed text as a normalized ENS name, or undefined when it isn't one. */
export function ensNameOf(text: string): string | undefined {
  if (!looksLikeName(text)) return undefined
  try {
    return normalize(text)
  } catch {
    return undefined
  }
}

/** Universal Resolver reverts that mean the name has no address, not that the lookup failed. */
const NO_ADDRESS = new Set([
  "ResolverNotFound",
  "ResolverNotContract",
  "UnsupportedResolverProfile",
])

/**
 * The address an ENS name points to on the active L1, or null when it points nowhere. Throws when
 * the lookup itself fails (RPC, resolver, or offchain gateway). Uncached: stealth-address names
 * (e.g. Fluidkey *.fkey.id) answer a fresh address per lookup.
 */
export async function lookupEnsAddress(name: string): Promise<Address | null> {
  const client = ensClient()
  if (!client) return null
  try {
    const address = await client.getEnsAddress({ name, strict: true })
    return address && address !== zeroAddress ? address : null
  } catch (err) {
    const revert =
      err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError)
    if (
      revert instanceof ContractFunctionRevertedError &&
      NO_ADDRESS.has(revert.data?.errorName ?? "")
    )
      return null
    throw err
  }
}

export type EnsLookup =
  | { name?: undefined }
  | { name: string; state: "resolving" | "missing" | "invalid" | "error"; address?: undefined }
  | { name: string; state: "found"; address: Address }

/**
 * Resolves `text` when it is an ENS name, 300 ms after it stops changing. Every new entry of a name
 * looks it up afresh and reads as resolving until then, so a stealth name never reuses an address.
 */
export function useEnsAddress(text: string): EnsLookup {
  const name = ensNameOf(text)
  const [result, setResult] = useState<Address | null | "error">()
  const [lookedUp, setLookedUp] = useState(name)
  if (lookedUp !== name) {
    setLookedUp(name)
    setResult(undefined)
  }
  useEffect(() => {
    if (!name) return
    let live = true
    const timer = setTimeout(() => {
      lookupEnsAddress(name).then(
        (address) => live && setResult(address),
        () => live && setResult("error"),
      )
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [name])
  if (!name) return looksLikeName(text) ? { name: text, state: "invalid" } : {}
  if (result === undefined) return { name, state: "resolving" }
  if (result === null) return { name, state: "missing" }
  if (result === "error") return { name, state: "error" }
  return { name, state: "found", address: result }
}
