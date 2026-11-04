import { Fragment, useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type { Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { provingProgress } from "@obsidion/proving-progress"
import {
  L1_PLACEHOLDER_NAME,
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
  GradientText,
  Icon,
  NumberedStepRow,
  PrimaryGradientButton,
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
} from "../../../dev/mockWithdraw"
import { showReportableError } from "../../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../../lib/analytics"
import { ensClient } from "../../../lib/ens"
import { fmt } from "../../../lib/fmt"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { useSession } from "../../../platform/session"
import { beginSigning, endSigning } from "../../../platform/auth/signingAbort"
import { l1AddressUrl } from "../../../ui/detailRows"
import { Blockie, L1AddressText } from "../../../ui/L1AddressText"
import { FlowCard, FlowHead } from "../../../ui/flow/FlowCard"
import flowStyles from "../../../ui/flow/flow.module.css"
import { NetworkCoinPicker } from "../../../ui/flow/NetworkCoinPicker"
import type { Coin, PickerNetwork } from "../../../ui/flow/NetworkCoinPicker"
import { settleStep, useFlowSteps } from "../../../ui/flow/useFlowSteps"
import {
  amountError,
  decimalInput,
  parseAmount,
  shortL1Addr,
  tokenAmount,
  usdFigure,
} from "../../../ui/format"
import { LocalPasskeyHint } from "../../../ui/LocalPasskeyHint"
import { ModalSteps } from "../../../ui/Modal"
import { MoveReview } from "../../../ui/MoveReview"
import { useProvingOutcome } from "../../../ui/hooks"
import { DepositFact } from "../../../ui/screens/DepositFact"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import { TransferWidget } from "../../../ui/TransferWidget"
import { Warning } from "../../../ui/Warning"
import { chargedAmount } from "../../deposit/DepositFromWalletModal"
import { CoinIcon } from "../../deposit/DepositAddressSheet"
import { useL1Wallet } from "../../deposit/l1Wallet"
import sendCopy from "../../deposit/sendFromWallet.copy"
import { WaitingBlock } from "../../deposit/WaitingBlock"
import loopRightIcon from "../../../assets/deposit/loop-right-line.svg"
import { loadWalletIdentity } from "../../identity/walletIdentity"
import { LimitNotice, usdFigureGrouped } from "../../limits/publicLimit"
import { withdrawalLimitProblem } from "../../limits/withdrawalLimit"
import {
  currentOperation,
  getOperationStore,
  isFlowCancelled,
  useBusyLabel,
} from "../../operations/operations"
import { useUserFlowActive } from "../../provingGate"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import { quoteBridgeOut, submitBridgeOut } from "../bridgeOut"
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
import {
  freshBurnAmount,
  freshDaiForGas,
  submitFreshAddressWithdrawal,
} from "../freshAddressGateway"
import type { FreshQuote } from "../freshAddressGateway"
import { PrivacyRingIcon } from "../PrivacyBadge"
import type { PrivacyRing, RingTone } from "../privacyRing"
import {
  BALANCE_TIP_BLOCKED_COPY,
  LIMIT_TIP_BLOCKED_COPY,
  useSpeedChoice,
  useSpeedOutcome,
} from "../speedChoice"
import { useWithdrawals } from "../useWithdrawals"
import { ratePrivacy } from "../useWalletPrivacy"
import { etaLabel } from "../WithdrawalSpeedPicker"
import type { WithdrawalSpeed } from "../WithdrawalSpeedPicker"
import { useSavedL1Wallets } from "../savedL1Wallets"
import { submitSponsoredWithdrawal } from "../withdrawGateway"
import type { WithdrawDeps, WithdrawStage } from "../withdrawGateway"
import {
  FEE_UNAVAILABLE_COPY,
  SwapGasWarning,
  settledFloor,
  useSwapSimulation,
} from "../withdrawQuote"
import { WITHDRAWAL_RECEIVE_ASSETS, tokenName, withdrawalReceiveAsset } from "../withdrawAssets"
import type { WithdrawalReceiveAsset } from "../withdrawAssets"
import { FeeInfoButton } from "./FeeBreakdown"
import type { FeeRow } from "./FeeBreakdown"
import { SpeedCards } from "./SpeedCards"
import copy from "./WithdrawFlow.copy"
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
  /** What the recipient should receive before any swap, in DAI. */
  amountDisplay: string
  /** Dollars of DAI that land as ETH for gas. */
  gasDisplay: string
  /** The whole burn in DAI: the amount, the gas share and the route's floor. */
  burnDisplay: string
  receivedDisplay: string
  speed: WithdrawalSpeed
  proverTip: bigint
  route: WithdrawRoute
  fresh: boolean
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
    <div className="ww-deposit-sheet__head">
      {icon}
      <GradientText size={24} weight={700}>
        {title}
      </GradientText>
      <p>{subtitle}</p>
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
  // Dev `/withdraw?mock=` starts at the mocked view, on fakes (src/dev/mockWithdraw.tsx).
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
  const handle = (import.meta.env.DEV && mock?.handle) || loadWalletIdentity()?.handle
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
  const [picking, setPicking] = useState(!!seed?.picker)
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
  const [gas, setGas] = useState(seed?.gas ?? DEFAULT_GAS)
  // The floor the Ethereum route charges, as last learned from its own quote.
  const [floor, setFloor] = useState(0n)
  const [bridgeRead, setBridgeRead] = useState<{
    key: string
    quote?: BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint }
    failed?: boolean
  }>()
  const [sent, setSent] = useState<Sent | undefined>(seed?.sent)
  // Set while the gateway runs.
  const [stage, setStage] = useState<WithdrawStage | undefined>(seed?.stage)
  // The passkey prompt is up, from `signing-start` to `signing-end`.
  const [signing, setSigning] = useState(!!seed?.signing)
  // A `signing-end` came for this burn. A seeded status view is past its prompt unless it seeds one.
  const [signed, setSigned] = useState(!!seed && !seed.signing)
  const ceremony = useRef<AbortController | undefined>(undefined)
  const seededRecord = seed?.record
  const [checking, setChecking] = useState(false)
  const [checkedAt, setCheckedAt] = useState<number>()
  const cancelled = useRef(false)
  const left = useRef(false)

  const step = history.at(-1) ?? first
  const running = stage !== undefined
  useEffect(() => {
    if (!running) return
    const onStart = () => setSigning(true)
    const onEnd = () => {
      setSigning(false)
      setSigned(true)
    }
    provingProgress.on("signing-start", onStart)
    provingProgress.on("signing-end", onEnd)
    return () => {
      provingProgress.off("signing-start", onStart)
      provingProgress.off("signing-end", onEnd)
    }
  }, [running])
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
  const fieldName =
    typedName.trim() ||
    (match && match.name !== L1_PLACEHOLDER_NAME ? match.name : undefined) ||
    ens.name ||
    undefined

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
    { chainId: l1ChainId, name: ETHEREUM, detail: copy.picker.ethereum },
    ...bridgeRoutes.map(({ chain }) => ({
      chainId: chain.chainId,
      name: chain.name,
      detail: fmt(copy.picker.bridge, { minutes: chain.etaMinutes }),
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
  const parsed = parseAmount(amount)
  // The decimal-safe parse: undefined for anything the burn would reject.
  const charged = chargedAmount(amount, "0", DEFAULT_DECIMALS)
  const fundsAtomic = charged !== undefined ? parseUnits(charged, DEFAULT_DECIMALS) : undefined
  const gasAtomic = parseUnits(String(appliedGas), DEFAULT_DECIMALS)
  const daiForGas = onL1 ? freshDaiForGas(coin, gasAtomic) : 0n
  const direct = onL1 && asset.direct && daiForGas === 0n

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
    amountAtomic:
      onL1 && charged !== undefined
        ? freshBurnAmount(charged, String(appliedGas), floor, DEFAULT_DECIMALS)
        : undefined,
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
    amountAtomic:
      gaslessLive && charged !== undefined
        ? freshBurnAmount(charged, "0", floor, DEFAULT_DECIMALS)
        : undefined,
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
  const learned = settledFloor(floor, quote.fee?.floorAtomic)
  if (learned !== floor) setFloor(learned)
  const committed: FreshQuote | undefined =
    onL1 && quote.status === "ready" && quote.fee && quote.estimate
      ? {
          ...quote.estimate,
          relayerTip: quote.fee.swapRelayerTip,
          floorAtomic: learned,
          proverTip: quote.fee.proverTip,
        }
      : undefined

  const bridgeChain = route?.chain.chainId
  const bridgeKey =
    !onL1 && bridgeChain !== undefined && fundsAtomic
      ? `${bridgeChain}:${coin}:${fundsAtomic}`
      : undefined
  const tip = speed.pricedTip
  const quoteBridge = import.meta.env.DEV && mock ? mockQuoteBridgeOut : quoteBridgeOut
  useEffect(() => {
    if (!bridgeKey || bridgeChain === undefined || !fundsAtomic) return
    let stale = false
    const timer = setTimeout(() => {
      quoteBridge({
        chainId: bridgeChain,
        token: coin as BridgeOutToken,
        amount: fundsAtomic,
        proverTip: tip,
      }).then(
        (next) => !stale && setBridgeRead({ key: bridgeKey, quote: next }),
        (e: unknown) => {
          console.warn("[withdraw] bridge quote failed", e)
          if (!stale) setBridgeRead({ key: bridgeKey, failed: true })
        },
      )
    }, 400)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [bridgeKey, bridgeChain, coin, fundsAtomic, tip, quoteBridge])
  // A new tip re-prices the same bridge, so its last quote stays up meanwhile.
  const bridgeQuote = bridgeRead?.key === bridgeKey ? bridgeRead?.quote : undefined
  const bridgeFailed = bridgeRead?.key === bridgeKey && !!bridgeRead?.failed
  const bridgeQuoting =
    !!bridgeKey && !bridgeFailed && (!bridgeQuote || bridgeQuote.proverTip !== tip)

  // What the route charges on top of the amount; a bridge's comes out of it.
  const feeAtomic = onL1 ? (quote.fee ? learned : undefined) : undefined
  const burnAtomic =
    fundsAtomic === undefined ? undefined : onL1 ? fundsAtomic + gasAtomic + learned : fundsAtomic
  const received = onL1
    ? direct
      ? charged
      : committed && formatUnits(committed.amountOut, committed.decimals)
    : bridgeQuote && formatUnits(bridgeQuote.minReceived, BRIDGE_DECIMALS)
  const receivedShown = received !== undefined ? tokenAmount(received) : undefined
  const bridgeFee =
    bridgeQuote && fundsAtomic && received
      ? Math.max(0, Number(formatUnits(fundsAtomic, DEFAULT_DECIMALS)) - Number(received))
      : undefined
  const feeFigure = onL1
    ? feeAtomic !== undefined
      ? dollars(feeAtomic)
      : undefined
    : bridgeFee !== undefined
    ? usdFigure(String(bridgeFee))
    : undefined

  // A floor not yet priced counts nothing, so only a known excess shows.
  const problem =
    burnAtomic !== undefined ? withdrawalLimitProblem(burnAtomic, txAmountCap) : undefined
  // Only a known shortfall blocks: a balance still loading reads 0.
  const overspent = exceedsBalance(wallet, burnAtomic)
  const tipInFee = onL1 ? quote.fee?.proverTip ?? 0n : 0n
  const untippedFee = feeAtomic === undefined ? undefined : feeAtomic - tipInFee
  // What the chosen gas adds to the fee; undefined until both quotes answer.
  const gasTopUp =
    quote.fee && gaslessQuote.fee
      ? quote.fee.floorAtomic > gaslessQuote.fee.floorAtomic
        ? quote.fee.floorAtomic - gaslessQuote.fee.floorAtomic
        : 0n
      : undefined
  const minimum = parseUnits("1", DEFAULT_DECIMALS)
  const short =
    onL1 &&
    wallet.live &&
    wallet.main !== null &&
    untippedFee !== undefined &&
    balance - gasAtomic - untippedFee < minimum
      ? fmt(copy.amount.short, {
          what: appliedGas > 0 ? copy.amount.shortGasAndFees : copy.amount.shortFees,
          amount: dollars(gasAtomic + untippedFee),
        })
      : undefined
  // The tip is not in MAX: a maxed amount never moves for it; Faster is refused if it won't fit.
  const max = wallet.main
    ? withdrawalMaxNet({
        spendableAtomic: balance,
        feeAtomic: onL1 ? gasAtomic + learned - tipInFee : 0n,
        decimals: DEFAULT_DECIMALS,
        valuation: NOMINAL_USD_VALUATION,
        txAmountCap,
      })
    : undefined
  const maxAmount =
    max?.status === "available" && max.atomic >= (onL1 ? minimum : 1n)
      ? formatUnits(max.atomic, DEFAULT_DECIMALS)
      : undefined
  if (maxed && maxAmount !== undefined && maxAmount !== amount) setAmount(maxAmount)

  // On Ethereum the tip rides on top of the amount; across a bridge it comes out of it.
  let covers: boolean | undefined
  let tipBlocked: string | undefined
  if (speed.offer && fundsAtomic !== undefined) {
    if (onL1 && feeAtomic !== undefined) {
      const extra = speed.offer.proverTip - tipInFee
      if (balance - gasAtomic - (feeAtomic + extra) < fundsAtomic)
        tipBlocked = BALANCE_TIP_BLOCKED_COPY
      else if (withdrawalLimitProblem(fundsAtomic + gasAtomic + learned + extra, txAmountCap))
        tipBlocked = LIMIT_TIP_BLOCKED_COPY
      covers = !tipBlocked
    } else if (!onL1 && bridgeQuote) {
      covers =
        fundsAtomic > bridgeQuote.withdrawalFee + WITHDRAW_RELAYER_TIP + speed.offer.proverTip
    }
  }
  const speedOutcome = useSpeedOutcome(speed, covers, tipBlocked)
  const { proverTip } = speedOutcome
  // A gas chip fits when the amount, its gas and the fee with the burn's tip fit in the balance.
  const carried = (fundsAtomic ?? 0n) + (untippedFee ?? 0n) + proverTip
  const fits = (dollarsOfGas: number) =>
    carried + parseUnits(String(dollarsOfGas), DEFAULT_DECIMALS) <= balance
  const hasEth = (privacy?.balance ?? 0n) > 0n
  const defaultGas = hasEth ? 0 : [DEFAULT_GAS, 1].find(fits) ?? 0
  if (step === "gas" && gas !== defaultGas && !fits(gas)) setGas(defaultGas)
  // The fee on screen was priced with the tip the burn will carry.
  const priced = onL1
    ? committed !== undefined && quote.fee?.proverTip === proverTip
    : !!bridgeQuote && !bridgeQuoting && bridgeQuote.proverTip === proverTip
  const ethOnContract = contract && coin === "ETH"
  const valid =
    fundsAtomic !== undefined &&
    (onL1 ? parsed >= 1 : fundsAtomic > 0n) &&
    priced &&
    !speed.loading &&
    !problem &&
    !overspent &&
    !short &&
    !ethOnContract &&
    screened.cleared
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)

  const name = chosen?.name
  const short4 = recipient ? shortL1Addr(recipient) : ""
  const who = name ? fmt(copy.amount.who, { name, address: short4 }) : short4
  const fastSpeed = proverTip > 0n || speed.settled
  const eta = speed.offer
    ? fastSpeed
      ? speed.offer.tippedEtaSeconds
      : speed.offer.standardEtaSeconds
    : speed.eta?.standardSeconds
  const arrivesIn = onL1
    ? eta !== undefined
      ? Math.max(1, Math.round(eta / 60))
      : undefined
    : route?.chain.etaMinutes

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
    // The confirm CTA gates on `ready`, so the four context values are present here.
    const deps: WithdrawDeps = {
      wallet: obsidionWallet!,
      account: obsidionAccount!,
      tokenService: tokenService!,
      contractService: contractService!,
      screener: screened.screener,
    }
    const { route } = next
    // A Cash address saves as ether.fi, so the next visit knows it.
    const saveAs = { etherfi: etherfiCash, unsaved: !!chosen?.unsaved }
    const context = route.kind === "bridge" ? "withdraw:bridge-out" : "withdraw:submit"
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    setSigning(false)
    setSigned(false)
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
                fundsDisplay: next.amountDisplay,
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
      if (mined && route.kind !== "bridge") void recordBurnDuration(durationMs)
      fireEvent("withdraw_submitted", {
        duration_ms: mined ? durationMs : undefined,
        amount_bucket: amountBucket(BigInt(record.rawAmount ?? 0), record.tokenDecimals),
      })
      if (route.kind !== "bridge" && !saveAs.unsaved)
        void upsertSavedL1WalletContact({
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
    if (stage && signing) ceremony.current?.abort()
    if (stage === "building") cancelled.current = true
    else if (stage) {
      const store = getOperationStore()
      const live = currentOperation(store.list())
      if (live)
        void store
          .markHandedOff(live.operationId)
          .catch((e: unknown) => console.warn("[withdraw] hand-off not recorded", e))
      outcome.finish()
    }
    left.current = true
    onClose()
  }

  const { showPicker, key, dir } = useFlowSteps({ key: step, depth: history.length, picking })
  const back = () => {
    if (showPicker) return setPicking(false)
    setHistory((h) => h.slice(0, -1))
  }
  const openPicker = () => {
    setOpened((n) => n + 1)
    setPicking(true)
  }
  const choose = (nextChain: number, nextSymbol: string) => {
    setPicking(false)
    setChainId(nextChain)
    setSymbol(nextSymbol as WithdrawalReceiveAsset)
  }
  const card = (label: string, children: ReactNode, backable = true) => (
    <FlowCard label={label} onBack={backable ? back : undefined} onClose={close}>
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
      {short ? (
        <span className="ww-pay__error">{short}</span>
      ) : problem && !overspent ? (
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
      {amountError(amount) && <span className="ww-pay__error">{amountError(amount)}</span>}
      {onL1 && quote.status === "unavailable" && (
        <Warning
          title={
            direct || networkHasSwapStack(config.network)
              ? FEE_UNAVAILABLE_COPY
              : copy.amount.noSwapStack
          }
        />
      )}
      {onL1 && !direct && <SwapGasWarning state={quote} amountAtomic={fundsAtomic} />}
      {ethOnContract && (
        <Warning title={copy.amount.contract.title}>{copy.amount.contract.body}</Warning>
      )}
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
    const result = !reading && !blocked && !failed && privacy
    return card(
      copy.title,
      <>
        <FlowHead title={copy.title} />
        <div className="ww-fund__fields">
          <div className="ww-withdraw__field">
            <span>{copy.address.label}</span>
            <span className={`ww-withdraw__box ${target ? styles.resolved : ""}`}>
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
                  : privacy?.level ?? copy.address.historyChecking}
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
              <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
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
            if (!usingSaved && keep) void saveEtherfiAddress(target, savedEtherfi ?? undefined)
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
      <>
        <FlowHead title={copy.title} subtitle={fmt(copy.amount.subtitle, { name: who })} />
        <TransferWidget
          from={{
            label: copy.amount.fromLabel,
            who: handle ? fmt(copy.amount.handle, { handle }) : copy.amount.balanceLabel,
            testId: "withdraw-from",
            amount: (
              <input
                data-autofocus
                inputMode="decimal"
                placeholder="0"
                aria-label={copy.amount.amount}
                data-testid="withdraw-amount"
                value={amount}
                onChange={(e) => {
                  setMaxed(false)
                  setAmount(decimalInput(e.target.value.trim()))
                }}
              />
            ),
            note: (
              <>
                {fmt(copy.amount.balance, {
                  amount: tokenAmount(formatUnits(balance, DEFAULT_DECIMALS), 2),
                })}
                <button
                  type="button"
                  className="zkm-btn-reset ww-pay__max"
                  disabled={!maxAmount}
                  onClick={() => setMaxed(true)}
                >
                  {copy.amount.max}
                </button>
              </>
            ),
            asset: {
              icon: <CoinIcon token={withdrawalReceiveAsset("DAI")} size={32} />,
              symbol: "DAI",
              chain: ETHEREUM,
            },
          }}
          to={{
            label: copy.amount.toLabel,
            who,
            testId: "withdraw-to",
            approx: true,
            amount: receivedShown ?? "0",
            note:
              feeFigure !== undefined
                ? fmt(copy.amount.fee, { fee: feeFigure })
                : bridgeFailed
                ? copy.amount.quoteFailed
                : fundsAtomic && (bridgeQuoting || quote.status === "loading")
                ? copy.amount.quoting
                : undefined,
            asset: {
              icon: <CoinIcon token={asset} size={32} chain={chainBadge} />,
              symbol: coin,
              chain: network.name,
              onPick: openPicker,
            },
          }}
        />
        <SpeedCards choice={speed} outcome={speedOutcome} />
        {blockers}
        <PrimaryGradientButton
          title={copy.continue}
          testId="withdraw-amount-continue"
          isDisabled={!valid}
          onClick={() => {
            if (!gasStep) return go("review")
            setGas(defaultGas)
            go("gas")
          }}
          className="ww-deposit-sheet__cta"
        />
      </>,
    )

  const gasStepView = () => {
    const label = name ?? short4
    const noEth = privacy?.balance === 0n
    const body = hasEth ? copy.gas.hasEthBody : noEth ? copy.gas.noEthBody : copy.gas.other
    const extraFee =
      gasTopUp === undefined || pricedGas !== appliedGas
        ? copy.gas.quoting
        : fmt(copy.gas.extraFee, { fee: dollars(gasTopUp) })
    const gasFigure = usdFigure(String(gas))
    const lands = {
      received: coin === "DAI" ? tokenAmount(charged ?? "0") : receivedShown ?? "…",
      coin,
    }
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
    const amountFigure = tokenAmount(charged ?? "0", 2)
    const fb = copy.review.feeBreakdown
    let feeRows: FeeRow[] | undefined
    if (onL1 && feeAtomic !== undefined && gasTopUp !== undefined) {
      feeRows = breakdown(fb.withdrawal, feeAtomic, [
        [fb.fast, tipInFee],
        [fb.gas, gasTopUp],
      ])
    } else if (!onL1 && bridgeQuote && fundsAtomic !== undefined) {
      const toDai = (atomic: bigint) =>
        parseUnits(formatUnits(atomic, BRIDGE_DECIMALS), DEFAULT_DECIMALS)
      const landed = toDai(bridgeQuote.minReceived)
      // Only Across's cut is the bridge's own; the escrow tip and swap floor stay in the rest.
      const whole = fundsAtomic > landed ? fundsAtomic - landed : 0n
      feeRows = breakdown(fb.withdrawal, whole, [
        [fb.bridge, toDai(bridgeQuote.acrossFee)],
        [fb.fast, bridgeQuote.proverTip],
      ])
    }
    const total = onL1
      ? fundsAtomic !== undefined && feeAtomic !== undefined
        ? dollars(fundsAtomic + gasAtomic + feeAtomic)
        : "$--"
      : usdFigure(charged ?? "0")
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
            <>
              <img src={asset.icon} alt="" width={16} height={16} />
              {fmt(copy.review.pair, { coin, network: network.name })}
            </>
          }
          send={
            onL1 && coin === "DAI"
              ? fmt(copy.review.send, { amount: amountFigure })
              : fmt(copy.review.sendSwap, {
                  amount: amountFigure,
                  received: receivedShown ?? "…",
                  coin,
                })
          }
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
          fee={feeFigure ?? "$--"}
          feeInfo={
            feeRows && feeFigure !== undefined && <FeeInfoButton rows={feeRows} total={feeFigure} />
          }
          total={total}
          network={
            <span className={styles.route}>
              <span>
                {onL1 ? copy.review.network : fmt(copy.review.route, { network: network.name })}
              </span>
              {arrivesIn !== undefined && (
                <small>{fmt(copy.review.arrives, { minutes: arrivesIn })}</small>
              )}
            </span>
          }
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

  const picker = () =>
    card(
      copy.picker.title,
      <>
        <FlowHead title={copy.picker.title} />
        <NetworkCoinPicker
          key={opened}
          networks={networks}
          coinsOn={coinsOn}
          current={{ chainId: network.chainId, symbol: coin }}
          keepsCoin
          onPick={choose}
          testIdPrefix="withdraw"
        />
      </>,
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
      const amountFigure = tokenAmount(p.amountDisplay, 2)
      // DAI shows the typed amount; a gas share's swap leaves it a fraction of a cent off.
      const received =
        p.route.kind !== "bridge" && p.coin === "DAI"
          ? amountFigure
          : tokenAmount(p.receivedDisplay)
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

    let title: string = copy.status.withdrawing
    // From the burn's start until the prompt is answered: the build is brief and the prompt follows.
    const prompted = (stage === "building" || stage === "proving") && (signing || !signed)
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
    return card(
      copy.status.label,
      <>
        <StatusHead
          icon={<Spinner size={44} />}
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
      </>,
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
      className={[flowStyles.card, dir].join(" ")}
      onAnimationEnd={settleStep}
    >
      <Fragment key={key}>{showPicker ? picker() : own()}</Fragment>
    </ModalSteps>
  )
}
