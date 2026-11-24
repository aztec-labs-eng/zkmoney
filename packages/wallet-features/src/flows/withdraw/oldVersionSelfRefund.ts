/**
 * Process manually: when no relayer ran a refund of an old-version withdrawal, the user sends it from
 * their own L1 wallet. The refund is rebuilt with the same notes, recipient and tip. Only the tip
 * recipient changes, as a relayer would name itself: the proof and the enclave's signature leave it
 * open. The channel's `target` takes the tip, as in `selfFinalize`.
 */
import { toHex, type Address, type Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type {
  OldVersionRefund,
  OldVersionWithdrawal,
  L1ExitChannel,
  L1ExitStage,
  PageChainConfig,
  RefundedMoves,
  WalletPlatform,
} from "@obsidion/front-core/headless"
import { usdAtomicFloor } from "../../format"
import {
  noteOldVersionWithdrawn,
  openOldVersionExit,
  withdrawableSourceFor,
  type OldVersionExit,
} from "../migration/oldVersionWithdraw"
import {
  noteSelfRefunded,
  settleOldVersionWithdrawal,
  type OldVersionPage,
} from "./oldVersionWithdrawals"

const ALREADY_RAN =
  "A relayer sent this withdrawal first and the money has already reached the recipient."

export interface SelfRefundDeps {
  channel: L1ExitChannel
  /** The refund's source, with `tipRecipient` named to take the tip. */
  open: (tipRecipient: Address) => Promise<OldVersionExit>
  /** Reads which refunds ran and saves them; resolves to the record as saved. */
  settle: (id: string) => Promise<OldVersionWithdrawal | null>
  /** Saves `refund` as run by `hash`. */
  saveRun: (id: string, refund: OldVersionRefund, hash: Hex) => Promise<unknown>
}

/** Send `refund` of `record` from the channel's wallet. Resolves to the L1 tx hash. */
export async function selfRefundOldVersionWithdrawal(
  record: OldVersionWithdrawal,
  refund: OldVersionRefund,
  deps: SelfRefundDeps,
): Promise<Hex> {
  const ran = async () =>
    !!(await deps.settle(record.id))?.refunds.find((r) => r.l2TxHash === refund.l2TxHash)?.l1TxHash
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (await ran()) throw new Error(ALREADY_RAN)
  const exit = await deps.open(deps.channel.target)
  return await exit.lock(async () => {
    const { candidates } = await exit.runtime.candidates({ fresh: true })
    const picked = refund.ids.map((id) => candidates.find((c) => c.id === id))
    if (picked.some((c) => !c)) {
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (await ran()) throw new Error(ALREADY_RAN)
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      throw new Error(
        "This withdrawal's money can't be refunded right now. Try again in a little while.",
      )
    }
    const kind = picked[0]!.kind
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (picked.some((c) => c!.kind !== kind)) throw new Error("This refund mixes kinds of funds")
    let hash: Hex
    try {
      const { operation } = await exit.runtime.build(
        { kind, ids: refund.ids },
        record.to as Address,
        WITHDRAW_RELAYER_TIP,
      )
      hash = await deps.channel.sendTransaction(
        operation.target.toString() as Address,
        toHex(operation.calldata),
      )
    } catch (e) {
      // A relayer that ran it after the read fails the rebuild or the gas estimate.
      // eslint-disable-next-line local/no-swallow, no-restricted-syntax -- ZKM-1671
      if (await ran().catch(() => false)) throw new Error(ALREADY_RAN)
      throw e
    }
    if (!(await deps.channel.waitForReceipt(hash))) {
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      if (await ran()) throw new Error(ALREADY_RAN)
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      throw new Error(
        "It didn't go through, so nothing moved and the withdrawal can still be sent. Try again in a little while.",
      )
    }
    await deps.saveRun(record.id, refund, hash)
    return hash
  })
}

export interface SelfRefundOptions {
  /** Injected-wallet mode: pins the submitting (and tipped) account to the app's selection. */
  from?: Hex
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

/** What a self-refund reads: the records' page, its chain's id and the front's L1 exits. */
export interface SelfRefundPage extends OldVersionPage {
  config: Pick<PageChainConfig, "l1ChainId">
  platform: OldVersionPage["platform"] & Pick<WalletPlatform, "l1">
}

/**
 * An injected wallet submits and is tipped. The desktop helper page picks its account only after the
 * calldata is built, so there the tip goes to the withdrawal's own recipient.
 */
async function refundChannel(
  page: SelfRefundPage,
  record: OldVersionWithdrawal,
  refund: OldVersionRefund,
  opts: SelfRefundOptions,
): Promise<L1ExitChannel> {
  const { l1 } = page.platform
  if (!l1.viaHelperPage()) return await l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  return l1.helperPageChannel({
    destination: record.to as Address,
    chainId: page.config.l1ChainId,
    publicClient: page.chain.l1Client(),
    display: {
      title: "Send your zk.money withdrawal",
      lines: [
        ["Amount", usdAtomicFloor(BigInt(refund.usd))],
        ["Recipient", record.to],
      ],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}

/** Send `refund` of `record` over whichever channel this build has. Resolves to the L1 tx hash. */
export async function selfRefundOldVersion(
  page: SelfRefundPage,
  moves: RefundedMoves,
  record: OldVersionWithdrawal,
  refund: OldVersionRefund,
  opts: SelfRefundOptions,
): Promise<Hex> {
  const source = withdrawableSourceFor(refund.portal)
  if (!source)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("Your money on the old version isn't loaded yet. Try again in a little while.") // debt-check-ignore: copy sweep AZT-354 reworded an existing message
  const hash = await selfRefundOldVersionWithdrawal(record, refund, {
    channel: await refundChannel(page, record, refund, opts),
    open: (tipRecipient) => openOldVersionExit(page, source, tipRecipient),
    settle: (id) => settleOldVersionWithdrawal(page, moves, id),
    saveRun: (id, run, hash) => noteSelfRefunded(page, moves, id, run, hash),
  })
  // The old version holds less now: Home and Withdraw read it again.
  noteOldVersionWithdrawn()
  return hash
}
