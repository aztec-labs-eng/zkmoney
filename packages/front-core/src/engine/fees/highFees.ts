import { Network } from "@obsidion/core/constants"
import { UNREAD, type QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"
import { loadClaimFpcMaxFeePerGas, type ContractService, type ObsidionWallet } from "@obsidion/sdk"
import type { PublicClient } from "viem"

const POLL_MS = 60_000

export type HighFees = ReturnType<typeof highFees>

/** The fee reads Home warns on, each read every minute while a notice subscribes. */
export function highFees(
  query: QueryFactory,
  l1: { network: Network; publicClient: () => Pick<PublicClient, "getGasPrice"> },
  wallet: Service<Pick<ObsidionWallet, "sponsoredFeesAboveCap">>,
  contractService: Service<ContractService>,
) {
  const needs = { wallet, contractService }
  let client: Pick<PublicClient, "getGasPrice"> | undefined
  return {
    /** L1 gas price in wei; never read on the sandbox, whose price says nothing about real fees. */
    gasPrice:
      l1.network === Network.SANDBOX
        ? UNREAD
        : query("l1GasPrice", {
            load: () => (client ??= l1.publicClient()).getGasPrice(),
            poll: POLL_MS,
          })(),
    /**
     * Whether Aztec fees are above what the current ClaimFPC sponsors, at the fee its published
     * policy declares; read once the wallet and the contract service are built.
     */
    aboveCap: query<[], boolean, typeof needs>("sponsoredFeeCap", {
      needs,
      load: async (_signal, { wallet, contractService }) =>
        wallet.sponsoredFeesAboveCap(await loadClaimFpcMaxFeePerGas(contractService)),
      poll: POLL_MS,
    })(),
  }
}
