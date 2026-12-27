import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { PXECreationOptions } from "@aztec-labs/pxe/client/lazy"
import type { ContractService } from "@obsidion/contracts"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import {
  decodeCardControl,
  assertCardVaultProfile,
  type CardFastWithdrawalProfile,
} from "./execution.js"
import { restoreCardVault, type RestoredCardVaultDescriptor } from "./restoredVault.js"
import { verifyCardHeaderFinality, type CardFinalityConfig } from "./finality.js"
import { cardWithdrawalDomainFields } from "./fastWithdrawal.js"

export interface CardFinalizedControlInput {
  finality: CardFinalityConfig
  descriptor: RestoredCardVaultDescriptor
  profile: CardFastWithdrawalProfile
  contracts: Pick<ContractService, "getArtifactForClass">
}

/** Owns a separate finalized PXE. Its store must never be the active send wallet's store. */
export async function openCardFinalizedReader(
  input: CardFinalizedControlInput,
  store: NonNullable<PXECreationOptions["store"]>,
) {
  const wallet = await ObsidionWallet.create(
    input.finality.node,
    { syncChainTip: "finalized", proverEnabled: false },
    { store, loggers: {} },
    {
      networkId: input.finality.rollupAddress,
      chainInfo: {
        l1ChainId: input.finality.l1ChainId,
        rollupVersion: input.finality.protocolVersion.toNumber(),
      },
    },
  )
  return {
    read: (signal?: AbortSignal) => readCardFinalizedControl(wallet, input, signal),
    close: () => wallet.pxe.stop(),
  }
}

/** Internal read for the factory-created finalized PXE. Tests exercise this read without opening browser storage. */
export async function readCardFinalizedControl(
  wallet: ObsidionWallet,
  input: CardFinalizedControlInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const restored = await restoreCardVault(
    wallet,
    input.contracts,
    input.finality.node,
    input.descriptor,
  )
  assertCardVaultProfile(restored, input.profile)
  const p = restored.config.program
  const domain = [
    p.posting_version,
    p.chain_id.toBigInt(),
    ...p.rollup_id,
    ...p.program_id_hash,
    p.token.toBigInt(),
    restored.config.buffer.toBigInt(),
  ]
  if (
    !p.protocol_version.equals(input.finality.protocolVersion) ||
    !domain.every(
      (value, index) => value === cardWithdrawalDomainFields(input.finality.domain)[index],
    )
  )
    throw new Error("card_finality_deployment_mismatch")
  signal?.throwIfAborted()
  await wallet.pxe.sync()
  signal?.throwIfAborted()
  const before = await wallet.pxe.getSyncedBlockHeader()
  const getter = restored.contract.methods.get_control
  if (!getter) throw new Error("card_control_read_unavailable")
  const control = decodeCardControl(
    (
      await getter().simulate({
        from: NO_FROM,
        additionalScopes: [input.descriptor.address],
      })
    ).result,
  )
  const after = await wallet.pxe.getSyncedBlockHeader()
  signal?.throwIfAborted()
  if (!(await before.hash()).equals(await after.hash()))
    throw new Error("card_recovery_anchor_changed")
  const finalized = await verifyCardHeaderFinality(input.finality, before)
  signal?.throwIfAborted()
  return finalized ? { ...finalized, vault: input.descriptor.address, control } : null
}
