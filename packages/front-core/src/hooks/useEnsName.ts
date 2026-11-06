import { useEffect, useState } from "react"
import type { Address } from "viem"
import type { EnsNames } from "../core/services/ens"

/** The address's ENS primary name, or null until one resolves (or when it has none). */
export function useEnsName(address: string | undefined, names: EnsNames): string | null {
  const [name, setName] = useState<string | null>(null)
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    setName(null)
    if (!address) return
    let live = true
    void names(address as Address).then((n) => live && setName(n))
    return () => {
      live = false
    }
  }, [address, names])
  return name
}
