/**
 * The own-wallet exit from a frozen portal as a hook: the user's L1 wallet, what the portal holds,
 * and the run that refunds it all to that wallet, batch by batch. Main first, then Savings, which
 * pays out its own token. The frozen exit page and the cutover's withdrawal both run it.
 */
import { useState } from "react"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { useAccountContext, useAztecContext, useSavingsPosition } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitStage,
} from "../deposit/sipaRecovery"
import { SAVINGS_ASSET } from "../savings/savingsGateway"
import { frozenExitRuntime, frozenSavingsRuntime, recordFrozenRefund } from "./frozenExit"
import type { FrozenExitDone, FrozenExitSent } from "./frozenExitParts"
import { runFrozenExit, type FrozenExitRuntime } from "./frozenExitRun"
import { scanFrozenFunds, sharesUsd, useFrozenFunds } from "./frozenFunds"
import { usePortalFrozen } from "./portalFrozen"

export type FrozenExitStage = L1ExitStage | "proving"

export function useFrozenExit({ source }: { source?: OxideEnvTuple } = {}) {
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  // The build can freeze before its portal does, and refunds need the frozen portal.
  const portalFrozen = usePortalFrozen() || !!source
  const { funds, failed, rescan } = useFrozenFunds({ rescanOnMount: true, source })
  const sharePrice = useSavingsPosition().position?.sharePrice
  const [stage, setStage] = useState<FrozenExitStage>()
  const [sent, setSent] = useState<FrozenExitSent>()
  const [done, setDone] = useState<FrozenExitDone>()

  const chain =
    obsidionWallet && obsidionAccount ? { wallet: obsidionWallet, account: obsidionAccount } : null
  const shareUsd = (shares: bigint) => sharesUsd(shares, sharePrice)
  const refundable = !!funds && funds.main.refundable + (funds.savings?.refundable ?? 0n) > 0n
  const total = funds
    ? funds.main.refundable + (funds.savings ? shareUsd(funds.savings.refundable) : 0n)
    : undefined

  /** Refunds everything to `to`. Resolves once every batch landed, or the user declined. */
  const submit = async (to: Address) => {
    if (!chain || !funds) return
    setStage("proving")
    setSent(undefined)
    const progress: FrozenExitSent = { refunded: 0n, hashes: [] }
    // Savings with nothing refundable yet still has what waits.
    let left = funds.savings && !funds.savings.refundable ? shareUsd(funds.savings.waiting) : 0n
    try {
      const channel = bridgeMode
        ? desktopBridgeChannel({
            destination: to,
            from: to,
            chainId: config.l1ChainId,
            publicClient: l1PublicClient(config),
            display: { title: "Withdraw from zk.money", lines: [["To", to]] },
            onStage: setStage,
          })
        : await injectedWalletChannel(config, { from: to, onStage: setStage })
      const sources: Array<{
        runtime: () => Promise<FrozenExitRuntime | undefined>
        main: boolean
      }> = [
        { runtime: () => frozenExitRuntime(chain, to, source), main: true },
        ...(funds.savings?.refundable
          ? [{ runtime: () => frozenSavingsRuntime(chain, to), main: false }]
          : []),
      ]
      for (const item of sources) {
        const runtime = await item.runtime()
        if (!runtime) continue
        let before = 0n
        const usd = (amount: bigint) => (item.main ? amount : shareUsd(amount))
        const result = await runFrozenExit(runtime, channel, (batch) => {
          const hash = batch.hashes[batch.hashes.length - 1]!
          const amount = batch.refunded - before
          void recordFrozenRefund({
            hash,
            amount,
            to,
            ...(item.main ? {} : { usd: usd(amount), symbol: SAVINGS_ASSET }),
          }).catch((e) => console.warn("[frozen-exit] refund record failed:", e))
          progress.refunded += usd(amount)
          progress.hashes.push(hash)
          before = batch.refunded
          setSent({ ...progress, hashes: [...progress.hashes] })
          setStage("proving")
          void scanFrozenFunds(chain, true, source)
        })
        left += usd(result.stranded + result.waiting)
      }
      setDone({ ...progress, left, to })
    } catch (e) {
      if (!isWalletRejection(e))
        showReportableError(e, "withdraw:frozen-refund", { title: "Withdrawal stopped" })
    } finally {
      setStage(undefined)
      void scanFrozenFunds(chain, true, source)
    }
  }

  const reset = () => {
    setDone(undefined)
    setSent(undefined)
  }

  return {
    l1,
    bridgeMode,
    portalFrozen,
    funds,
    failed,
    rescan,
    shareUsd,
    refundable,
    total,
    stage,
    sent,
    done,
    submit,
    reset,
    chain,
  }
}
