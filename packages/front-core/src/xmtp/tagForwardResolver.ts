import type { RegistryTagResolution } from "../core/services/RegistryTagResolver.js"
import { WalletError } from "../engine/errors.js"
import type { ITagForwardResolver } from "./receiverTypes.js"

export function createTagForwardResolver(
  resolveTag: (tag: string) => Promise<RegistryTagResolution>,
): ITagForwardResolver {
  return {
    async resolveL2(tag: string): Promise<{ l2Address: string } | null> {
      let resolution: RegistryTagResolution
      try {
        resolution = await resolveTag(tag)
      } catch (cause) {
        if (cause instanceof WalletError && cause.code === "name.invalid") return null
        throw cause
      }
      return resolution.status === "resolved" ? { l2Address: resolution.l2Address } : null
    },
  }
}

export function hasAddress(addresses: readonly string[], address: string): boolean {
  const needle = address.toLowerCase()
  return addresses.some((a) => a.toLowerCase() === needle)
}
