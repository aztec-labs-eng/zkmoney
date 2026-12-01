/** The registration pay row's payment: its run, the hold before the wallet prompt, and the saves. */
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { erc20Abi, formatUnits, type Address, type Hex, type PublicClient } from "viem"
import {
  isHoldRefusal,
  L1_RECEIPT_POLL_MS,
  memoryStore,
  readL1DepositTokenBalance,
  registrationAt,
  registrationPayment,
  submissionGone,
  unresolvedSendState,
  type DepositAdmission,
  type DepositTokenOption,
  type FixedAmountLimits,
  type Page,
  type PortalCapacityStore,
  type RegistrationPayRun,
  type Session,
  type SubmittedTx,
  type WalletPrompt,
  type WalletPromptToken,
} from "@obsidion/front-core/headless"
import { isFundingRefusal, runFundingPreflight } from "../deposit/fundingPreflight"
import copy from "../../onboarding/steps/DepositAddress/DepositAddress.copy"

/** What a connected payment to a registration address needs from shared capacity. */
export interface RegistrationFunding {
  /** The bucket of the portal the address forwards to; unset while it is not known. */
  store?: PortalCapacityStore
  /** The portal's answer for the ask; unset until the address's fee is read. */
  admission?: DepositAdmission
  /** A fresh reading fits the ask, so a new payment may start. */
  canFund: boolean
  /** Why a new payment is held, when it is. */
  reason?: string
}

/** The row's own run, the check's refusal, and whether the confirmation is open. */
interface PayState {
  run?: { stage: RegistrationPayRun; hash?: Hex }
  /** The last check refused this payment; nothing was sent. */
  refusal?: string
  confirming: boolean
}

/** What the row's render knows that the flow reads at a command. */
export interface PayInputs {
  address: Address
  chainId: number
  /** Base units; zero means the sender picks the amount. */
  total: bigint
  /** The whole ask when `total` is a top-up's remainder: an address holding it is paid. */
  ask?: bigint
  /** The ask is over a per-deposit limit, so no new payment starts. */
  overLimit?: FixedAmountLimits["over"]
  funding: RegistrationFunding
  account: Address | null
  cleared: boolean
  feeToken: DepositTokenOption
  tokens: DepositTokenOption[]
  pick: DepositTokenOption
}

/** What the flow calls out to: the configured chain, balances, and the connected wallet. */
export const PAY_IO = {
  /** The configured chain's client; a row on another chain refuses. */
  chain(chainId: number, { config, chain }: Pick<Page, "config" | "chain">): PublicClient {
    if (config.l1ChainId !== chainId) throw new WalletError("deposit.switchNetwork")
    return chain.l1Client()
  },
  balance: readL1DepositTokenBalance,
  clients: ({ platform }: Pick<Page, "platform">, chainId: number, from: Address) =>
    platform.l1Wallet.clients(chainId, from),
}

/**
 * `total` (fee-token base units) in `pick`'s base units, rounded up so a coarser token never
 * underpays. The ask sits above the floor by more than the sweep swap's slippage, so parity holds.
 */
export function pickedAmount(
  total: bigint,
  feeDecimals: number,
  pick: { decimals: number },
): bigint {
  const scale = 10n ** BigInt(Math.max(feeDecimals - pick.decimals, 0))
  return (total + scale - 1n) / scale
}

/** What the pay row reads and writes of the session and of the page it runs on. */
export type RegistrationPaySession = Pick<Session, "registrations" | "unresolvedSends"> & {
  page: Page & { walletPrompt: WalletPrompt }
}

/** The registration pay row of one mount. A payment outlives the row: its saves land after it goes. */
export function openRegistrationPayFlow(
  session: RegistrationPaySession,
  latest: () => PayInputs,
  io = PAY_IO,
) {
  const state = memoryStore<PayState>({ confirming: false })
  const set = (patch: Partial<PayState>) => state.set({ ...state.get(), ...patch })

  const pay = async () => {
    const i = latest()
    const { address, chainId, total, ask = total, overLimit, funding, account, cleared, pick } = i
    const { run } = state.get()
    const record = registrationAt(session.registrations.view.get().records, address)
    const hold = unresolvedSendState(session.unresolvedSends.view.get())
    const row = registrationPayment(address, record, hold, run?.stage)
    if (row !== "idle" && row !== "check") return
    let hash = row === "check" ? run?.hash ?? record?.submittedFunding?.txHash : undefined
    let saved = hash === record?.submittedFunding?.txHash ? record?.submittedFunding : undefined
    if (!hash && (overLimit || !funding.canFund || !account || !cleared || total <= 0n)) return
    if (!hash && session.page.walletPrompt.openElsewhere()) {
      set({ refusal: session.page.platform.errors.words(new WalletError("wallet.promptOpen")) })
      return
    }
    const amount = pickedAmount(total, i.feeToken.decimals, pick)
    let failed = false
    let request: WalletPromptToken | undefined
    const submission = crypto.randomUUID()
    const clearHold = () => session.unresolvedSends.apply({ type: "cleared", only: { submission } })
    set({ refusal: undefined })
    set({ run: { stage: hash ? "confirming" : "checking", hash } })
    try {
      const publicClient = io.chain(chainId, session.page)
      // Replaced or dropped, it never lands; an address holding the ask means a replacement paid it.
      const learned = (tx: SubmittedTx) =>
        bestEffort(
          "unknown",
          session.registrations.apply(address, { type: "fundingSubmitted", tx }),
        )
      if (saved && (await submissionGone(publicClient, saved, learned, session.page.now()))) {
        const held = await Promise.all(
          i.tokens.map((t) => io.balance(address, t.address, session.page)),
        )
        if (held.some((b, n) => b.raw >= pickedAmount(ask, i.feeToken.decimals, i.tokens[n]))) {
          set({ run: { stage: "sent", hash } })
          return
        }
        await session.registrations.apply(address, {
          type: "submissionFailed",
          txHash: saved.txHash,
        })
        set({ run: undefined })
        return
      }
      if (!hash) {
        const balance = await io.balance(account!, pick.address, session.page)
        if (balance.raw < amount) {
          set({ run: undefined })
          set({
            refusal: copy.pay.lowBalance(
              balance.display,
              formatUnits(amount, balance.decimals),
              balance.symbol,
            ),
          })
          return
        }
        // A new read of the address's own bucket right before the wallet prompt. It reserves nothing.
        const { store, admission } = funding
        if (!store || !admission || admission.problem) {
          set({ run: undefined })
          set({ refusal: copy.capacityUnconfirmed })
          return
        }
        await runFundingPreflight({ store, required: admission.required, now: session.page.now })
        // Saved before the wallet is asked: after a reload, the wallet may still send it.
        await session.unresolvedSends.apply({
          type: "held",
          send: { address, at: session.page.now(), submission },
        })
        request = session.page.walletPrompt.begin()
        set({ run: { stage: "sending" } })
        const {
          walletClient,
          account: from,
          chain,
        } = await io.clients(session.page, chainId, account!)
        hash = await walletClient.writeContract({
          address: pick.address,
          abi: erc20Abi,
          functionName: "transfer",
          args: [address, amount],
          account: from,
          chain,
        })
        session.page.walletPrompt.settle(request)
        const at = session.page.now()
        const sent = await bestEffort("unknown", publicClient.getTransaction({ hash }))
        saved = { txHash: hash, at, from: sent?.from, nonce: sent?.nonce }
        // A known hash replaces the hold; if it cannot be saved, the hold stays.
        const event = { type: "fundingSubmitted", tx: saved } as const
        if (await bestEffort("unknown", session.registrations.apply(address, event)))
          void bestEffort("unknown", clearHold())
      }
      set({ run: { stage: "confirming", hash }, confirming: false })
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: session.page.pace.foreignMs(L1_RECEIPT_POLL_MS),
        onReplaced: ({ reason, transaction }) => {
          hash = transaction.hash
          failed = reason !== "repriced"
        },
      })
      failed ||= receipt.status !== "success"
      if (failed) throw new WalletError("deposit.fundingFailed", hash)
      if (hash !== saved?.txHash) {
        const tx = { at: session.page.now(), ...saved, txHash: hash }
        const repriced = { type: "fundingSubmitted", tx } as const
        await bestEffort("unknown", session.registrations.apply(address, repriced))
      }
      set({ run: { stage: "sent", hash } })
    } catch (e) {
      // Nothing was sent under this submission; its hold goes.
      if (!hash) void bestEffort("unknown", clearHold())
      if (failed && saved) {
        const failure = { type: "submissionFailed", txHash: saved.txHash } as const
        void bestEffort("unknown", session.registrations.apply(address, failure))
      }
      // An RPC error or timeout does not prove failure: recheck the same hash, never resend it.
      set({ run: hash && !failed ? { stage: "check", hash } : undefined })
      const { errors, l1Wallet } = session.page.platform
      if (e instanceof WalletError && e.code === "wallet.promptOpen")
        set({ refusal: errors.words(e) })
      else if (session.page.walletPrompt.cancelled(request)) return
      else if (isFundingRefusal(e)) set({ refusal: errors.words(e) })
      else if (isHoldRefusal(e)) set({ refusal: errors.words(e) })
      else if (l1Wallet.isDisconnect(e))
        errors.report(
          new WalletError("registration.walletDisconnected", undefined, { cause: e }),
          "registration:fund",
        )
      else if (l1Wallet.isWrongNetwork(e)) {
        set({ refusal: copy.pay.wrongNetwork(session.page.config.l1Chain.name) })
      } else if (!l1Wallet.isRejection(e)) errors.report(e, "registration:fund")
    } finally {
      session.page.walletPrompt.settle(request)
    }
  }

  return {
    state: state.readonly,
    start() {},
    pay,
    /** Back to the ask; the address's hold stays until the wallet answers the transfer it holds. */
    cancelPrompt() {
      session.page.walletPrompt.cancel()
      set({ run: undefined, confirming: false })
    },
    confirm: () => set({ confirming: true }),
    closeConfirm: () => set({ refusal: undefined, confirming: false }),
  }
}
