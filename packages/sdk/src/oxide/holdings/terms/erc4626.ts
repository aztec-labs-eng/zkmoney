import { WalletError } from "@obsidion/core/errors"
import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { erc4626Abi } from "viem"
import type { Address, PublicClient } from "viem"
import { executorAdapter } from "../holdingDeployment.js"
import type { RunClient, RunDeposit, TermsAdapter, TermsReader } from "../terms.js"
import type { MoveDirection } from "../conversion.js"

/** The reads a move needs from an ERC-4626 vault. */
export function erc4626Reader(
  client: Pick<PublicClient, "readContract">,
  vault: Address,
): TermsReader {
  const at = { address: vault, abi: erc4626Abi } as const
  return {
    previewDeposit: (assets) =>
      client.readContract({ ...at, functionName: "previewDeposit", args: [assets] }),
    previewRedeem: (shares) =>
      client.readContract({ ...at, functionName: "previewRedeem", args: [shares] }),
    convertToAssets: (shares) =>
      client.readContract({ ...at, functionName: "convertToAssets", args: [shares] }),
  }
}

/** The assets of `vault`'s last deposit or withdraw in the run that ended in `deposit`. */
async function vaultRan(
  client: RunClient,
  vault: Address,
  direction: MoveDirection,
  deposit: RunDeposit,
): Promise<bigint> {
  const logs = await client.getContractEvents({
    address: vault,
    abi: erc4626Abi,
    eventName: direction === "in" ? "Deposit" : "Withdraw",
    fromBlock: deposit.blockNumber,
    toBlock: deposit.blockNumber,
  })
  const ran = logs
    .filter((log) => log.transactionHash === deposit.txHash && log.logIndex < deposit.logIndex)
    .at(-1)
  if (ran?.args.assets === undefined) {
    throw new WalletError("move.routeUnread", `no vault event in ${deposit.txHash}`)
  }
  return ran.args.assets
}

/** An ERC-4626 vault's shares: the vault step deposits its asset and redeems the shares. */
export const erc4626Terms: TermsAdapter = {
  kind: "erc4626",
  bind(client, deployment, executor) {
    const vault = { share: deployment.held.token, asset: deployment.held.asset }
    const { erc4626 } = adapters({
      chainId: deployment.chainId,
      configs: { erc4626: { address: executorAdapter(executor, "erc4626") } },
    })
    const steps = {
      in: (minOut: bigint) => [erc4626.deposit({ vault, minOut })],
      out: (minOut: bigint) => [erc4626.redeem({ vault, minOut })],
    }
    return {
      reader: erc4626Reader(client, vault.share),
      steps: (direction, minOut) => steps[direction](minOut),
      ran: (runs, direction, deposit) => vaultRan(runs, vault.share, direction, deposit),
    }
  },
}
