/** An account that may withdraw over the published limit, and what its withdrawals did. */
import type { Address, Hex } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { HeldCredential } from "@obsidion/sdk"
import { CENT, type WithdrawPlan } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import {
  sendPlan,
  type WithdrawScreenSession,
} from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import { withdrawVerifiedCeiling } from "@obsidion/wallet-features/flows/withdrawVerified"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { DEMO_TX_AMOUNT_CAP } from "../../src/dev/fakeL1Rpc"
import { activeNamespace, switchSession } from "../../src/session/session"
import { fakeExecutors, fakeReads } from "./fakeReads"
import { defaultConfig, testCore, testPage } from "./page"
import { LIMIT } from "./publicLimit"
import { answered } from "./query"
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
/** The most the credential's tier lets out. */
export const TIER = BigInt(VERIFIED_ROUTES.bridge.verification.depositLimit)

/** What the executor keeps of each message, and what the review's speed tips its prover. */
export const EXECUTOR_FEE = 115n * CENT
export const PROVER_TIP = 40n * CENT
/** All that one message pays out of its debit. */
export const MESSAGE_FEE = EXECUTOR_FEE + WITHDRAW_RELAYER_TIP + PROVER_TIP

export const RECIPIENT = `0x${"dd".repeat(20)}` as Address
export const HELD: HeldCredential = { validUntil: Math.floor(Date.now() / 1000) + 365 * 86_400 }

const PORTAL = VERIFIED_ROUTES.bridge.portal
const EXECUTORS = fakeExecutors(PORTAL, EXECUTOR_FEE)
const TUPLE = {
  ...EXECUTORS.tuple,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: PORTAL,
  token: VERIFIED_TOKEN,
  l2Token: VERIFIED_ROUTES.bridge.l2Token,
}
/** The passkey secret, and the Oxide account the factory predicts from it. */
const SECRET = { toString: () => `0x${"11".repeat(32)}` }
const OXIDE_ACCOUNT = `0x${"ac".repeat(20)}`

export const txHash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex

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
      l1Client: () => ({ readContract: async () => OXIDE_ACCOUNT }),
    }),
  )
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
}

/** The review of `debit` sent to Ethereum as one message, `over` in place. */
export const planOf = (debit: bigint, over: Partial<WithdrawPlan> = {}): WithdrawPlan => ({
  recipient: RECIPIENT,
  chainId: 1,
  coin: "DAI",
  amountAtomic: debit,
  gasAtomic: 0n,
  burnAtomic: debit,
  receivedAtomic: debit - MESSAGE_FEE,
  receivedDecimals: DEFAULT_DECIMALS,
  speed: "faster",
  proverTip: PROVER_TIP,
  route: {
    kind: "direct",
    quote: {
      relayerTip: 0n,
      proverTip: PROVER_TIP,
      amountOut: debit,
      decimals: DEFAULT_DECIMALS,
      floorAtomic: MESSAGE_FEE,
    },
  },
  fresh: false,
  ...over,
})

/** One message to Ethereum. Each exit has its own object, so one sent again is seen twice. */
interface ExitMessage {
  recipient: string
  debit: bigint
  proverTip: bigint
}
const exitMessage = (to: { toString(): string }, debit: bigint, proverTip = 0n): ExitMessage => ({
  recipient: to.toString(),
  debit,
  proverTip,
})

/** What an account's withdrawals did, however many messages and records carried them. */
export interface Outcome {
  /** What the node took, in order. */
  messages: ExitMessage[]
  /** The sum and the largest of the messages' debits. */
  total: bigint
  largest: bigint
  /** The stored figures, summed; undefined while no withdrawal is stored. */
  stored: { gross: bigint; fee: bigint; tips: bigint; net: bigint; mined: boolean } | undefined
  /** An Operation is live, or ended without settling. */
  unsettled: boolean
}

/** The outcome of a withdrawal that sent nothing and left nothing behind. */
export const NOTHING: Outcome = {
  messages: [],
  total: 0n,
  largest: 0n,
  stored: undefined,
  unsettled: false,
}

const sum = (figures: readonly (bigint | string | undefined)[]) =>
  figures.reduce<bigint>((total, figure) => total + BigInt(figure ?? 0), 0n)

export interface Given {
  credential?: HeldCredential | null
}

/** The open session of an account holding `credential`, whose burns each mine as they are asked. */
export function wallet({ credential = HELD }: Given = {}) {
  const user = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
  /** The passkey prompts and the burns the wallet asked for, in order, sent or not. */
  const asked: ("prompt" | "burn")[] = []
  const count = (step: "prompt" | "burn") => asked.filter((other) => other === step).length
  const submitted: ExitMessage[] = []
  const token = {
    fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: DEFAULT_DECIMALS }),
    exitToL1PrivateSponsored: async (
      to: { toString(): string },
      amount: string,
      _sponsor: unknown,
      options: WalletSendOptions & { proverTip?: bigint },
    ) => {
      const message = exitMessage(to, BigInt(amount), options.proverTip)
      asked.push("burn")
      const hash = txHash(count("burn"))
      await createAuthWit()
      await sendLikeTheWallet(options, hash, () => void submitted.push(message))
      return { txHash: hash, blockNumber: 42, amount: message.debit }
    },
  }
  // Reports each prompt to the page, as the passkey signer does.
  const createAuthWit = async () => {
    const { signing } = session.page.prover
    asked.push("prompt")
    signing.start()
    signing.end()
    return {}
  }
  const session = openTestSession({
    accountRecord: {},
    credential: answered(credential),
    wallet: { networkId: "0xnet", node: {} },
    account: { getAddress: () => user },
    contractService: {},
    token,
    sponsors: { context: async () => ({ fpcAddress: user, policy: {} } as never) },
  })
  const screener = { screen: async () => ({ compliant: true }) } as never
  return {
    session,
    asked,
    send: (plan: WithdrawPlan) =>
      sendPlan(session as WithdrawScreenSession, withdrawVerifiedCeiling(session))(
        plan,
        screener,
        () => {},
      ),
    outcome: async (): Promise<Outcome> => {
      const records = await session.withdrawals.all()
      const gross = sum(records.map((r) => r.rawAmount))
      const fee = sum(records.map((r) => r.withdrawalFee))
      const tips = sum(records.flatMap((r) => [r.relayerTip, r.proverTip]))
      const mined = records.every((r) => r.phase === "l2_mined")
      const { live, view } = session.operations
      return {
        messages: [...submitted],
        total: sum(submitted.map(({ debit }) => debit)),
        largest: submitted.reduce((most, { debit }) => (debit > most ? debit : most), 0n),
        stored: records.length ? { gross, fee, tips, net: gross - fee - tips, mined } : undefined,
        unsettled: live.get().size > 0 || view.get().records.some((op) => op.state !== "settled"),
      }
    },
  }
}
