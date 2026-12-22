import type { RegistryTagResolution } from "../../core/services/RegistryTagResolver"
import { WalletError } from "../errors"
import type { ITagForwardResolver } from "./transferPorts"

/**
 * Sender-tag forward resolution over an injected Registry resolver — always a fresh registry
 * read, never the contact cache. Narrows the rich union to the scan's contract:
 * `resolved` → `{ l2Address }`; notFound / staleRollup / invalid tag → null (permanent reject);
 * a transport throw is rethrown so the scan defers and retries. Platforms supply only their
 * resolver binding.
 */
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
