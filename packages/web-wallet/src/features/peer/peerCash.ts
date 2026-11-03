import { useEffect, useState } from "react"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { nextOperationId } from "@obsidion/sdk"
import {
  cashOutDeployment,
  freeCashOutIndex,
  planCashOut,
  type CashOutDeployment,
  type CashOutPayout,
  type CashOutRecord,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { getConfig } from "../../config/env"
import { getOxideDeployment } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { session } from "../../platform/session"
import { runOperation } from "../operations/operations"
import {
  burnContext,
  ownSwapRecoverer,
  runSponsoredBurn,
  type WithdrawDeps,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import { SWAP_ROUTE_SHOWCASE } from "../withdraw/freshAddressAvailability"

/** The least DAI a cash-out burns: one goes to Base gas, and Peer's buyers rarely take less than ten. */
export const MIN_CASH_OUT_DAI = 10n * 10n ** 18n

/**
 * The apps a cash-out can be paid through: those Peer Cash takes without an identity check, and that had buyers in
 * Peer's indexer in October 2026. Revolut lists the currencies its buyers pay in most.
 */
export const CASH_OUT_APPS = [
  { platform: "revolut", name: "Revolut", currencies: ["USD", "EUR", "GBP"] },
  { platform: "cashapp", name: "Cash App", currencies: ["USD"] },
  { platform: "zelle", name: "Zelle", currencies: ["USD"] },
  { platform: "chime", name: "Chime", currencies: ["USD"] },
] as const

export type CashOutApp = (typeof CASH_OUT_APPS)[number]

/**
 * The route of the pinned deployment, or undefined when it has no multi-step feature or binds it to another bridge
 * than the one the wallet burns from.
 */
export async function loadCashOutDeployment(): Promise<CashOutDeployment | undefined> {
  const { deployment, pinned } = await getOxideDeployment(getConfig())
  const route = cashOutDeployment(deployment)
  return route && route.portal.toLowerCase() === pinned.portal.toLowerCase() ? route : undefined
}

/** Whether the wallet can cash out in place: mainnet, and a deployment with the route. `undefined` while it reads. */
export function useCashOutAvailable(): boolean | undefined {
  const [available, set] = useState<boolean>()
  useEffect(() => {
    if (SWAP_ROUTE_SHOWCASE) return set(true)
    if (getConfig().l1ChainId !== 1) return set(false)
    void loadCashOutDeployment().then(
      (deployment) => set(!!deployment),
      () => set(false),
    )
  }, [])
  return available
}

/**
 * Burns `amount` DAI into the cash-out route: the withdrawal lands USDC and gas on a fresh Base account, which the
 * session's cash-out task then lists on Peer for `payouts`.
 */
export function startCashOut(
  deps: WithdrawDeps,
  amount: bigint,
  payouts: readonly CashOutPayout[],
  onStage: (stage: WithdrawStage) => void,
): Promise<CashOutRecord> {
  return runOperation(
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary: "Cash out with Peer" },
    async (op) => {
      const deployment = await loadCashOutDeployment()
      if (!deployment) throw new WalletError("invariant", "No cash-out route on this deployment")
      const { cashOuts, cashOutPorts } = session()
      const [secret, ports] = await Promise.all([getAuthService().getSecretKey(), cashOutPorts()])
      if (!secret || !ports) throw new WalletError("unknown", "The wallet is locked")
      const index = await freeCashOutIndex(cashOuts, ports)
      const nonce = Fr.random().toString() as Hex
      const recipient = ports.account(index).address
      const ctx = await burnContext(deps, recipient)
      const { account: recoveryAccount } = await ownSwapRecoverer(ctx.tuple, secret)
      const plan = planCashOut({
        deployment,
        masterSecret: secret,
        index,
        recoveryAccount,
        amount,
        proverTip: 0n,
        relayerTip: WITHDRAW_RELAYER_TIP,
        nonce,
      })
      const { record: withdrawal } = await runSponsoredBurn(
        op,
        deps,
        ctx,
        {
          recipient: plan.account.address,
          recipientAlias: "Peer cash-out",
          amount,
          options: {
            route: {
              executor: deployment.executor,
              userPayload: plan.userPayload,
              withdrawalFee: 0n,
            },
          },
        },
        onStage,
      )
      const now = Date.now()
      const record: CashOutRecord = {
        id: plan.account.address.toLowerCase(),
        index,
        address: plan.account.address as Address,
        payouts,
        amount,
        minUsdc: plan.minUsdc,
        withdrawal: withdrawal.localId,
        phase: "withdrawing",
        createdAt: now,
        updatedAt: now,
      }
      await cashOuts.create(record)
      return record
    },
  )
}
