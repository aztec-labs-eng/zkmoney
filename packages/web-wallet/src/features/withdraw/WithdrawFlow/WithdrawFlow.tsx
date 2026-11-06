import { Fragment, useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type { Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  NOMINAL_USD_VALUATION,
  exceedsBalance,
  upsertSavedL1WalletContact,
  useContractServiceContext,
  useEnsAddress,
  useResource,
  useStore,
  withdrawalMaxNet,
} from "@obsidion/front-core"
import type { BridgeOutQuote, BridgeOutToken } from "@obsidion/sdk"
import {
  Card,
  ArcSpinner,
  GradientText,
  Icon,
  NumberedStepRow,
  PrimaryGradientButton,
  RowChevron,
  Spinner,
} from "@obsidion/web-ds"
import walletIcon from "../../../assets/deposit/wallet-line.svg"
import { getConfig } from "../../../config/env"
import {
  mockBalances,
  mockEns,
  mockQuoteBridgeOut,
  mockScreened,
  mockSwapQuote,
  mockWithdraw,
} from "../../../dev/mockWithdraw/mockWithdraw"
import { showReportableError } from "../../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../../lib/analytics"
import { ensClient } from "../../../lib/ens"
import { fmt } from "../../../lib/fmt"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { useSession } from "../../../session/session"
import { beginSigning, endSigning } from "../../../platform/auth/signingAbort"
import { l1AddressUrl } from "../../../ui/detailRows"
import { Blockie, L1AddressText } from "../../../ui/L1AddressText"
import { FlowCard, FlowHead } from "../../../ui/flow/FlowCard/FlowCard"
import flowStyles from "../../../ui/flow/flow.module.css"
import { NetworkCoinPicker } from "../../../ui/flow/NetworkCoinPicker/NetworkCoinPicker"
import type { Coin, PickerNetwork } from "../../../ui/flow/NetworkCoinPicker/NetworkCoinPicker"
import { settleStep, useFlowSteps } from "../../../ui/flow/useFlowSteps"
import { amountError, floorTo, shortL1Addr, tokenAmount, usdFigure } from "../../../ui/format"
import { coinFigure, displayDecimals } from "../../../ui/coinDecimals"
import { LocalPasskeyHint } from "../../../ui/LocalPasskeyHint"
import { ModalSteps } from "../../../ui/Modal"
import { Hops, MoveReview } from "../../../ui/MoveReview"
import { useProvingOutcome } from "../../../ui/hooks"
import { DepositFact } from "../../../ui/screens/DepositFact"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import { Warning } from "../../../ui/Warning"
import { chargedAmount } from "../../deposit/DepositFromWalletModal/DepositFromWalletModal"
import { CoinIcon } from "../../deposit/DepositAddressSheet/DepositAddressSheet"
import { useL1Wallet } from "../../../session/l1Wallet"
import type { SavedL1Wallet } from "../../../session/savedL1Wallets"
import { ChangeWalletPicker } from "../../../ui/flow/ChangeWalletPicker/ChangeWalletPicker"
import walletCopy from "../../../ui/flow/ChangeWalletPicker/ChangeWalletPicker.copy"
import sendCopy from "../../deposit/sendFromWallet.copy"
import { WalletPill } from "../../../ui/flow/WalletPill/WalletPill"
import { AmountStep } from "../../../ui/flow/AmountStep/AmountStep"
import amountCopy from "../../../ui/flow/AmountStep/AmountStep.copy"
import { WaitingBlock } from "../../../ui/WaitingBlock"
import loopRightIcon from "../../../assets/deposit/loop-right-line.svg"
import { LimitNotice, usdFigureGrouped } from "../../limits/publicLimit"
import { withdrawalLimitProblem } from "../../limits/withdrawalLimit"
import { isFlowCancelled, useBusyLabel } from "../../operations/operations"
import { OperationHandOff } from "../../operations/OperationHandOff"
import type { OperationHandOffHandle } from "../../operations/OperationHandOff"
import { useUserFlowActive } from "../../operations/operations"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import {
  ACROSS_INPUT_TO_DAI,
  BridgeBelowFloorError,
  bridgeFloor,
  quoteBridgeOut,
  submitBridgeOut,
} from "../bridgeOut"
import type { BridgeOutChain, BridgeOutChoice } from "../bridgeOut"
import { useAddressFacts, verdictFromFacts } from "../addressFacts"
import { recordBurnDuration } from "../burnTiming"
import {
  ETHERFI_ASSETS_COPY,
  ETHERFI_CONTACT_NAME,
  ETHERFI_PROVIDER,
  ETHERFI_RECEIVE_ASSETS,
  ETHERFI_SHARE_ADDRESS_URL,
  isEtherfiContact,
  saveEtherfiAddress,
  useSavedEtherfiAddress,
} from "../etherfi"
import { isEtherfiCash, useEtherfiAddressVerdict } from "../etherfiCheck"
import type { EtherfiAddressVerdict } from "../etherfiCheck"
import { networkHasSwapStack, useFreshAddressAvailable } from "../freshAddressAvailability"
import { freshDaiForGas, submitFreshAddressWithdrawal } from "../freshAddressGateway"
import type { FreshQuote } from "../freshAddressGateway"
import { PrivacyRingIcon } from "../PrivacyBadge"
import privacyCopy from "../PrivacyBadge.copy"
import type { PrivacyRing, RingTone } from "../privacyRing"
import { useSpeedChoice, useSpeedOutcome } from "../speedChoice"
import { useWithdrawals } from "../useWithdrawals"
import { ratePrivacy } from "../useWalletPrivacy"
import { etaLabel } from "../WithdrawalSpeedPicker"
import type { WithdrawalSpeed } from "../WithdrawalSpeedPicker"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import { submitSponsoredWithdrawal } from "../withdrawGateway"
import type { WithdrawDeps, WithdrawStage } from "../withdrawGateway"
import { FEE_UNAVAILABLE_COPY, settledFloor, useSwapSimulation } from "../withdrawQuote"
import { tokenName } from "../../token/tokenName"
import { WITHDRAWAL_RECEIVE_ASSETS, withdrawalReceiveAsset } from "../withdrawAssets"
import type { WithdrawalReceiveAsset } from "../withdrawAssets"
import { FeeInfoButton } from "./FeeBreakdown/FeeBreakdown"
import type { FeeRow } from "./FeeBreakdown/FeeBreakdown"
import { connectedRecipient, followOutcome, walletPillName } from "./walletRecipient"
import type { WalletFollow } from "./walletRecipient"
import { SpeedCards } from "./SpeedCards/SpeedCards"
import copy from "./WithdrawFlow.copy"
import balanceCopy from "../../../ui/balance.copy"
import styles from "./WithdrawFlow.module.css"

type Step = "etherfi" | "address" | "amount" | "gas" | "review" | "status"
export type WithdrawFlowStep = Step

/** Where the flow opens. */
export interface WithdrawFlowEntry {
  recipient?: Address
  name?: string
  /** The recipient is the saved ether.fi Cash contact. */
  etherfi?: boolean
  /** A bridge chain to start on, with its first token. */
  startChainId?: number
  /** Opens on the amount, `recipient` already chosen. */
  atAmount?: boolean
  /** With `atAmount`, the network and coin picker opens over the amount first. */
  pick?: boolean
  /** Opens on the ether.fi Cash address in place of the address step. */
  start?: "etherfi"
}

/** The recipient the address or ether.fi step picked. */
interface Chosen {
  recipient: Address
  name?: string
  /** Picked on the ether.fi step. */
  etherfi?: boolean
  /** Picked on the ether.fi step with saving turned off. */
  unsaved?: boolean
}

/** How the burn leaves: straight to the recipient, through a swap escrow, or across a bridge. */
export type WithdrawRoute =
  | { kind: "direct"; quote: FreshQuote }
  | { kind: "swap"; quote: FreshQuote }
  | { kind: "bridge"; choice: BridgeOutChoice }

/**
 * Everything a withdrawal needs to submit. `fresh` sends it through
 * `submitFreshAddressWithdrawal` (funds, gas, `route.quote`); otherwise an Ethereum route goes
 * through `submitSponsoredWithdrawal` (`burnDisplay`, `coin`, the swap's quote) and a bridge
 * through `submitBridgeOut` (`route.choice`, `burnDisplay`).
 */
export interface WithdrawPlan {
  recipient: Address
  name?: string
  chainId: number
  coin: WithdrawalReceiveAsset
  /** From, in DAI: what leaves the wallet before any gas share, every fee inside it. */
  amountDisplay: string
  /** Dollars of DAI that land as ETH for gas. */
  gasDisplay: string
  /** The whole burn in DAI: From, the gas share and what the gas adds to the fee. */
  burnDisplay: string
  /** To, in the coin's units. */
  receivedDisplay: string
  speed: WithdrawalSpeed
  proverTip: bigint
  route: WithdrawRoute
  fresh: boolean
}

/** A token amount floored to its coin's display decimals, grouped. */
const shownAmount = (display: string, symbol: string) => {
  const places = displayDecimals(symbol)
  return tokenAmount(
    floorTo(parseUnits(display, DEFAULT_DECIMALS), DEFAULT_DECIMALS, places),
    places,
  )
}

/** How long the address reads and the screening may run before they count as unanswered. */
const READ_WAIT_MS = 5_000
/** Dollars of the wallet asset that land as ETH, on top of the funds. At most `MAX_DAI_FOR_GAS`. */
const GAS_CHIPS = [0, 1, 5, 10, 15]
/** Where an address without ETH starts, when the balance covers it; then $1, then None. */
const DEFAULT_GAS = 5

/** USDC and USDT, the tokens Across lands. */
const BRIDGE_DECIMALS = 6
const ETHEREUM = "Ethereum"

const dollars = (atomic?: bigint) =>
  atomic === undefined ? "$--" : usdFigure(formatUnits(atomic, DEFAULT_DECIMALS))

const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)
/** Over a bridge's fixed fees, DAI enough for a quote that prices its escrow tip and Across fee. */
const FLOOR_PROBE = 100n * 10n ** BigInt(DEFAULT_DECIMALS)
const cents = (atomic: bigint) => (atomic + CENT / 2n) / CENT

/** The fee's rows: the withdrawal fee takes the rest, so the rows add up to the total. */
function breakdown(label: string, totalAtomic: bigint, others: [string, bigint][]): FeeRow[] {
  const shown = others.filter(([, value]) => value > 0n)
  const rest = shown.reduce((sum, [, value]) => sum - value, totalAtomic)
  const restCents = shown.reduce((sum, [, value]) => sum - cents(value), cents(totalAtomic))
  const withdrawal = usdFigure(formatUnits(restCents > 0n ? restCents : 0n, 2))
  return [
    ...(rest > 0n ? [{ label, value: withdrawal }] : []),
    ...shown.map(([name, value]) => ({ label: name, value: dollars(value) })),
  ]
}

const phrase = (pair: { clear: string; weak: string }, tone: RingTone) =>
  tone === "unknown" ? undefined : tone === "clear" ? pair.clear : pair.weak

/** One phrase per segment that answered, as a sentence. */
function privacySummary(ring: PrivacyRing): string | undefined {
  const parts = [
    phrase(copy.privacy.activity, ring.activity),
    phrase(copy.privacy.linked, ring.linked),
    phrase(copy.privacy.identity, ring.identity),
  ].filter(Boolean)
  if (parts.length === 0) return undefined
  const text = `${parts.join(", ")}.`
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const ETHERFI_TONE: Record<
  Exclude<EtherfiAddressVerdict["kind"], "idle" | "checking">,
  "success" | "warning" | "error"
> = { confirmed: "success", account: "warning", rejected: "error", unknown: "warning" }

const UNRATED: PrivacyRing = { linked: "unknown", activity: "unknown", identity: "unknown" }

/** An address with its first and last four hex characters picked out. */
function AddressParts({ address }: { address: Address }) {
  return (
    <span className={styles.address}>
      <b>{address.slice(0, 6)}</b>
      {address.slice(6, -4)}
      <b>{address.slice(-4)}</b>
    </span>
  )
}

/** The withdrawal sent from the review, and its record once the gateway answers. */
interface Sent {
  plan: WithdrawPlan
  chain: string
  localId?: string
}

/** A status head: the icon over the title and its line. */
function StatusHead({
  icon,
  title,
  subtitle,
}: {
  icon: ReactNode
  title: string
  subtitle: string
}) {
  return (
    <div className="ww-deposit-sheet__head ww-status-head">
      {icon}
      <div className="ww-status-head__text">
        <GradientText size={24} weight={700}>
          {title}
        </GradientText>
        <p>{subtitle}</p>
      </div>
    </div>
  )
}

/**
 * One modal for every withdrawal: the address, or the ether.fi Cash address when `entry.start`
 * asks for it, the amount with its network and coin, gas for an Ethereum address that needs it,
 * the review, then the withdrawal's status until it lands. An ether.fi Cash address takes only what
 * Cash credits.
 */
export function WithdrawFlow({
  entry,
  routes,
  l1ChainId,
  onClose,
}: {
  entry: WithdrawFlowEntry
  /** The bridge chains, in profile order. */
  routes: BridgeOutChain[]
  l1ChainId: number
  onClose: () => void
}) {
  // Dev `/withdraw?mock=` starts at the mocked view, on fakes (src/dev/mockWithdraw/mockWithdraw.tsx).
  const mock = import.meta.env.DEV ? mockWithdraw() : undefined
  const seed = mock?.seed
  const config = getConfig()
  const session = useSession()
  const obsidionWallet = useResource(session.wallet)
  const obsidionAccount = useResource(session.account)
  const tokenService = useResource(session.token)
  const { contractService } = useContractServiceContext()
  const balances = useStore(session.balances.view)
  const wallet = import.meta.env.DEV && mock ? mockBalances(balances, mock.balance) : balances
  const txAmountCap = useTxAmountCap()
  const savedWallets = useSavedL1Wallets(Infinity)
  const saved = mock?.saved ?? savedWallets
  const swapStack = useFreshAddressAvailable() === true
  const swapReady = !!mock || swapStack
  const identity = useStore(session.identity).value
  const handle = (import.meta.env.DEV && mock?.handle) || identity?.handle
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const busy = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const { records, checkAgain } = useWithdrawals()
  const outcome = useProvingOutcome("withdraw")

  const opensAtAmount = !!entry.atAmount && !!entry.recipient
  const first: Step = entry.start ?? "address"
  const [history, setHistory] = useState<Step[]>(
    seed?.history ?? (opensAtAmount ? [first, "amount"] : [first]),
  )
  const [picking, setPicking] = useState(!!seed?.picker || (opensAtAmount && !!entry.pick))
  const [walletPicking, setWalletPicking] = useState(false)
  // The overlay last opened, still shown while it slides out.
  const [overlay, setOverlay] = useState<"network" | "wallet">("network")
  const [follow, setFollow] = useState<WalletFollow>()
  // Each opening remounts the picker, which starts it again from the current pick.
  const [opened, setOpened] = useState(0)
  const [query, setQuery] = useState<string>(seed?.query ?? entry.recipient ?? "")
  const [typedName, setTypedName] = useState(seed?.name ?? entry.name ?? "")
  const [chosen, setChosen] = useState<Chosen | undefined>(
    seed?.chosen ?? (opensAtAmount ? { recipient: entry.recipient!, name: entry.name } : undefined),
  )
  // Set by a tap on Connect, until the wallet answers with an account.
  const [wantsWallet, setWantsWallet] = useState(false)
  const [chainId, setChainId] = useState(seed?.chainId ?? entry.startChainId ?? l1ChainId)
  const [symbol, setSymbol] = useState<WithdrawalReceiveAsset>(seed?.coin ?? "DAI")
  const [amount, setAmount] = useState(seed?.amount ?? "")
  // MAX sticks: the amount follows the route and its fee until it is edited.
  const [maxed, setMaxed] = useState(!!seed?.maxed)
  // Which field the amount was typed in: From, what leaves the wallet, or To, what arrives.
  const [side, setSide] = useState<"from" | "to">(seed?.side ?? "from")
  // Typed in To: the From being priced, and how many times it was re-priced.
  const [solve, setSolve] = useState<{ from: bigint; tries: number; fee?: bigint }>()
  // The last fee figure each route answered with, faded while a new amount is priced.
  const [lastFee, setLastFee] = useState<{ route: string; fee?: string; topUp?: string }>()
  const [gas, setGas] = useState(seed?.gas ?? DEFAULT_GAS)
  // What the chosen gas adds to the fee, settled so the burn it rides keeps one quote.
  const [topUp, setTopUp] = useState(0n)
  const [bridgeRead, setBridgeRead] = useState<{
    key: string
    quote?: BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint }
    failed?: boolean
    /** The amount cannot pay the escrow relayer. */
    below?: boolean
  }>()
  // The least burn the last bridge quote or refusal named, for the route and tip it priced.
  const [bridgeFloorSeen, setBridgeFloorSeen] = useState<{ route: string; floor: bigint }>()
  const [sent, setSent] = useState<Sent | undefined>(seed?.sent)
  // Set while the gateway runs.
  const [stage, setStage] = useState<WithdrawStage | undefined>(seed?.stage)
  // A seeded status view's prompt, in place of a live burn's hand-off.
  const [seededSigning, setSeededSigning] = useState(seed && !!seed.signing)
  const handOff = useRef<OperationHandOffHandle>(null)
  const ceremony = useRef<AbortController | undefined>(undefined)
  const seededRecord = seed?.record
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState<number>()
  const cancelled = useRef(false)
  const left = useRef(false)

  const step = history.at(-1) ?? first
  const go = (next: Step) => setHistory((h) => [...h, next])
  const onEtherfi = step === "etherfi"
  const choosingAddress = step === "address" || onEtherfi

  const savedEtherfiRead = useSavedEtherfiAddress()
  const savedEtherfi = mock
    ? mock.saved.find((w) => isEtherfiContact(w.entry))?.address ?? null
    : savedEtherfiRead
  // Typing a new ether.fi address over the saved one.
  const [replacing, setReplacing] = useState(false)
  const [keep, setKeep] = useState(true)
  const usingSaved = onEtherfi && !!savedEtherfi && !replacing
  const etherfiReported = useRef(false)
  useEffect(() => {
    if (!onEtherfi || etherfiReported.current) return
    etherfiReported.current = true
    fireEvent("withdraw_opened", { method: "etherfi" })
  }, [onEtherfi])

  // The address and ether.fi steps read the field; later steps read the chosen address.
  const search = query.trim()
  const ensRead = useEnsAddress(search, ensClient)
  const ens = (import.meta.env.DEV && mock && mockEns(search)) || ensRead
  const raw = usingSaved ? savedEtherfi : onEtherfi ? search : ens.name ? ens.address ?? "" : search
  const target = raw && isAddress(raw) ? getAddress(raw) : null
  const recipient = choosingAddress ? target : chosen?.recipient ?? null
  const same = (a?: string | null, b?: string | null) =>
    !!a && !!b && a.toLowerCase() === b.toLowerCase()
  const match = saved.find((w) => same(w.address, recipient))
  const etherfiContact =
    (!!entry.etherfi && same(entry.recipient, recipient)) ||
    (!!chosen?.etherfi && same(chosen.recipient, recipient)) ||
    (!!match && isEtherfiContact(match.entry))
  const fieldName = typedName.trim() || match?.name || ens.name || undefined

  // A mocked address answers from its fake reads; any other address reads for real.
  const fake = recipient ? mock?.reads.get(recipient.toLowerCase()) : undefined
  // Retry bumps the one for each read that failed.
  const [attempts, setAttempts] = useState({ facts: 0, etherfi: 0, screening: 0 })
  const screening = useScreenedAddress(recipient, "withdraw", { debounceMs: 300 })
  const screened =
    import.meta.env.DEV && fake && recipient
      ? mockScreened(screening, recipient, fake.screening)
      : screening
  const factsRead = useAddressFacts(recipient, READ_WAIT_MS, attempts.facts)
  const read = fake?.facts ?? factsRead
  const facts = read.kind === "read" ? read.facts : undefined
  const freshRead =
    read.kind === "read"
      ? verdictFromFacts(read.facts)
      : read.kind === "timeout"
      ? "unknown"
      : read.kind
  // The ether.fi step asks ether.fi even about a saved Cash address.
  const etherfiVerdict = useEtherfiAddressVerdict(
    etherfiContact && !onEtherfi ? null : recipient,
    READ_WAIT_MS,
    attempts.etherfi,
  ).kind
  const etherfiRead = fake?.etherfi ?? etherfiVerdict
  const privacy = facts && ratePrivacy(facts, etherfiContact)
  const etherfiCash = etherfiContact || isEtherfiCash(etherfiRead)
  const contract = freshRead === "contract"
  const screenKey = `${recipient}:${attempts.screening}`
  // Any change of key, clearing the field included, starts the screening window again.
  const [screenLate, setScreenLate] = useState({ key: screenKey, late: false })
  if (screenLate.key !== screenKey) setScreenLate({ key: screenKey, late: false })
  useEffect(() => {
    if (!recipient) return
    const timer = setTimeout(() => setScreenLate({ key: screenKey, late: true }), READ_WAIT_MS)
    return () => clearTimeout(timer)
  }, [recipient, screenKey])
  const screenAnswer = screened.verdict?.status ?? "screening"
  const late = screenLate.key === screenKey && screenLate.late
  const screenStatus = screenAnswer === "screening" && !fake && late ? "timeout" : screenAnswer
  // A timed-out read stops counting as in flight.
  const reading =
    read.kind === "checking" || etherfiRead === "checking" || screenStatus === "screening"
  const screenFailed = screenStatus === "error" || screenStatus === "timeout"
  // An unanswered read leaves the rating unknown; only screening blocks Continue. ether.fi
  // unanswered reads as not ether.fi and says nothing.
  const readFailed =
    read.kind === "timeout" ||
    (!!facts &&
      (facts.code === undefined || facts.nonce === undefined || facts.balance === undefined))
  const retryReads = () => {
    setAttempts((a) => ({
      facts: a.facts + (readFailed ? 1 : 0),
      etherfi: a.etherfi + (etherfiRead === "unknown" ? 1 : 0),
      screening: a.screening + (screenFailed ? 1 : 0),
    }))
    if (screenFailed) screened.rescreen()
  }

  const connected = l1.account
  const followed =
    follow &&
    followOutcome(follow, {
      connected,
      onAmount: step === "amount",
      settling: l1.pickerOpen || l1.connecting,
    })
  if (followed === "land") {
    setFollow(undefined)
    setChosen(connectedRecipient(connected!, saved, l1.walletName))
  } else if (followed === "drop") {
    setFollow(undefined)
  }
  if (wantsWallet && connected) {
    setWantsWallet(false)
    setQuery(connected)
    setTypedName(l1.walletName ?? "")
  }

  // Cash credits only its own assets, on Ethereum.
  const bridgeRoutes = etherfiCash ? [] : routes
  const ethCoins: readonly WithdrawalReceiveAsset[] = etherfiCash
    ? ETHERFI_RECEIVE_ASSETS
    : swapReady
    ? WITHDRAWAL_RECEIVE_ASSETS.map((a) => a.id)
    : ["DAI"]
  const networks: PickerNetwork[] = [
    { chainId: l1ChainId, name: ETHEREUM },
    ...bridgeRoutes.map(({ chain }) => ({
      chainId: chain.chainId,
      name: chain.name,
    })),
  ]
  const symbolsOn = (id: number): readonly WithdrawalReceiveAsset[] =>
    id === l1ChainId
      ? ethCoins
      : bridgeRoutes.find((r) => r.chain.chainId === id)?.tokens.map((t) => t.symbol) ?? []
  const coinsOn = (id: number): Coin[] =>
    symbolsOn(id).map((s) => ({
      symbol: s,
      name: tokenName(s),
      icon: <CoinIcon token={withdrawalReceiveAsset(s)} size={32} badge={false} />,
    }))
  const network = networks.find((n) => n.chainId === chainId) ?? networks[0]!
  const onL1 = network.chainId === l1ChainId
  const route = bridgeRoutes.find((r) => r.chain.chainId === network.chainId)
  const offered = symbolsOn(network.chainId)
  const coin = offered.includes(symbol) ? symbol : offered[0] ?? "DAI"
  const asset = withdrawalReceiveAsset(coin)
  const chainBadge = onL1 ? undefined : { chainId: network.chainId, name: network.name }

  // Gas lands as a plain ETH transfer, on Ethereum, through the swap stack.
  const gasStep = onL1 && swapReady && !etherfiCash && !contract
  const appliedGas = gasStep && history.includes("gas") ? gas : 0

  const balance = wallet.main?.atomic ?? 0n
  // The units To is typed and quoted in: the stablecoins have 6 decimals, DAI and ETH 18.
  const toDecimals = coin === "USDC" || coin === "USDT" ? BRIDGE_DECIMALS : DEFAULT_DECIMALS
  const typedDecimals = side === "to" ? toDecimals : DEFAULT_DECIMALS
  const typedText = chargedAmount(amount, "0", typedDecimals)
  const typedAtomic =
    typedText !== undefined && !amountError(amount, typedDecimals)
      ? parseUnits(typedText, typedDecimals)
      : undefined
  // From: the burn before any gas. Typed in To, it is the guess the solve has reached.
  // MAX is the balance: every fee comes out of it.
  const max = wallet.main
    ? withdrawalMaxNet({
        spendableAtomic: balance,
        feeAtomic: 0n,
        decimals: DEFAULT_DECIMALS,
        valuation: NOMINAL_USD_VALUATION,
        txAmountCap,
      })
    : undefined
  // The exact balance, dust included; a limit below it is the limit.
  const maxAtomic =
    max?.status === "available" ? (max.bound === "balance" ? balance : max.atomic) : undefined
  // MAX waits for this session's balance read: a cached figure can be high.
  const maxAmount =
    wallet.live && maxAtomic !== undefined && maxAtomic > 0n
      ? formatUnits(maxAtomic, DEFAULT_DECIMALS)
      : undefined
  const fundsAtomic =
    side === "to"
      ? typedAtomic
        ? solve?.from
        : undefined
      : maxed && maxAmount !== undefined
      ? maxAtomic
      : typedAtomic || undefined
  const charged = fundsAtomic !== undefined ? formatUnits(fundsAtomic, DEFAULT_DECIMALS) : undefined
  const gasAtomic = parseUnits(String(appliedGas), DEFAULT_DECIMALS)
  const daiForGas = onL1 ? freshDaiForGas(coin, gasAtomic) : 0n
  const direct = onL1 && asset.direct && daiForGas === 0n
  // What leaves the wallet: From, and on Ethereum the gas share and what the gas adds to the fee.
  const burnAtomic =
    fundsAtomic === undefined ? undefined : onL1 ? fundsAtomic + gasAtomic + topUp : fundsAtomic

  const speed = useSpeedChoice({
    active: !choosingAddress,
    node: mock ? mock.speedNode : obsidionWallet?.node,
    amount: fundsAtomic,
    initialSpeed: seed?.speed,
    preferFaster: true,
    load: mock?.loadSpeed,
  })

  // A bridge chain prices nothing here: the direct route only reads the executor.
  const quoteArgs = {
    receiveAsset: onL1 ? coin : ("DAI" as const),
    amountAtomic: onL1 ? burnAtomic : undefined,
    recipient: recipient ?? undefined,
    network: config.network,
    proverTip: speed.pricedTip,
    daiForGas,
  }
  const simulated = useSwapSimulation(quoteArgs)
  const quote = import.meta.env.DEV && mock ? mockSwapQuote(quoteArgs) : simulated
  // The same burn without the gas share, live beside the main quote: what the gas adds is the
  // difference at one gas price. Off the gas and review steps it takes the direct route, which
  // only reads the executor.
  const gaslessLive = onL1 && appliedGas > 0 && (step === "gas" || step === "review")
  const gaslessArgs = {
    ...quoteArgs,
    receiveAsset: gaslessLive ? coin : ("DAI" as const),
    amountAtomic: gaslessLive ? fundsAtomic : undefined,
    daiForGas: 0n,
  }
  const gaslessSimulated = useSwapSimulation(gaslessArgs)
  const gaslessQuote = !gaslessLive
    ? quote
    : import.meta.env.DEV && mock
    ? mockSwapQuote(gaslessArgs)
    : gaslessSimulated
  // The gas the last ready quote priced: a refresh carries the fee, a new chip may carry another's.
  const [pricedGas, setPricedGas] = useState<number>()
  if (quote.status === "ready" && pricedGas !== appliedGas) setPricedGas(appliedGas)
  // What the chosen gas adds to the fee; undefined until both quotes answer.
  const gasTopUp =
    quote.fee && gaslessQuote.fee
      ? quote.fee.floorAtomic > gaslessQuote.fee.floorAtomic
        ? quote.fee.floorAtomic - gaslessQuote.fee.floorAtomic
        : 0n
      : undefined
  if (appliedGas === 0 && topUp !== 0n) setTopUp(0n)
  else if (gaslessLive) {
    const settled = settledFloor(topUp, gasTopUp)
    if (settled !== topUp) setTopUp(settled)
  }
  const committed: FreshQuote | undefined =
    onL1 && quote.status === "ready" && quote.fee && quote.estimate
      ? {
          ...quote.estimate,
          relayerTip: quote.fee.swapRelayerTip,
          floorAtomic: quote.fee.floorAtomic,
          proverTip: quote.fee.proverTip,
        }
      : undefined

  const bridgeChain = route?.chain.chainId
  // Off Ethereum the main quote is direct DAI: its floor is the executor fee, the relayer tip and
  // the speed tip, all of which a bridge takes out of the amount before its own fees.
  // That is not the bridge's floor, which adds the escrow relayer's tip.
  const fixedBridgeFee = onL1 ? undefined : quote.fee?.floorAtomic
  const underFixed =
    fixedBridgeFee !== undefined && fundsAtomic !== undefined && fundsAtomic <= fixedBridgeFee
  // Under the fixed part no amount can bridge, so a probe above it prices the escrow tip instead.
  const quotedAtomic = underFixed ? fixedBridgeFee + FLOOR_PROBE : fundsAtomic
  const bridgeKey =
    !onL1 &&
    bridgeChain !== undefined &&
    quotedAtomic &&
    (underFixed || !exceedsBalance(wallet, quotedAtomic))
      ? `${bridgeChain}:${coin}:${quotedAtomic}`
      : undefined
  const tip = speed.pricedTip
  const floorRoute = `${bridgeChain}:${coin}:${tip}`
  const quoteBridge = import.meta.env.DEV && mock ? mockQuoteBridgeOut : quoteBridgeOut
  useEffect(() => {
    if (!bridgeKey || bridgeChain === undefined || !quotedAtomic) return
    let stale = false
    const timer = setTimeout(() => {
      quoteBridge({
        chainId: bridgeChain,
        token: coin as BridgeOutToken,
        amount: quotedAtomic,
        proverTip: tip,
      }).then(
        (next) => {
          if (stale) return
          setBridgeRead({ key: bridgeKey, quote: next })
          // The escrow tip and Across's fee at this size: near the floor's own, as both are mostly gas.
          const cost = next.tip.relayerTip + next.acrossFee * ACROSS_INPUT_TO_DAI
          setBridgeFloorSeen({ route: floorRoute, floor: bridgeFloor(next, cost) })
        },
        (e: unknown) => {
          if (stale) return
          if (e instanceof BridgeBelowFloorError) {
            setBridgeFloorSeen({ route: floorRoute, floor: e.floor })
            return setBridgeRead({ key: bridgeKey, below: true })
          }
          console.warn("[withdraw] bridge quote failed", e)
          setBridgeRead({ key: bridgeKey, failed: true })
        },
      )
    }, 400)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [bridgeKey, bridgeChain, coin, quotedAtomic, tip, quoteBridge, floorRoute])
  // A new tip re-prices the same bridge, so its last quote stays up meanwhile. A probe's quote
  // only names the floor.
  const bridgeAnswer = bridgeRead?.key === bridgeKey ? bridgeRead : undefined
  const bridgeQuote = underFixed ? undefined : bridgeAnswer?.quote
  const bridgeFailed = !!bridgeAnswer?.failed
  const bridgeBelow = underFixed || !!bridgeAnswer?.below
  const bridgeFloorAtomic =
    bridgeFloorSeen?.route === floorRoute ? bridgeFloorSeen.floor : undefined
  const bridgeQuoting =
    !!bridgeKey &&
    !bridgeFailed &&
    !bridgeAnswer?.below &&
    (underFixed ? !bridgeAnswer : !bridgeQuote || bridgeQuote.proverTip !== tip)
  const bridgeLanded =
    bridgeQuote &&
    parseUnits(formatUnits(bridgeQuote.minReceived, BRIDGE_DECIMALS), DEFAULT_DECIMALS)

  // The whole fee the amount step quotes, which comes out of From on every route.
  const feeAtomic = onL1
    ? gaslessQuote.fee?.floorAtomic
    : fundsAtomic !== undefined && bridgeLanded !== undefined
    ? fundsAtomic > bridgeLanded
      ? fundsAtomic - bridgeLanded
      : 0n
    : undefined
  const feeFigure = feeAtomic !== undefined ? dollars(feeAtomic) : undefined
  const routeKey = `${network.chainId}:${coin}`
  // A new amount or tip is being priced on this route.
  const pricing = onL1
    ? quote.status === "loading" || gaslessQuote.status === "loading"
    : bridgeQuoting
  const freshFee = pricing ? undefined : feeFigure
  const freshTopUp =
    gasTopUp !== undefined && pricedGas === appliedGas ? dollars(gasTopUp) : undefined
  const sameRoute = lastFee?.route === routeKey
  if (
    !sameRoute ||
    (freshFee !== undefined && freshFee !== lastFee.fee) ||
    (freshTopUp !== undefined && freshTopUp !== lastFee.topUp)
  ) {
    setLastFee({
      route: routeKey,
      fee: freshFee ?? (sameRoute ? lastFee.fee : undefined),
      topUp: freshTopUp ?? (sameRoute ? lastFee.topUp : undefined),
    })
  }
  const staleFee = pricing && sameRoute ? lastFee.fee : undefined
  // From at or below the fee: nothing reaches the recipient.
  const belowFee =
    fundsAtomic !== undefined &&
    (onL1 ? feeAtomic !== undefined && fundsAtomic <= feeAtomic : underFixed || bridgeBelow)
  // The fee the floor message names: on a bridge, the floor its last quote or refusal named.
  const floorFee = onL1 ? feeAtomic : bridgeFloorAtomic
  // To, in the coin's units: DAI is From less the fee exactly; a swap's is the no-gas quote's
  // output, since the main quote's lands the gas share too.
  const receivedAtomic = belowFee
    ? 0n
    : onL1
    ? coin === "DAI"
      ? fundsAtomic !== undefined && feeAtomic !== undefined
        ? fundsAtomic - feeAtomic
        : undefined
      : gaslessQuote.status === "ready"
      ? gaslessQuote.estimate?.amountOut
      : undefined
    : bridgeQuote?.minReceived
  const received =
    receivedAtomic !== undefined ? formatUnits(receivedAtomic, toDecimals) : undefined
  const receivedShown = received !== undefined ? shownAmount(received, coin) : undefined

  /** The From a typed To starts at: its value in DAI plus the fee last quoted. */
  const guessFrom = (toAtomic: bigint): bigint => {
    const fee = feeAtomic ?? fixedBridgeFee ?? 0n
    if (coin !== "ETH") return toAtomic * 10n ** BigInt(DEFAULT_DECIMALS - toDecimals) + fee
    // With no rate yet, the balance prices one and the solve scales from there.
    if (!receivedAtomic || fundsAtomic === undefined || feeAtomic === undefined)
      return balance > 0n ? balance : parseUnits("1000", DEFAULT_DECIMALS)
    return (toAtomic * (fundsAtomic - feeAtomic)) / receivedAtomic + fee
  }
  if (side === "to" && typedAtomic && !solve) setSolve({ from: guessFrom(typedAtomic), tries: 0 })
  // A fee that moves (a speed change, a refresh) solves From again from the fixed To.
  if (side === "to" && solve && feeAtomic !== undefined && solve.fee !== feeAtomic) {
    const moved = solve.fee === undefined ? 0n : feeAtomic - solve.fee
    const reset = moved > CENT || moved < -CENT
    setSolve((s) => s && { ...s, fee: feeAtomic, ...(reset ? { tries: 0 } : {}) })
  }
  // Typed in To: re-price at the From the last quote implies until it lands within a cent.
  if (side === "to" && solve && typedAtomic && receivedAtomic && solve.tries < 2) {
    const net = fundsAtomic !== undefined && feeAtomic !== undefined ? fundsAtomic - feeAtomic : 0n
    const miss = typedAtomic - receivedAtomic
    // Stablecoins convert one to one; ETH at the rate the quote just gave.
    const missDai =
      coin === "ETH"
        ? (miss * net) / receivedAtomic
        : miss * 10n ** BigInt(DEFAULT_DECIMALS - toDecimals)
    const off = missDai < 0n ? -missDai : missDai
    if (off > CENT) {
      const next = solve.from + missDai
      setSolve((s) => s && { ...s, from: next > 0n ? next : 1n, tries: s.tries + 1 })
    }
  }

  // A floor not yet priced counts nothing, so only a known excess shows.
  const problem =
    burnAtomic !== undefined ? withdrawalLimitProblem(burnAtomic, txAmountCap) : undefined
  // Only a known shortfall blocks: a balance still loading reads 0.
  const overspent = exceedsBalance(wallet, burnAtomic)
  const tipInFee = onL1 ? quote.fee?.proverTip ?? 0n : 0n
  if (maxed && maxAmount !== undefined && (maxAmount !== amount || side !== "from")) {
    setSide("from")
    setAmount(maxAmount)
  }

  // The tip is inside the fee, so Ethereum never refuses Fast; a bridge needs it under the amount.
  const covers =
    !onL1 && speed.offer && fundsAtomic !== undefined && bridgeQuote
      ? fundsAtomic > bridgeQuote.withdrawalFee + WITHDRAW_RELAYER_TIP + speed.offer.proverTip
      : undefined
  const speedOutcome = useSpeedOutcome(speed, covers)
  const { proverTip } = speedOutcome
  // A gas chip fits when From, its gas and what the gas adds to the fee fit in the balance.
  const fits = (dollarsOfGas: number) =>
    (fundsAtomic ?? 0n) + parseUnits(String(dollarsOfGas), DEFAULT_DECIMALS) + topUp <= balance
  const hasEth = (privacy?.balance ?? 0n) > 0n
  const defaultGas = hasEth ? 0 : [DEFAULT_GAS, 1].find(fits) ?? 0
  if (step === "gas" && gas !== defaultGas && !fits(gas)) setGas(defaultGas)
  // The fee on screen was priced with the tip the burn will carry.
  const priced = onL1
    ? committed !== undefined &&
      quote.fee?.proverTip === proverTip &&
      (appliedGas === 0 || gasTopUp !== undefined)
    : !!bridgeQuote && !bridgeQuoting && bridgeQuote.proverTip === proverTip
  const ethOnContract = contract && coin === "ETH"
  const valid =
    fundsAtomic !== undefined &&
    fundsAtomic > 0n &&
    !belowFee &&
    received !== undefined &&
    priced &&
    !speed.loading &&
    !problem &&
    !overspent &&
    !ethOnContract &&
    screened.cleared
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)

  const name = chosen?.name
  const short4 = recipient ? shortL1Addr(recipient) : ""
  const who = name ? fmt(copy.amount.who, { name, address: short4 }) : short4
  // A saved wallet or the connected one: its pill names it and Change wallet can replace it.
  const pillName = walletPillName(recipient, {
    saved: !!match,
    savedName: fieldName,
    connected,
    walletName: l1.walletName,
    etherfi: etherfiContact,
    fallback: walletCopy.pillFallback,
  })
  const walletId =
    pillName !== undefined && recipient
      ? { name: pillName, address: shortL1Addr(recipient) }
      : undefined
  const walletPill = walletId && <WalletPill wallet={walletId.name} address={walletId.address} />
  const fastSpeed = proverTip > 0n || speed.settled
  const eta = speed.offer
    ? fastSpeed
      ? speed.offer.tippedEtaSeconds
      : speed.offer.standardEtaSeconds
    : speed.eta?.standardSeconds
  const arrivesIn = onL1 && eta !== undefined ? Math.max(1, Math.round(eta / 60)) : undefined

  const plan = (): WithdrawPlan | undefined => {
    if (!chosen || charged === undefined || burnAtomic === undefined || !received) return
    const base = {
      recipient: chosen.recipient,
      name: chosen.name,
      chainId: network.chainId,
      coin,
      amountDisplay: charged,
      gasDisplay: String(appliedGas),
      burnDisplay: formatUnits(burnAtomic, DEFAULT_DECIMALS),
      receivedDisplay: received,
      speed: fastSpeed ? ("faster" as const) : ("standard" as const),
      proverTip,
    }
    if (onL1 && committed)
      return {
        ...base,
        route: { kind: direct ? "direct" : "swap", quote: committed },
        fresh: appliedGas > 0 || freshRead === "fresh",
      }
    if (!onL1 && route && bridgeQuote)
      return {
        ...base,
        route: {
          kind: "bridge",
          choice: { chain: route.chain, token: coin as BridgeOutToken, quote: bridgeQuote },
        },
        fresh: false,
      }
    return undefined
  }

  const backToReview = () => {
    setSent(undefined)
    setHistory((h) => h.filter((s) => s !== "status"))
  }

  const submit = async (next: WithdrawPlan) => {
    // The confirm CTA gates on `ready`, so the session's resources are ready here.
    const deps: WithdrawDeps = { screener: screened.screener, session }
    const { route } = next
    // A Cash address saves as ether.fi, so the next visit knows it.
    const saveAs = { etherfi: etherfiCash, unsaved: !!chosen?.unsaved }
    const context = route.kind === "bridge" ? "withdraw:bridge-out" : "withdraw:submit"
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    setSeededSigning(undefined)
    const signingWindow = beginSigning()
    ceremony.current = signingWindow
    left.current = false
    setSent({ plan: next, chain: network.name })
    setStage("building")
    setCheckedAt(undefined)
    go("status")
    outcome.start("building")
    fireEvent("withdraw_confirmed")
    const elapsed = lapTimer()
    const onStage = (s: WithdrawStage) => {
      // Only here: past `proving` the burn may be away, and a cancel would drop its record.
      if (s === "proving" && cancelled.current) throw cancellation
      outcome.updateStage(s)
      setStage(s)
    }
    try {
      const record =
        route.kind === "bridge"
          ? await submitBridgeOut(
              deps,
              {
                ...route.choice,
                recipient: next.recipient,
                recipientAlias: next.name,
                amountDisplay: next.burnDisplay,
                proverTip: next.proverTip,
              },
              onStage,
            )
          : next.fresh
          ? await submitFreshAddressWithdrawal(
              deps,
              {
                recipient: next.recipient,
                recipientAlias: next.name,
                amountDisplay: next.amountDisplay,
                burnDisplay: next.burnDisplay,
                gasDisplay: next.gasDisplay,
                fundsAsset: next.coin,
                quote: route.quote,
              },
              onStage,
            )
          : await submitSponsoredWithdrawal(
              deps,
              next.recipient,
              next.burnDisplay,
              onStage,
              next.name,
              next.coin,
              route.kind === "swap" ? route.quote : undefined,
              next.proverTip,
            )
      outcome.finish()
      // `submitting`: sent, receipt pending. Only a mined burn's duration spans confirm to mine.
      const mined = record.phase !== "submitting"
      const durationMs = elapsed()
      if (mined && route.kind !== "bridge")
        void recordBurnDuration(session.burnDurations, durationMs)
      fireEvent("withdraw_submitted", {
        duration_ms: mined ? durationMs : undefined,
        amount_bucket: amountBucket(BigInt(record.rawAmount ?? 0), record.tokenDecimals),
      })
      if (route.kind !== "bridge" && !saveAs.unsaved && session.contacts)
        void upsertSavedL1WalletContact(session.contacts, {
          address: next.recipient,
          name: saveAs.etherfi ? next.name ?? ETHERFI_CONTACT_NAME : next.name,
          provider: saveAs.etherfi ? ETHERFI_PROVIDER : undefined,
        })
      setSent((s) => s && { ...s, localId: record.localId })
    } catch (e) {
      if (isFlowCancelled(e)) {
        outcome.cancel()
        if (!left.current) backToReview()
        return
      }
      outcome.finish()
      fireEvent("action_failed", { action: context, code: failureCode(e) })
      if (left.current) return
      showReportableError(e, context)
      backToReview()
    } finally {
      endSigning(signingWindow)
      ceremony.current = undefined
      setStage(undefined)
    }
  }

  // Closing while the burn builds cancels it; once it proves, the bell carries it.
  const close = () => {
    // Only the prompt this burn holds open; it rejects as a passkey cancel.
    if (handOff.current?.beat === "signing") ceremony.current?.abort()
    if (stage === "building") cancelled.current = true
    else if (stage) {
      handOff.current?.leave()
      outcome.finish()
    }
    left.current = true
    onClose()
  }

  const { showPicker, key, dir } = useFlowSteps({
    key: step,
    depth: history.length,
    picking: picking || walletPicking,
  })
  const back = () => {
    if (showPicker) {
      setPicking(false)
      return setWalletPicking(false)
    }
    setHistory((h) => h.slice(0, -1))
  }
  const openPicker = () => {
    setOpened((n) => n + 1)
    setOverlay("network")
    setPicking(true)
  }
  const openWalletPicker = () => {
    setOpened((n) => n + 1)
    setOverlay("wallet")
    setWalletPicking(true)
  }
  /** A saved wallet is only an address to pay: it becomes the recipient at once, as on the landing. */
  const pickSaved = (wallet: SavedL1Wallet) => {
    setFollow(undefined)
    setChosen({
      recipient: getAddress(wallet.address),
      name: wallet.name,
      etherfi: isEtherfiContact(wallet.entry),
    })
    setWalletPicking(false)
  }
  const pickConnected = (account: string) =>
    setChosen(connectedRecipient(account, saved, l1.walletName))
  const choose = (nextChain: number, nextSymbol: string) => {
    setPicking(false)
    // A typed To stays; From solves again on the new route, from its first guess.
    if (side === "to") setSolve(undefined)
    setChainId(nextChain)
    setSymbol(nextSymbol as WithdrawalReceiveAsset)
  }
  const card = (label: string, children: ReactNode, backable = true, className?: string) => (
    <FlowCard
      label={label}
      onBack={backable ? back : undefined}
      onClose={close}
      className={className}
    >
      {children}
    </FlowCard>
  )
  const type = (value: string) => setQuery(value)
  const paste = () =>
    navigator.clipboard
      .readText()
      .then((text) => type(text.trim()))
      .catch((e: unknown) => console.warn("[withdraw] paste failed", e))

  const blockers = (
    <>
      {problem && !overspent ? (
        <LimitNotice
          operation="withdrawal"
          problem={problem}
          maximum={
            maxAmount && max?.status === "available" && max.bound !== "protocol-ceiling"
              ? usdFigureGrouped(maxAmount)
              : undefined
          }
          onUseMaximum={maxAmount ? () => setMaxed(true) : undefined}
        />
      ) : (
        overspent && <span className="ww-pay__error">{copy.amount.overspent}</span>
      )}
      {amountError(amount, typedDecimals) && (
        <span className="ww-pay__error">{amountError(amount, typedDecimals)}</span>
      )}
      {onL1 && quote.status === "unavailable" && (
        <Warning
          title={
            direct || networkHasSwapStack(config.network)
              ? FEE_UNAVAILABLE_COPY
              : copy.amount.noSwapStack
          }
        />
      )}
      {ethOnContract && (
        <Warning title={copy.amount.contract.title}>{copy.amount.contract.body}</Warning>
      )}
      {/* Past the amount step a typed From cannot move; a typed To re-solves From instead. */}
      {belowFee && side === "from" && step !== "amount" && <Warning title={copy.amount.feeMoved} />}
      {screened.verdict &&
        (screened.verdict.status === "blocked" || screened.verdict.status === "error") && (
          <ScreeningNotice
            verdict={screened.verdict}
            checkingCopy={copy.address.screening.checking}
            blockedFallback={copy.address.screening.blocked}
            errorCopy={copy.address.screening.unreachable}
            onRetry={screened.rescreen}
          />
        )}
    </>
  )

  const addressStep = () => {
    const explorer = target ? l1AddressUrl(target) : undefined
    const summary = privacy && privacySummary(privacy.ring)
    const blocked = screenStatus === "blocked"
    const failed = screenFailed || readFailed
    // Only a high rating tints the field.
    const high = !!target && !reading && !blocked && !failed && privacy?.level === "High"
    const result = !reading && !blocked && !failed && privacy
    return card(
      copy.title,
      <>
        <FlowHead title={copy.title} />
        <div className="ww-fund__fields">
          <div className="ww-withdraw__field">
            <span>{copy.address.label}</span>
            <span className={`ww-withdraw__box ${high ? styles.resolved : ""}`}>
              {target && !ens.name ? (
                <AddressParts address={target} />
              ) : (
                <input
                  data-autofocus
                  aria-label={copy.address.field}
                  placeholder={copy.address.placeholder}
                  spellCheck={false}
                  data-testid="withdraw-address"
                  value={query}
                  onChange={(e) => type(e.target.value)}
                />
              )}
              {query ? (
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__clear"
                  aria-label={copy.address.clear}
                  onClick={() => type("")}
                >
                  <Icon name="x" size={12} />
                </button>
              ) : (
                <button type="button" className="zkm-btn-reset ww-withdraw__paste" onClick={paste}>
                  <Icon name="copy" size={12} />
                  {copy.address.paste}
                </button>
              )}
            </span>
            {ens.name && ens.state === "found" && target && <AddressParts address={target} />}
            {ens.name && ens.state !== "found" && (
              <span className="ww-fund__label">
                {ens.state === "resolving"
                  ? copy.address.ens.resolving
                  : ens.state === "missing"
                  ? copy.address.ens.missing
                  : ens.state === "invalid"
                  ? copy.address.ens.invalid
                  : copy.address.ens.error}
              </span>
            )}
          </div>
          {target && (
            <div
              className={styles.privacy}
              data-level={
                reading ? undefined : blocked ? "blocked" : failed ? "error" : privacy?.level
              }
            >
              <span className={styles.privacyHead}>
                <span className={styles.privacyIcon}>
                  {reading || (!blocked && !failed && !privacy) ? (
                    <Spinner size={16} />
                  ) : blocked || failed ? (
                    <Icon name="alert-triangle" size={18} color="currentColor" />
                  ) : (
                    <PrivacyRingIcon ring={privacy?.ring ?? UNRATED} />
                  )}
                </span>
                {reading
                  ? copy.address.historyChecking
                  : blocked
                  ? screened.verdict?.reason?.message ?? copy.address.screening.blocked
                  : failed
                  ? copy.address.screening.unreachable
                  : privacy
                  ? privacyCopy.level[privacy.level]
                  : copy.address.historyChecking}
              </span>
              {failed && !blocked && !reading && (
                <p className={styles.privacyRetry}>
                  <button
                    type="button"
                    className="zkm-btn-reset ww-deposit-sheet__check"
                    onClick={retryReads}
                  >
                    {copy.address.screening.retry}
                    <img src={loopRightIcon} alt="" width={11} height={11} />
                  </button>
                </p>
              )}
              {result && summary && <p>{summary}</p>}
              {result && explorer && (
                <p>
                  {copy.address.etherscan}{" "}
                  <a href={explorer} target="_blank" rel="noreferrer">
                    {copy.address.openEtherscan} <Icon name="share-box" size={12} />
                  </a>
                </p>
              )}
            </div>
          )}
          <label className="ww-withdraw__field">
            <span>{copy.address.name}</span>
            <span className="ww-withdraw__box">
              <input
                placeholder={copy.address.namePlaceholder}
                value={typedName}
                onChange={(e) => setTypedName(e.target.value)}
              />
            </span>
          </label>
        </div>
        <PrimaryGradientButton
          title={copy.continue}
          testId="withdraw-address-continue"
          isDisabled={!target || reading || !screened.cleared}
          onClick={() => {
            if (!target) return
            setChosen({ recipient: target, name: fieldName })
            go("amount")
          }}
          className="ww-deposit-sheet__cta"
        />
        {!isDesktopL1SubmitActive() && (
          <>
            <div className={`ww-deposit__or ${styles.or}`}>
              <hr className="ww-divider" />
              <span>{copy.address.or}</span>
              <hr className="ww-divider" />
            </div>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__connect"
              onClick={() => {
                if (!connected) {
                  setWantsWallet(true)
                  void l1.connect()
                  return
                }
                type(connected)
                setTypedName(l1.walletName ?? "")
              }}
            >
              <span className="ww-deposit__connect-icon">
                <img src={walletIcon} alt="" width={19} height={17} />
              </span>
              <span className="ww-deposit__connect-text">
                <b>{connected ? copy.address.connected : copy.address.connect}</b>
                <span>
                  {connected
                    ? fmt(copy.address.connectedDetail, {
                        wallet: l1.walletName ?? copy.address.walletFallback,
                        address: shortL1Addr(connected),
                      })
                    : copy.address.connectDetail}
                </span>
              </span>
              <RowChevron />
            </button>
          </>
        )}
      </>,
      false,
    )
  }

  const etherfiStep = () => {
    const ec = copy.etherfi
    const notice =
      etherfiRead === "idle" || etherfiRead === "checking"
        ? undefined
        : { ...ec.verdict[etherfiRead], tone: ETHERFI_TONE[etherfiRead] }
    return card(
      ec.title,
      <>
        <FlowHead title={ec.title} subtitle={fmt(ec.subtitle, { assets: ETHERFI_ASSETS_COPY })} />
        <div className="ww-fund__fields">
          {savedEtherfi === undefined ? null : usingSaved ? (
            <Card>
              <div className="ww-withdraw__saved">
                <div className="ww-deposit__actions" style={{ borderRadius: 8 }}>
                  <span
                    className="zkm-btn-reset ww-deposit__connect ww-paymethod"
                    style={{ flex: 1, paddingBlock: 12, background: "none" }}
                  >
                    <Blockie address={savedEtherfi} size={44} />
                    <span className="ww-deposit__connect-text">
                      <b>{ETHERFI_CONTACT_NAME}</b>
                      <L1AddressText address={savedEtherfi} cut />
                    </span>
                  </span>
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    style={{ paddingRight: 12 }}
                    onClick={() => setReplacing(true)}
                  >
                    {ec.change}
                  </button>
                </div>
              </div>
            </Card>
          ) : (
            <>
              <div className="ww-deposit__fields">
                {ec.steps.map((line, i) => (
                  <NumberedStepRow key={line} index={i + 1}>
                    {line}
                  </NumberedStepRow>
                ))}
              </div>
              <a
                className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-withdraw__howto"
                href={ETHERFI_SHARE_ADDRESS_URL}
                target="_blank"
                rel="noreferrer"
              >
                <span className="ww-deposit__connect-icon">
                  <Icon name="bank" size={22} color="#fff" />
                </span>
                <span className="ww-deposit__connect-text">
                  <b>{ec.getAddress}</b>
                  <span>{ec.getAddressHint}</span>
                </span>
                <Icon name="share-box" size={16} color="var(--text-secondary)" />
              </a>
              <div className="ww-withdraw__field">
                <span>{ec.field}</span>
                <span className={`ww-withdraw__box ${target ? styles.resolved : ""}`}>
                  {target ? (
                    <AddressParts address={target} />
                  ) : (
                    <input
                      data-autofocus
                      aria-label={ec.field}
                      placeholder={ec.placeholder}
                      spellCheck={false}
                      data-testid="withdraw-etherfi-address"
                      value={query}
                      onChange={(e) => type(e.target.value)}
                    />
                  )}
                  {query ? (
                    <button
                      type="button"
                      className="zkm-btn-reset ww-withdraw__clear"
                      aria-label={copy.address.clear}
                      onClick={() => type("")}
                    >
                      <Icon name="x" size={12} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="zkm-btn-reset ww-withdraw__paste"
                      onClick={paste}
                    >
                      <Icon name="copy" size={12} />
                      {copy.address.paste}
                    </button>
                  )}
                </span>
              </div>
              {search && !target && <span className="ww-pay__error">{ec.notAnAddress}</span>}
              <label className="ww-sheet__fact" style={{ cursor: "pointer" }}>
                <span>{ec.save}</span>
                <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              </label>
            </>
          )}
          {target && !screened.cleared ? (
            <ScreeningNotice
              verdict={screened.verdict}
              checkingCopy={copy.address.screening.checking}
              blockedFallback={copy.address.screening.blocked}
              errorCopy={copy.address.screening.unreachable}
              onRetry={screened.rescreen}
            />
          ) : (
            target &&
            etherfiRead === "checking" && <span className="ww-fund__label">{ec.checking}</span>
          )}
          {notice && (
            <Warning
              title={notice.title}
              tone={notice.tone}
              role={notice.tone === "error" ? "alert" : "status"}
            >
              <p>{notice.body}</p>
            </Warning>
          )}
        </div>
        <PrimaryGradientButton
          title={copy.continue}
          testId="withdraw-etherfi-continue"
          isDisabled={
            !target || !screened.cleared || etherfiRead === "checking" || etherfiRead === "rejected"
          }
          onClick={() => {
            if (!target) return
            if (!usingSaved && keep && session.contacts)
              void saveEtherfiAddress(session.contacts, target, savedEtherfi ?? undefined)
            setChosen({
              recipient: target,
              name: ETHERFI_CONTACT_NAME,
              etherfi: true,
              unsaved: !usingSaved && !keep,
            })
            go("amount")
          }}
          className="ww-deposit-sheet__cta"
        />
      </>,
      false,
    )
  }

  const amountStep = () =>
    card(
      copy.title,
      <AmountStep
        title={copy.title}
        pill={walletId}
        subtitle={fmt(copy.amount.subtitle, { name: who })}
        send={{
          who: handle ? fmt(copy.amount.handle, { handle }) : copy.amount.balanceLabel,
          testId: "withdraw-from",
          inputTestId: "withdraw-amount",
          ariaLabel: copy.amount.amount,
          value:
            side === "from"
              ? maxed && maxAtomic !== undefined
                ? floorTo(maxAtomic, DEFAULT_DECIMALS, displayDecimals("DAI"))
                : amount
              : fundsAtomic !== undefined
              ? floorTo(fundsAtomic, DEFAULT_DECIMALS, displayDecimals("DAI"))
              : "",
          onChange: (next) => {
            setMaxed(false)
            setSide("from")
            setAmount(next)
          },
          balance: {
            figure: coinFigure(floorTo(balance, DEFAULT_DECIMALS, displayDecimals("DAI")), "DAI"),
            loading: !wallet.live,
          },
          max: { disabled: !maxAmount, onClick: () => setMaxed(true) },
          asset: {
            icon: <CoinIcon token={withdrawalReceiveAsset("DAI")} size={32} />,
            symbol: "DAI",
            chain: ETHEREUM,
          },
        }}
        receive={{
          who,
          onPickWho: walletId ? openWalletPicker : undefined,
          whoTestId: walletId ? "withdraw-change-wallet" : undefined,
          testId: "withdraw-to",
          inputTestId: "withdraw-receive",
          approx: side === "from" && !direct,
          value:
            side === "to"
              ? amount
              : receivedAtomic !== undefined
              ? floorTo(receivedAtomic, toDecimals, displayDecimals(coin))
              : "",
          onChange: (next) => {
            setMaxed(false)
            setSide("to")
            setAmount(next)
            const target = chargedAmount(next, "0", toDecimals)
            const atomic = target !== undefined ? parseUnits(target, toDecimals) : 0n
            setSolve(atomic > 0n ? { from: guessFrom(atomic), tries: 0 } : undefined)
          },
          // Below a bridge's floor the floor is the fee; a quote that failed says so; a re-price
          // shows the last fee faded, never an endless shimmer.
          fee: !typedAtomic
            ? "none"
            : !onL1 && bridgeBelow && bridgeFloorAtomic !== undefined
            ? { figure: dollars(bridgeFloorAtomic) }
            : pricing && (feeFigure ?? staleFee) !== undefined
            ? { figure: (feeFigure ?? staleFee)!, stale: true }
            : feeFigure !== undefined
            ? { figure: feeFigure }
            : bridgeFailed || (onL1 && gaslessQuote.status === "unavailable")
            ? { error: copy.amount.quoteFailed }
            : "unknown",
          asset: {
            icon: <CoinIcon token={asset} size={32} chain={chainBadge} />,
            symbol: coin,
            chain: network.name,
            onPick: openPicker,
          },
        }}
        disabledHint={
          belowFee && floorFee !== undefined
            ? fmt(amountCopy.belowFee, { fee: dollars(floorFee) })
            : undefined
        }
        notices={
          <>
            <SpeedCards choice={speed} outcome={speedOutcome} />
            {blockers}
          </>
        }
        button={{
          title: wallet.live ? copy.continue : balanceCopy.checking,
          testId: "withdraw-amount-continue",
          disabled: !wallet.live || !valid,
          onClick: () => {
            if (!gasStep) return go("review")
            setGas(defaultGas)
            go("gas")
          },
        }}
      />,
      true,
      styles.amountStep,
    )

  const gasStepView = () => {
    const label = name ?? short4
    const noEth = privacy?.balance === 0n
    const body = hasEth ? copy.gas.hasEthBody : noEth ? copy.gas.noEthBody : copy.gas.other
    const topUpPending = gasTopUp === undefined || pricedGas !== appliedGas
    const staleTopUp = lastFee?.route === routeKey ? lastFee.topUp : undefined
    const extraFee = !topUpPending ? (
      fmt(copy.gas.extraFee, { fee: dollars(gasTopUp) })
    ) : staleTopUp !== undefined ? (
      <span className={styles.stale}>{fmt(copy.gas.extraFee, { fee: staleTopUp })}</span>
    ) : (
      copy.gas.quoting
    )
    const gasFigure = usdFigure(String(gas))
    const lands = { received: receivedShown ?? "…", coin }
    return card(
      copy.gas.title,
      <>
        <FlowHead title={copy.gas.title} subtitle={fmt(copy.gas.subtitle, { name: label })} />
        <div className={styles.gasCard}>
          <div className={styles.gasHead}>
            <b>{copy.gas.label}</b>
            {noEth && (
              <span className="ww-withdraw__tag ww-withdraw__tag--private">{copy.gas.noEth}</span>
            )}
            {hasEth && (
              <span className="ww-withdraw__tag ww-withdraw__tag--private">{copy.gas.hasEth}</span>
            )}
          </div>
          <p>{fmt(body, { name: label })}</p>
          <div
            className={`zkm-amount-chips ${styles.chips}`}
            role="group"
            aria-label={copy.gas.label}
          >
            {GAS_CHIPS.map((value) => {
              const off = value > 0 && !fits(value)
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={value === gas}
                  disabled={off}
                  aria-disabled={off || undefined}
                  className={
                    "zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat" +
                    (off ? " zkm-amount-chip--disabled" : " zkm-pressable") +
                    (value === gas ? " zkm-amount-chip--selected" : "")
                  }
                  onClick={() => setGas(value)}
                >
                  {value === 0 ? copy.gas.none : fmt(copy.gas.chip, { amount: value })}
                </button>
              )
            })}
          </div>
          <small className={styles.gasNote}>
            {gas === 0
              ? fmt(copy.gas.noShare, lands)
              : fmt(coin === "ETH" ? copy.gas.shareEth : copy.gas.share, {
                  gas: gasFigure,
                  ...lands,
                })}
          </small>
          {extraFee && <small className={styles.gasNote}>{extraFee}</small>}
        </div>
        {blockers}
        <PrimaryGradientButton
          title={gas > 0 ? fmt(copy.gas.with, { gas: gasFigure }) : copy.gas.without}
          testId="withdraw-gas-continue"
          isDisabled={!valid}
          onClick={() => go("review")}
          className="ww-deposit-sheet__cta"
        />
      </>,
    )
  }

  const reviewStep = () => {
    const amountFigure = shownAmount(charged ?? "0", "DAI")
    const fb = copy.review.feeBreakdown
    // The whole fee: the amount step's, and on Ethereum what the gas adds.
    const whole = feeAtomic === undefined ? undefined : feeAtomic + (onL1 ? topUp : 0n)
    let feeRows: FeeRow[] | undefined
    if (onL1 && whole !== undefined && (appliedGas === 0 || gasTopUp !== undefined)) {
      feeRows = breakdown(fb.withdrawal, whole, [
        [fb.fast, tipInFee],
        [fb.gas, topUp],
      ])
    } else if (!onL1 && bridgeQuote && whole !== undefined) {
      const acrossFee = parseUnits(
        formatUnits(bridgeQuote.acrossFee, BRIDGE_DECIMALS),
        DEFAULT_DECIMALS,
      )
      // Only Across's cut is the bridge's own; the escrow tip and swap floor stay in the rest.
      feeRows = breakdown(fb.withdrawal, whole, [
        [fb.bridge, acrossFee],
        [fb.fast, bridgeQuote.proverTip],
      ])
    }
    const wholeFigure = whole !== undefined ? dollars(whole) : undefined
    const speedName = fastSpeed ? copy.review.fast : copy.review.standard
    return card(
      copy.title,
      <>
        <div className="ww-deposit-sheet__head ww-deposit-sheet__head--tight">
          <CoinIcon token={asset} chain={chainBadge} />
          <GradientText size={24} weight={700}>
            {copy.title}
          </GradientText>
        </div>
        <MoveReview
          to={name ?? short4}
          toDetail={recipient ?? undefined}
          token={
            <Hops
              hops={[
                {
                  label: "DAI",
                  icon: (
                    <img src={withdrawalReceiveAsset("DAI").icon} alt="" width={16} height={16} />
                  ),
                },
                ...(coin === "DAI"
                  ? []
                  : [
                      { label: coin, icon: <img src={asset.icon} alt="" width={16} height={16} /> },
                    ]),
              ]}
            />
          }
          send={fmt(copy.review.send, { amount: amountFigure })}
          receive={fmt(copy.review.receive, { received: receivedShown ?? "…", coin })}
          gas={
            appliedGas > 0
              ? fmt(copy.review.gas, { gas: usdFigure(String(appliedGas)) })
              : undefined
          }
          speed={
            <DepositFact label={copy.review.speedLabel}>
              <b>
                {eta === undefined
                  ? speedName
                  : fmt(copy.review.speed, { speed: speedName, eta: etaLabel(eta) })}
              </b>
            </DepositFact>
          }
          feeLabel={onL1 ? copy.review.fee : copy.review.bridgeFee}
          fee={wholeFigure ?? "$--"}
          feeInfo={
            // One row would only repeat the fee line.
            feeRows &&
            feeRows.length > 1 &&
            wholeFigure !== undefined && <FeeInfoButton rows={feeRows} total={wholeFigure} />
          }
          total={dollars(burnAtomic)}
          network={{
            hops: onL1 ? [copy.review.network] : [copy.review.network, network.name],
            arrivesInMinutes: arrivesIn,
          }}
        />
        {blockers}
        <LocalPasskeyHint />
        <PrimaryGradientButton
          title={busy ? busyLabel : ready ? copy.review.confirm : copy.review.connecting}
          testId="withdraw-confirm"
          isDisabled={!ready || !valid || busy}
          onClick={() => {
            const next = plan()
            if (next) void submit(next)
          }}
          className="ww-deposit-sheet__cta"
        />
      </>,
    )
  }

  const walletPicker = () => (
    <FlowCard label={walletCopy.title} onBack={back} onClose={close}>
      <FlowHead title={walletCopy.title} />
      <ChangeWalletPicker
        key={opened}
        l1={l1}
        saved={saved}
        onSaved={pickSaved}
        switchable={!!connected && same(recipient, connected)}
        onPicked={(changed) => {
          if (changed) setFollow({ from: recipient })
          // The connected wallet's own row: it becomes the recipient.
          else if (connected && !same(connected, recipient)) pickConnected(connected)
          setWalletPicking(false)
        }}
      />
    </FlowCard>
  )
  const picker = () => (
    <NetworkCoinPicker
      titleAside={walletPill}
      key={opened}
      title={copy.picker.title}
      networks={networks}
      coinsOn={coinsOn}
      current={{ chainId: network.chainId, symbol: coin }}
      onPick={choose}
      onBack={back}
      onClose={close}
      testIdPrefix="withdraw"
    />
  )

  const statusStep = () => {
    if (!sent) return card(copy.status.label, null, false)
    const { plan: p, chain } = sent
    const bridge = p.route.kind === "bridge"
    const to = p.name ?? shortL1Addr(p.recipient)
    const record = sent.localId
      ? records.find((r) => r.localId === sent.localId) ??
        (seededRecord?.localId === sent.localId ? seededRecord : undefined)
      : undefined
    const phase = record?.phase

    if (phase === "done") {
      // What left the wallet, gas share included, and what reached the recipient.
      const amountFigure = shownAmount(p.burnDisplay, "DAI")
      const received = shownAmount(p.receivedDisplay, p.coin)
      const gasFigure = Number(p.gasDisplay) > 0 ? usdFigure(p.gasDisplay) : undefined
      return card(
        copy.status.label,
        <>
          <StatusHead
            icon={<Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />}
            title={fmt(sendCopy.arrived.sentTitle, {
              amount: fmt(copy.done.coin, { received, coin: p.coin }),
            })}
            subtitle={
              gasFigure
                ? fmt(copy.done.bodyGas, { name: to, chain, gas: gasFigure })
                : fmt(copy.done.body, { name: to, chain })
            }
          />
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--spotted">
            <Icon name="check-circle" size={20} color="var(--accent-green)" />
            <span className="ww-deposit-sheet__status-text">
              <b>{fmt(copy.done.arrived, { chain })}</b>
              <span>
                {gasFigure
                  ? fmt(copy.done.lineGas, {
                      amount: amountFigure,
                      received,
                      coin: p.coin,
                      gas: gasFigure,
                    })
                  : fmt(copy.done.line, { amount: amountFigure, received, coin: p.coin })}
              </span>
            </span>
          </div>
          <div className="ww-deposit-sheet__foot">
            <p className="ww-deposit-sheet__note">{copy.done.note}</p>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
              onClick={onClose}
            >
              {sendCopy.arrived.close}
            </button>
          </div>
        </>,
        false,
      )
    }

    if (phase === "failed" || phase === "recoverable") {
      const failed = phase === "failed"
      return card(
        copy.status.label,
        <>
          <StatusHead
            icon={<Icon name="x" size={44} color="var(--accent-pink)" strokeWidth={2.5} />}
            title={
              failed
                ? copy.failed.withdrawTitle
                : bridge
                ? sendCopy.failed.title
                : copy.failed.swapTitle
            }
            subtitle={
              failed
                ? copy.failed.failed
                : bridge
                ? fmt(copy.failed.bridge, { chain })
                : copy.failed.swap
            }
          />
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--held">
            <span className="ww-deposit-sheet__dot" />
            <span className="ww-deposit-sheet__status-text">
              <b>{sendCopy.failed.happened}</b>
              <span>
                {failed
                  ? copy.failed.failedLine
                  : bridge
                  ? copy.failed.bridgeLine
                  : copy.failed.swapLine}
              </span>
            </span>
          </div>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
            onClick={() => {
              setSent(undefined)
              setHistory((h) => h.slice(0, h.indexOf("amount") + 1))
            }}
          >
            {sendCopy.failed.retry}
          </button>
        </>,
        false,
      )
    }

    const body = (signed: boolean) => {
      let title: string = copy.status.withdrawing
      // From the burn's start until the prompt is answered: the build is brief and the prompt follows.
      const prompted = (stage === "building" || stage === "proving") && !signed
      let line: string = prompted
        ? copy.status.stage.signing
        : !record
        ? copy.status.stage[stage ?? "submitting"]
        : !record.l2TxHash
        ? copy.status.stage.submitting
        : phase === "submitting"
        ? copy.status.awaitingAztec
        : copy.status.proofSent
      const releasing =
        phase === "l2_mined" || phase === "awaiting_proven" || phase === "finalizing_l1"
      if (phase === "bridging") {
        title = copy.status.bridging
        line = fmt(copy.status.onItsWay, { chain })
      } else if (releasing && !bridge) {
        title = copy.status.releasing
        line = ""
      } else if (phase === "swapping" && !bridge) {
        title = copy.status.swapping
        line = ""
      }
      const readAt = Math.max(checkedAt ?? 0, record?.phaseEnteredAt ?? 0) || undefined
      const check = () => {
        setChecking(true)
        void checkAgain(record?.l2TxHash ?? "").finally(() => {
          setChecking(false)
          setCheckedAt(Date.now())
        })
      }
      return (
        <>
          <StatusHead
            icon={<ArcSpinner size={44} />}
            title={fmt(copy.status.title, { chain })}
            subtitle={
              bridge
                ? fmt(copy.status.bridgeBody, { chain, name: to })
                : fmt(copy.status.body, { name: to })
            }
          />
          <WaitingBlock
            card
            title={title}
            line={line}
            lastReadAt={record ? readAt : undefined}
            checking={checking}
            onCheck={record ? check : undefined}
          />
          {prompted && <LocalPasskeyHint />}
          {!prompted && (signed || record) && (
            <p className="ww-deposit-sheet__note">{copy.status.note}</p>
          )}
        </>
      )
    }
    return card(
      copy.status.label,
      stage && seededSigning === undefined ? (
        // Stays on the status view through the proof; the bell takes over only on close.
        <OperationHandOff
          ref={handOff}
          onLeave={() => {}}
          until="prepared"
          renderWorking={(beat) => body(beat === "proving")}
        />
      ) : (
        body(!seededSigning)
      ),
      false,
    )
  }

  const own = () => {
    if (step === "status") return statusStep()
    if (step === "review") return reviewStep()
    if (step === "gas") return gasStepView()
    if (step === "amount") return amountStep()
    if (step === "etherfi") return etherfiStep()
    return addressStep()
  }

  return (
    <ModalSteps
      label={copy.label}
      animateHeight
      className={flowStyles.card}
      dir={dir}
      onAnimationEnd={settleStep}
    >
      <Fragment key={key}>
        {showPicker ? (overlay === "wallet" ? walletPicker() : picker()) : own()}
      </Fragment>
    </ModalSteps>
  )
}
