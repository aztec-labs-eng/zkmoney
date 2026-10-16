import type { EnsClient } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import { createPublicClient, zeroAddress, type Address } from "viem"
import { normalize } from "viem/ens"
import { getConfig, l1ChainFor, l1Transport } from "../config/env"

/** A client for the active L1, or null when that chain has no ENS registry (a local chain). */
export function ensClient(): EnsClient | null {
  const config = getConfig()
  const chain = l1ChainFor(config.l1ChainId)
  if (!chain.contracts?.ensUniversalResolver) return null
  return createPublicClient({ chain, transport: l1Transport(config) })
}

/** Typed text as a normalized ENS name, or undefined when it isn't one. */
export function ensNameOf(text: string): string | undefined {
  if (!text.includes(".") || text.startsWith("0x")) return undefined
  try {
    return normalize(text)
  } catch {
    return undefined
  }
}

/**
 * The address an ENS name points to on the active L1, or null when it points nowhere. Uncached:
 * stealth-address names (e.g. Fluidkey *.fkey.id) answer a fresh address per lookup.
 */
export async function lookupEnsAddress(name: string): Promise<Address | null> {
  const client = ensClient()
  if (!client) return null
  const address = await client.getEnsAddress({ name })
  return address && address !== zeroAddress ? address : null
}

export type EnsLookup =
  | { name?: undefined }
  | { name: string; state: "resolving" | "missing" | "error"; address?: undefined }
  | { name: string; state: "found"; address: Address }

/** Resolves `text` when it is an ENS name, 300 ms after it stops changing. */
export function useEnsAddress(text: string): EnsLookup {
  const name = ensNameOf(text)
  const [result, setResult] = useState<{ name: string; address: Address | null | "error" }>()
  useEffect(() => {
    if (!name) return
    let live = true
    const timer = setTimeout(() => {
      lookupEnsAddress(name).then(
        (address) => live && setResult({ name, address }),
        () => live && setResult({ name, address: "error" }),
      )
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [name])
  if (!name) return {}
  const address = result?.name === name ? result.address : undefined
  if (address === undefined) return { name, state: "resolving" }
  if (address === null) return { name, state: "missing" }
  if (address === "error") return { name, state: "error" }
  return { name, state: "found", address }
}
