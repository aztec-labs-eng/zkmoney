/** A withdrawal as the quote view reads it: its state, the quotes and the executor they pay. */
import { getAddress, parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { BalanceView, WithdrawalQuoteState } from "@obsidion/front-core/headless"
import type { WithdrawalExecutor } from "@obsidion/sdk"
import type { BridgeOutChain } from "../../src/flows/withdraw/bridgeOutQuote"
import type { WithdrawQuotes } from "../../src/flows/withdraw/withdrawQuoteView"
import { withdrawInitial } from "../../src/flows/withdraw/withdrawScreenFlow"
import type { WithdrawState } from "../../src/flows/withdraw/withdrawTransition"

export const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
export const L1 = 1
export const BASE = 8453
export const dai = (amount: string) => parseUnits(amount, 18)

export const wallet = (readThisSession = true, main = dai("100")): BalanceView => ({
  main: { atomic: main },
  readThisSession,
  known: true,
  syncing: false,
  progress: null,
  readAt: undefined,
  token: null,
  anchor: undefined,
})

export const ROUTE: BridgeOutChain = {
  provider: "across",
  l2Token: `0x${"0b".repeat(32)}`,
  chain: { chainId: BASE, name: "Base", etaMinutes: 3 },
  tokens: [{ symbol: "USDC", address: getAddress(`0x${"22".repeat(20)}`) }],
}

/** A route's quote: the executor's fee, the tips, and a swap's output when it has one. */
export const quoted = (floor: string, amountOut?: bigint, decimals = 18): WithdrawalQuoteState => ({
  status: "ready",
  fee: {
    withdrawalFee: dai(floor) - WITHDRAW_RELAYER_TIP,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    swapRelayerTip: 0n,
    proverTip: 0n,
    floorAtomic: dai(floor),
  },
  ...(amountOut !== undefined && { estimate: { amountOut, decimals } }),
})

export const EXECUTOR = {
  kind: "plain" as const,
  address: getAddress(`0x${"e7".repeat(20)}`),
  portal: getAddress(`0x${"70".repeat(20)}`),
  fee: dai("0.1") - WITHDRAW_RELAYER_TIP,
} satisfies WithdrawalExecutor

export const quotes = (over: Partial<WithdrawQuotes> = {}): WithdrawQuotes => ({
  l1ChainId: L1,
  l1Name: "Ethereum",
  routes: [ROUTE],
  ethCoins: ["DAI", "USDC", "USDT", "ETH"],
  gasOffered: true,
  contract: false,
  hasEth: false,
  fresh: true,
  cleared: true,
  speedLoading: false,
  swap: quoted("0.1"),
  gasless: quoted("0.1"),
  bridge: { status: "idle" },
  executor: EXECUTOR,
  ...over,
})

export const OFFER = {
  proverTip: dai("0.4"),
  standardEtaSeconds: 1800,
  tippedEtaSeconds: 480,
  worstSpeedupSeconds: 1320,
  measured: true,
}

export const state = (over: Partial<WithdrawState> = {}): WithdrawState => ({
  ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, L1),
  ...over,
})
export const typed = (text: string, over: Partial<WithdrawState> = {}) =>
  state({ amount: { text, side: "from", maxed: false }, ...over })
