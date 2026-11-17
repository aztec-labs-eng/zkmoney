// A withdrawal's burn: front-core's `runBurn`, its fee paid by the SponsorFPC as a payment's is.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WITHDRAW_RELAYER_TIP, type Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import {
  currentDeployment,
  runBurn,
  withdrawalExecutorFee,
  withdrawalOptions,
  type BurnSession,
  type ChainFacts,
  type ExecutorReads,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionFeeJuicePaymentMethod, TokenService } from "@obsidion/sdk"
import { formatUnits, type Address, type PublicClient } from "viem"
import type { OpenedAccount } from "./engine"
import { refuseMainnet } from "./payments"

export interface WithdrawBurnDeps {
  network: Network
  /** Main's token. */
  token: Pick<TokenService, "fetchTokenInformation" | "exitToL1Private">
  account: Pick<ObsidionAccount, "getAddress" | "makeSpendMetadataResolver">
  /** Gives the token its TEE signer, which a burn needs and a balance read does not. */
  prepare(): Promise<unknown>
  fee(): Promise<ObsidionFeeJuicePaymentMethod>
  chain: Pick<ChainFacts, "oxideTuple" | "tokenMetadata"> & ExecutorReads
  /** The L1 the release is planned over. */
  l1: PublicClient
  session: BurnSession
}

/**
 * The account's burns. Mainnet's SponsorFPC pays no fee, so the page burns nothing there until
 * ZKT-239 pays withdrawals; and the page quotes no swap, so it burns DAI straight to its recipient.
 */
export function openWithdrawBurn(deps: WithdrawBurnDeps): OpenedAccount["burnWithdrawal"] {
  return async (op, plan, screener, onStage, onSent) => {
    refuseMainnet(deps.network)
    if (plan.route.kind !== "direct" || plan.gasAtomic > 0n)
      throw new WalletError("invariant", "the page burns DAI straight to its recipient alone")
    // At the commit point too, as the web wallet's sweep: Oxide's relayer never releases a burn to a
    // recipient it refuses.
    const verdict = await screener.screen(plan.recipient)
    if (!verdict.compliant) {
      const reason = verdict.reason?.message
      throw reason
        ? new WalletError("sweep.addressRefused", reason, { data: { reason } })
        : new WalletError("sweep.addressBlocked")
    }
    const [info, tuple, paymentMethod, resolveSpendMetadata] = await Promise.all([
      deps.token.fetchTokenInformation(),
      deps.chain.oxideTuple.read(),
      deps.fee(),
      deps.account.makeSpendMetadataResolver(),
      deps.prepare(),
    ])
    const [unit, withdrawalFee, deployment] = await Promise.all([
      deps.chain.tokenMetadata(bridgeUnderlying(tuple) as Address).read(),
      withdrawalExecutorFee(deps.chain, tuple),
      currentDeployment(tuple),
    ])
    const { burnAtomic: amount, proverTip } = plan
    const { record } = await runBurn({
      op,
      session: deps.session,
      record: {
        recipient: plan.recipient,
        recipientProvenance: "saved-recipient",
        recipientAlias: plan.name?.trim() || undefined,
        amount: formatUnits(amount, info.decimals),
        rawAmount: amount.toString(),
        relayerTip: WITHDRAW_RELAYER_TIP.toString(),
        ...(withdrawalFee ? { withdrawalFee: withdrawalFee.toString() } : {}),
        ...(proverTip ? { proverTip: proverTip.toString() } : {}),
        tokenSymbol: unit.symbol,
        tokenDecimals: info.decimals,
        phase: "submitting",
        startTime: deps.session.page.now(),
        deployment,
      },
      async burn(seeded, onTxHash) {
        onStage("proving")
        const sent = await deps.token.exitToL1Private(
          EthAddress.fromString(plan.recipient),
          amount.toString(),
          {
            useRawAmount: true,
            withdrawal: withdrawalOptions(deps.l1, tuple),
            proverTip,
            resolveSpendMetadata,
            operationId: op.operationId,
            // The wallet's `sendTx` saves the hash through `onTxHash`, which upstream's type lacks.
            sendOptions: {
              from: deps.account.getAddress(),
              fee: { paymentMethod },
              ...{ onTxHash },
            },
            silent: true,
          },
        )
        // A send that fails rejects `txPromise` too, which `runBurn` hears.
        void bestEffort(
          "tx.failed",
          sent.txHash.then((txHash) => onSent({ localId: seeded.localId, txHash })),
        )
        const burned = await sent.txPromise
        if (burned.blockNumber === undefined)
          throw new WalletError("invariant", "the burn's receipt names no block")
        return { ...burned, blockNumber: Number(burned.blockNumber) }
      },
      minedFigures: async (burned) => ({
        amount: burned.amount.toString(),
        relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      }),
    })
    return record
  }
}
