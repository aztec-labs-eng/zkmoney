/**
 * A DAI pot's ledger as anyone with its link reads it, in a PXE of the reader's own that never proves
 * or signs. Every add is a token `Transfer` to the pot: a relay donation's opens a handshake the pot's
 * keys find, a member's is tagged as the member, whom the link names.
 */
import { decodeFromAbi, type ContractArtifact } from "@aztec/stdlib/abi"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import type { AztecAsyncKVStore } from "@aztec/kv-store"
import { createPXE } from "@aztec/pxe/client/lazy"
import { getPXEConfig } from "@aztec/pxe/config"
import {
  ensureContractRegisteredInPXE,
  OxideTokenContract,
  type Transfer as TransferEvent,
} from "@obsidion/contracts"
import { registerPaylinkContractWithKeys } from "./paylinkKeys.js"
import { PaylinkService, type PaylinkParams } from "../PaylinkService.js"

export interface PotLedger {
  /** Everything ever added, in token base units. */
  raised: bigint
  contributions: number
  /** The newest add. */
  latest?: { amount: bigint; block: number }
}

/** Starts a PXE on `store` that holds only the pot's keys, and returns a read of its ledger. */
export async function openPotLedger(args: {
  node: AztecNode
  store: AztecAsyncKVStore
  params: PaylinkParams
  splitArtifact: ContractArtifact
  tokenArtifact: ContractArtifact
  /** The token a link that names none holds. */
  token: AztecAddress
}): Promise<() => Promise<PotLedger>> {
  const { node, params, splitArtifact, tokenArtifact } = args
  const pxe = await createPXE(
    node,
    { ...getPXEConfig(), proverEnabled: false, autoSync: false },
    { loggers: {}, store: args.store },
  )
  const token = params.potToken ?? args.token
  const { instance, keys } = await PaylinkService.splitFromLink(params, splitArtifact, token)
  const pot = instance.address
  await registerPaylinkContractWithKeys({
    wallet: { pxe },
    instance,
    artifact: splitArtifact,
    keyMaterial: keys,
  })
  await ensureContractRegisteredInPXE(pxe, node, token, async () => tokenArtifact)
  for (const sender of PaylinkService.splitRoster(params).members) {
    await pxe.registerTaggingSecretSource({ kind: "address-derived", sender })
  }

  const transfer = OxideTokenContract.events.Transfer
  const me = pot.toString()
  return async () => {
    await pxe.sync()
    const events = await pxe.getPrivateEvents(transfer.eventSelector, {
      contractAddress: token,
      scopes: [pot],
    })
    const adds = events
      .map((e) => ({
        event: decodeFromAbi([transfer.abiType], e.packedEvent) as TransferEvent,
        block: Number(e.l2BlockNumber),
      }))
      .filter(({ event }) => event.to.toString() === me && event.from.toString() !== me)
    const last = adds.reduce<(typeof adds)[number] | undefined>(
      (a, b) => (a && a.block > b.block ? a : b),
      undefined,
    )
    return {
      raised: adds.reduce((sum, { event }) => sum + BigInt(event.amount), 0n),
      contributions: adds.length,
      ...(last && { latest: { amount: BigInt(last.event.amount), block: last.block } }),
    }
  }
}
