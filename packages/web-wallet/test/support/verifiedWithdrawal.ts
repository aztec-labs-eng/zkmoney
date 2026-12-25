/** An account that may withdraw over the published limit, and what its withdrawals did. */
import { expect } from "vitest"
import { getAddress, type Address, type Hex } from "viem"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { ProvingStage } from "@obsidion/core/types"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { passThroughScreener, withdrawalAmounts, type AddressScreener } from "@obsidion/front-core"
import {
  DEFAULT_CONTRACTS,
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  WithdrawalCapacityError,
  WithdrawalPayoutError,
  buildClaimFpcPolicy,
  getHardcodedArtifact,
  sponsoredWithdrawalCapacity,
  type ClaimFpcAllowance,
  type ClaimSponsorContext,
  type HeldCredential,
  type WithdrawalMessage,
  type WithdrawalOptions,
  type WithdrawalSettlement,
} from "@obsidion/sdk"
import { openHandOffFlow } from "@obsidion/wallet-features/flows/operations/handOffFlow"
import { planDirectWithdrawal } from "@obsidion/wallet-features/flows/withdraw/reviewedWithdrawal"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { CENT, type WithdrawPlan } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import {
  openWithdrawFlow,
  sendPlan,
  withdrawFlowDeps,
  withdrawInitial,
  type WithdrawInputs,
  type WithdrawScreenSession,
} from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import { withdrawVerifiedCeiling } from "@obsidion/wallet-features/flows/withdrawVerified"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { DEMO_TX_AMOUNT_CAP, DEMO_WITHDRAWAL_FEE } from "../../src/dev/fakeL1Rpc"
import { activeNamespace, switchSession } from "../../src/session/session"
import { fakeExecutors, fakeReads } from "./fakeReads"
import { defaultConfig, testCore, testPage } from "./page"
import { LIMIT } from "./publicLimit"
import { answered, testQuery } from "./query"
import { openTestSession } from "./session"
import { sendLikeTheWallet, type WalletSendOptions } from "./submitBoundary"
import {
  VERIFIED_DEPLOYMENT,
  VERIFIED_PROFILE,
  VERIFIED_ROUTES,
  VERIFIED_TOKEN,
} from "./verifiedDeployment"

/** The published limit, in base units. */
export const PUBLISHED = BigInt(LIMIT) * 10n ** BigInt(DEFAULT_DECIMALS)
/** The most one message to Ethereum may carry. */
export const NETWORK_MAX = DEMO_TX_AMOUNT_CAP

const TOKEN_ARTIFACT = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
export const OPEN_POLICY = await buildClaimFpcPolicy([
  { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: 1n },
])
/** A policy that budgets each call, which carries one message. */
export const PER_CALL_POLICY = await buildClaimFpcPolicy([
  { kind: KIND_BY_ADDRESS, target: new Fr(1n), selector: new Fr(1n), max_fee: 1n },
])
/** The most messages the account's sponsor carries in one transaction. */
export const CAPACITY = sponsoredWithdrawalCapacity(OPEN_POLICY, TOKEN_ARTIFACT)

/** What the review's speed tips the prover, a test input. */
const PROVER_TIP = 40n * CENT
/** What each message pays out of its debit, whatever the speed. */
export const MESSAGE_FEE = DEMO_WITHDRAWAL_FEE + WITHDRAW_RELAYER_TIP

export const RECIPIENT = `0x${"dd".repeat(20)}` as Address
export const HELD: HeldCredential = { validUntil: Math.floor(Date.now() / 1000) + 365 * 86_400 }

const PORTAL = getAddress(VERIFIED_ROUTES.bridge.portal)
const EXECUTORS = fakeExecutors(PORTAL, DEMO_WITHDRAWAL_FEE)
/** The executor a direct withdrawal pays. */
export const EXECUTOR = EXECUTORS.tuple.stablecoinWithdrawalExecutor as Address
const TUPLE = {
  ...EXECUTORS.tuple,
  accountFactory: `0x${"af".repeat(20)}`,
  swapEscrowFactoryV2: `0x${"fa".repeat(20)}`,
  l2Broadcaster: `0x${"1b".repeat(32)}`,
  portal: PORTAL,
  token: VERIFIED_TOKEN,
  l2Token: VERIFIED_ROUTES.bridge.l2Token,
}
/** The passkey secret, and the Oxide account the factory predicts from it. */
const SECRET = { toString: () => `0x${"11".repeat(32)}` }
const OXIDE_ACCOUNT = `0x${"ac".repeat(20)}`

const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
/** The hash of the `n`th burn, from 1. */
export const txHash = (n: number) => word(n)

/** Opens the page of the verified deployment; each test runs it before {@link wallet}. */
export function openVerifiedPage(): void {
  const page = testPage(
    { getSecretKey: async () => SECRET },
    {
      ...defaultConfig,
      features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
    },
  )
  Object.assign(
    page.chain,
    fakeReads({
      oxideTuple: () => TUPLE,
      oxideDeployment: () => VERIFIED_DEPLOYMENT,
      currentTxAmountCap: () => NETWORK_MAX,
      withdrawalExecutorAt: EXECUTORS.withdrawalExecutorAt,
      tokenMetadata: () => ({ symbol: "DAI", decimals: DEFAULT_DECIMALS }),
      l1Client: () => ({
        readContract: async () => OXIDE_ACCOUNT,
        getCode: async () => undefined,
      }),
    }),
    { acrossEscrowFactory: async () => `0x${"fc".repeat(20)}` },
  )
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
}

/** The fewest messages that carry `debit`. */
export const messagesFor = (debit: bigint) => Number((debit + NETWORK_MAX - 1n) / NETWORK_MAX)

/**
 * The review of `debit` sent to Ethereum, `over` in place; Faster unless `proverTip` is zero. It
 * counts no capacity: what one transaction carries is the send's to say.
 */
export const planOf = (
  debit: bigint,
  over: Partial<WithdrawPlan> = {},
  proverTip = PROVER_TIP,
): WithdrawPlan => ({
  recipient: RECIPIENT,
  chainId: 1,
  coin: "DAI",
  amountAtomic: debit,
  gasAtomic: 0n,
  burnAtomic: debit,
  receivedAtomic: debit - BigInt(messagesFor(debit)) * MESSAGE_FEE - proverTip,
  receivedDecimals: DEFAULT_DECIMALS,
  speed: proverTip > 0n ? "faster" : "standard",
  proverTip,
  route: {
    kind: "direct",
    reviewed: planDirectWithdrawal(
      debit,
      {
        portal: PORTAL,
        executor: EXECUTOR,
        withdrawalFee: DEMO_WITHDRAWAL_FEE,
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        proverTip,
      },
      { txAmountCap: NETWORK_MAX, capacity: messagesFor(debit) },
    )!,
  },
  fresh: false,
  ...over,
})

/** One message to Ethereum. */
interface ExitMessage {
  recipient: string
  debit: bigint
  proverTip: bigint
}

/** What an account's withdrawals did. */
export interface Outcome {
  /** What the node took, in order. */
  messages: ExitMessage[]
  /** Each stored withdrawal: what it burned, what its recipient is left with, and whether it mined. */
  stored: { gross: bigint; net: bigint; mined: boolean }[]
  /** An Operation is live, or ended without settling. */
  unsettled: boolean
}

/** The outcome of a withdrawal that sent nothing and left nothing behind. */
export const NOTHING: Outcome = { messages: [], stored: [], unsettled: false }

const total = (amounts: readonly bigint[]) => amounts.reduce((sum, amount) => sum + amount, 0n)

/** `plan` went whole to its recipient as the fewest messages that fit, kept as one withdrawal. */
export function expectAsReviewed({ messages, ...kept }: Outcome, plan: WithdrawPlan): void {
  const { recipient, proverTip, burnAtomic, receivedAtomic } = plan
  const debits = messages.map(({ debit }) => debit)
  expect(messages).toHaveLength(messagesFor(burnAtomic))
  expect(messages.every((message) => message.recipient === recipient)).toBe(true)
  expect(debits.every((debit) => debit <= NETWORK_MAX)).toBe(true)
  expect(total(debits)).toBe(burnAtomic)
  const tips = messages.map((message) => message.proverTip).filter((tip) => tip > 0n)
  expect(tips).toEqual(proverTip > 0n ? [proverTip] : [])
  expect(kept).toEqual({
    stored: [{ gross: burnAtomic, net: receivedAtomic, mined: true }],
    unsettled: false,
  })
}

/** An allowance with uses left, on a rail that renews daily. */
export const ALLOWANCE = { subscribed: true, uses: 100, maxTx: 100, refillPeriod: 86_400 }

/** What the chain names one message by, once its burn is sent. */
interface Identity {
  withdrawalId: Hex
  messageHash: Hex
  finalizationRequest: Hex
}

interface Given {
  /** What the account holds, or the read that says so. */
  credential?: HeldCredential | null | (() => Promise<HeldCredential | null>)
  /** The policy of each sponsor the page answers with, in turn; the last one stays. */
  policies?: ClaimSponsorContext["policy"][]
  /** What the chain reads of the account's sponsored allowance; a throw fails the read. */
  allowance?: () => ClaimFpcAllowance | Promise<ClaimFpcAllowance>
  /** The verdict on the recipient; every address passes unless it says otherwise. */
  screen?: AddressScreener["screen"]
  /** What a direct withdrawal settles on by now. */
  settles?: (settlement: WithdrawalSettlement) => WithdrawalSettlement
  /** What the burn's messages are named, in order; one word of its own each otherwise. */
  identities?: readonly Identity[]
  /** Runs as the sponsor is read, and as the sdk prepares the prompt, past the last check. */
  onSponsor?: () => void
  onBeforePrompt?: () => void
  /** Runs at the passkey prompt, and once the user has answered it. */
  onPrompt?: () => void
  onSigned?: () => void
  /** Runs as the burn is proven, and once the node has taken it. */
  onProof?: () => void
  onSent?: () => void
}

/** The open session of an account holding `credential`, whose burns each mine as they are asked. */
export function wallet({
  credential = HELD,
  policies = [OPEN_POLICY],
  allowance = () => ALLOWANCE,
  screen = passThroughScreener.screen,
  settles = (settlement) => settlement,
  identities,
  onSponsor,
  onBeforePrompt,
  onPrompt,
  onSigned,
  onProof,
  onSent,
}: Given = {}) {
  const user = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
  /** The passkey prompts and the burns the wallet asked for, in order, sent or not. */
  const asked: ("prompt" | "burn")[] = []
  const submitted: ExitMessage[] = []
  /** The signing window a sheet holds open, whose abort ends the prompt. */
  let signingWindow: AbortController | undefined
  const auth = {
    beginSigning: () => (signingWindow = new AbortController()),
    endSigning: () => void (signingWindow = undefined),
  }
  // Reports each prompt to the page and honors the signing window, as the passkey signer does.
  const createAuthWit = async () => {
    const signal = signingWindow?.signal
    signal?.throwIfAborted()
    const { signing } = session.page.prover
    asked.push("prompt")
    signing.start()
    try {
      onPrompt?.()
      signal?.throwIfAborted()
    } catch (e) {
      signing.end(true)
      throw e
    }
    signing.end()
    onSigned?.()
  }
  /** Proves, sends and mines one transaction of `messages`, whose identities it reports. */
  const burn = async (options: WalletSendOptions, messages: ExitMessage[]) => {
    asked.push("burn")
    const { prover } = session.page
    await prover.turn(async ({ stage }) => stage(ProvingStage.Proving, options.operationId ?? ""))
    onProof?.()
    const hash = txHash(asked.filter((step) => step === "burn").length)
    const withdrawals = messages.map(({ debit }, i) => {
      const id = word(submitted.length + i + 1)
      const own = { withdrawalId: id, messageHash: id, finalizationRequest: id }
      return { amount: debit, ...(identities?.[i] ?? own) }
    })
    const onTxHash: WalletSendOptions["onTxHash"] = async (sent, tx) =>
      options.onTxHash?.(sent, { ...tx, withdrawals })
    await sendLikeTheWallet({ ...options, onTxHash }, hash, () => {
      submitted.push(...messages)
    })
    onSent?.()
    return { txHash: hash, blockNumber: 42, amount: total(messages.map(({ debit }) => debit)) }
  }
  let settled: WithdrawalSettlement | undefined
  const token = {
    fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: DEFAULT_DECIMALS }),
    getTokenContract: async () => ({ artifact: TOKEN_ARTIFACT }),
    withdrawalSettlement: async ({ tuple, stablecoin }: WithdrawalOptions) => {
      if (!tuple || stablecoin?.route !== "DAI" || "recovery" in stablecoin)
        throw new WithdrawalPayoutError()
      const asset = EthAddress.fromString(tuple.token)
      const subsidy = EthAddress.fromString(`0x${"5b".repeat(20)}`)
      const portal = EthAddress.fromString(tuple.portal)
      settled = settles({
        token: AztecAddress.fromStringUnsafe(tuple.l2Token),
        executor: {
          address: EthAddress.fromString(EXECUTOR),
          fee: DEMO_WITHDRAWAL_FEE,
          asset,
          subsidy,
        },
        relayerTip: WITHDRAW_RELAYER_TIP,
        finalizationRequest: {
          broadcaster: {} as WithdrawalSettlement["finalizationRequest"]["broadcaster"],
          portal,
          target: subsidy,
          payoutToken: asset,
        },
      })
      return settled
    },
    exitMessagesToL1Sponsored: async (
      to: { toString(): string },
      messages: readonly WithdrawalMessage[],
      { policy }: ClaimSponsorContext,
      options: WalletSendOptions & {
        settlement: WithdrawalSettlement
        onAuthorized?: () => Promise<void>
      },
    ) => {
      if (options.settlement !== settled) throw new Error("sent on terms it was not planned on")
      const capacity = sponsoredWithdrawalCapacity(policy, TOKEN_ARTIFACT)
      if (messages.length > capacity) throw new WithdrawalCapacityError(messages.length, capacity)
      onBeforePrompt?.()
      await createAuthWit()
      await options.onAuthorized?.()
      const recipient = to.toString()
      return burn(
        options,
        messages.map(({ amount, proverTip }) => ({ recipient, debit: amount, proverTip })),
      )
    },
    exitToL1PrivateSponsored: async (
      to: { toString(): string },
      amount: string,
      _sponsor: unknown,
      {
        proverTip = 0n,
        withdrawal,
        ...options
      }: WalletSendOptions & {
        proverTip?: bigint
        withdrawal: WithdrawalOptions
      },
    ) => {
      const { swap, escrow, stablecoin } = withdrawal
      if (!swap && !escrow && !(stablecoin && "recovery" in stablecoin))
        throw new Error("a direct withdrawal has no leg to send here")
      await createAuthWit()
      return burn(options, [{ recipient: to.toString(), debit: BigInt(amount), proverTip }])
    },
  }
  const session = openTestSession({
    accountRecord: {},
    credential:
      typeof credential === "function"
        ? testQuery()<[], HeldCredential | null>("credential", { load: credential })()
        : answered(credential),
    wallet: {
      networkId: "0xnet",
      node: { getContract: async () => ({}), getTxReceipt: async () => ({ status: "pending" }) },
      pxe: { registerContractClass: async () => {}, registerContract: async () => {} },
    },
    account: { getAddress: () => user },
    contractService: {
      getArtifactForInstance: (_address: unknown, bundled: () => Promise<unknown>) => bundled(),
    },
    token,
    sponsors: {
      context: async () => {
        onSponsor?.()
        const policy = policies.length > 1 ? policies.shift() : policies[0]
        return { fpcAddress: user, policy } as never
      },
    },
  })
  const operations = () => session.operations.view.get().records
  return {
    session,
    auth,
    asked,
    operations,
    send: (plan: WithdrawPlan, onStage: (stage: WithdrawStage) => void = () => {}) =>
      sendPlan(session as WithdrawScreenSession, withdrawVerifiedCeiling(session), async () =>
        allowance(),
      )(plan, { screen }, onStage),
    /** The stored withdrawals, each with its Operation's state. */
    withdrawals: async () =>
      [...(await session.withdrawals.all())].map((record) => ({
        ...record,
        operation: operations().find((op) => op.operationId === record.operationId)?.state,
      })),
    outcome: async (): Promise<Outcome> => {
      const records = await session.withdrawals.all()
      return {
        messages: [...submitted],
        stored: records.map((record) => {
          const { grossAtomic: gross, netAtomic: net } = withdrawalAmounts(record)
          return { gross, net, mined: record.phase === "l2_mined" }
        }),
        unsettled:
          session.operations.live.get().size > 0 ||
          operations().some((op) => op.state !== "settled"),
      }
    },
  }
}

/**
 * Submits `plan` from its review on the withdraw sheet, with the hand-off the status step shows.
 * `given` takes the sheet's close, for a user who closes it on the way.
 */
export async function submitOnSheet(
  plan: WithdrawPlan,
  given: (close: () => void) => Given = () => ({}),
) {
  const close = () => {
    if (!flow.state.get().closed) flow.close()
  }
  const account = wallet(given(close))
  const session = account.session as WithdrawScreenSession
  /** What had been asked for at each close. */
  const closes: string[][] = []
  const handOff = openHandOffFlow(() => ({
    session: account.session,
    onLeave: () => {},
    onBeat: flow.beat,
    until: "prepared",
  }))
  const inputs = {
    view: { plan: () => plan },
    network: "Ethereum",
    outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
    handOff: {
      get current() {
        return { beat: handOff.state.get().beat, leave: handOff.leave }
      },
    },
    onClose: () => void closes.push([...account.asked]),
  } as unknown as WithdrawInputs
  const deps = {
    ...withdrawFlowDeps(session, withdrawInitial({}, 1)),
    send: (burning: WithdrawPlan, _screener: unknown, onStage: (stage: WithdrawStage) => void) =>
      account.send(burning, onStage),
    auth: account.auth,
  }
  const flow = openWithdrawFlow(deps, () => inputs)
  const shown = new AbortController()
  handOff.start(shown.signal)
  await flow.submit()
  shown.abort()
  return { ...account, closes, state: flow.state.get() }
}
