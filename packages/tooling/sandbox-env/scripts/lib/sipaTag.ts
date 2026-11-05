import type { OxideEnvTuple } from "@obsidion/core/types"
import { resolveSipaAddress } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { WalletError } from "@obsidion/core/errors"

/**
 * Sender-side CCIP resolve of `<tag>.<ensDomain>` to a deposit address. The resolver derives the
 * address itself, so — unlike one the wallet derives locally — it is already watched and needs no
 * broadcast from the recipient before the relayer will sweep it.
 */
export async function resolveTag(
  publicClient: PublicClient,
  tuple: OxideEnvTuple,
  tag: string,
): Promise<Address> {
  if (!tuple.sipaResolver) {
    throw new WalletError("config.invalid", "sandbox manifest is missing shared.sipaResolver")
  }
  if (!tuple.ensDomain) {
    throw new WalletError("config.invalid", "sandbox manifest is missing shared.ensDomain")
  }
  const name = `${tag}.${tuple.ensDomain}`
  try {
    // The sdk builds against the @aztec/viem fork; same duck type, incompatible nominal types.
    return await resolveSipaAddress(publicClient as never, tuple.sipaResolver as Address, name)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // The resolver rejects an unowned name; the metadata registry rejects an owner with no record.
    if (
      message.includes("Resolver__UserNotFound") ||
      message.includes("AccountMetadataRegistry__UserRecordNotFound")
    ) {
      throw new WalletError(
        "contact.unregistered",
        `no wallet is registered as "${name}" — onboard it first, or give its SIPA address`,
      )
    }
    throw error
  }
}
