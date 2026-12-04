import { TxHash } from "@aztec-labs/aztec.js/tx"
import { WalletError } from "@obsidion/core/errors"
import type { OutcomeNode, TokenServices } from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet, RegisteredTeeSigner } from "@obsidion/sdk"
import { l2TokenService } from "../../token/l2TokenService"

/** What a sponsored send reads of its page: the token's service, and the co-signer of its sends. */
export type SponsoredSendPage = {
  tokenServices: TokenServices
  chain: { teeSignerOfToken(token: string): Promise<RegisteredTeeSigner> }
}

/** The token's service for `account` with the co-signer its sponsored sends go through. */
export async function sponsoredTokenService(
  page: SponsoredSendPage,
  account: ObsidionAccount,
  token: string,
) {
  const { chain } = page
  const [service, signer] = await Promise.all([
    l2TokenService(page, account, token),
    chain.teeSignerOfToken(token),
  ])
  service.setTeeSigner(signer)
  return service
}

/** The wallet's node as `txOutcome` reads it. */
export function walletOutcomeNode(wallet: ObsidionWallet): OutcomeNode {
  return {
    getTxReceipt: async (txHash) => {
      const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
      return {
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash?.toString(),
        executionResult: receipt.executionResult,
      }
    },
    finalizedTimestampMs: async () => {
      const block = await wallet.node.getBlockData("finalized")
      if (!block) throw new WalletError("node.blockUnread", "no finalized block")
      return Number(block.header.globalVariables.timestamp) * 1000
    },
  }
}
