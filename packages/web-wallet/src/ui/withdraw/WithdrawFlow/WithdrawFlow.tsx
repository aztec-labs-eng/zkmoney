import { Fragment, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import type { ReactNode } from "react"
import { formatUnits, getAddress, isAddress } from "viem"
import type { Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import { stablecoinSwapsOffered } from "@obsidion/sdk"
import {
  NO_SERVICE,
  UNREAD,
  serviceStatus,
  isEtherfiCash,
  type EtherfiAddressVerdict,
} from "@obsidion/front-core"
import { useEnsAddress, useLookup, useStore } from "@obsidion/front-core/react"
import {
  Card,
  GradientText,
  Icon,
  NumberedStepRow,
  PrimaryGradientButton,
  RowChevron,
  Spinner,
} from "@obsidion/web-ds"
import { useAnalytics } from "../../../lib/analytics"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { useSession } from "../../../session/session"
import { l1Links } from "../../parts/detailRows"
import { AddressLink } from "../../parts/AddressLink/AddressLink"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import type { WithdrawStart } from "@obsidion/wallet-features/flows/withdraw/withdrawStart"
import { Blockie, L1AddressText } from "../../parts/L1AddressText"
import { FlowCard, FlowHead } from "../../parts/flow/FlowCard/FlowCard"
import flowStyles from "../../parts/flow/flow.module.css"
import { NetworkCoinPicker } from "../../parts/flow/NetworkCoinPicker/NetworkCoinPicker"
import type { Coin, PickerNetwork } from "../../parts/flow/NetworkCoinPicker/NetworkCoinPicker"
import { settleStep, useFlowSteps } from "../../parts/flow/useFlowSteps"
import {
  amountError,
  floorAtomic,
  floorTo,
  shortL1Addr,
  tokenAmount,
  usdFigure,
} from "../../parts/format"
import { coinFigure, displayDecimals } from "@obsidion/wallet-features/format"
import { bridgeTokenLabel } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { LocalPasskeyHint } from "../../identity/LocalPasskeyHint/LocalPasskeyHint"
import { ChainIcon } from "../../parts/ChainIcon/ChainIcon"
import {
  RING_TOKEN_SIZE,
  RingStage,
  ringStageSheet,
  type RingPhase,
  type RingStageBlock,
} from "../../parts/flow/RingStage/RingStage"
import { ModalSteps } from "../../parts/Modal"
import { Hops, MoveReview } from "../../parts/MoveReview/MoveReview"
import { useProvingOutcome } from "../../parts/hooks"
import { DepositFact } from "../../parts/DepositFact"
import { ScreeningBlockedReport, ScreeningNotice, useScreenedAddress } from "../../parts/screening"
import { Warning } from "../../parts/Warning"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { useL1Wallet } from "../../../session/useL1Wallet"
import { ChangeWalletPicker } from "../../deposit/ChangeWalletPicker/ChangeWalletPicker"
import walletCopy from "@obsidion/wallet-features/deposit/ChangeWalletPicker/ChangeWalletPicker.copy"
import sendCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import { WalletPill } from "../../parts/flow/WalletPill/WalletPill"
import { AmountStep } from "../../parts/flow/AmountStep/AmountStep"
import amountCopy from "../../parts/flow/AmountStep/AmountStep.copy"
import loopRightIcon from "../../../assets/deposit/loop-right-line.svg"
import { LimitNotice } from "../../limits/publicLimit"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import type { OperationHandOffHandle } from "../../operations/OperationHandOff/OperationHandOff"
import { useTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import {
  bridgeAsk,
  GAS_CHIPS,
  selectWithdrawQuote,
  withdrawAsks,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import type {
  WithdrawContext,
  WithdrawStep,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import {
  acrossFeeInDai,
  bridgeOutDecimals,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import type { BridgeOutChain } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { verdictFromFacts } from "@obsidion/wallet-features/addressFacts"
import { useAddressFacts } from "@obsidion/wallet-features/flows/useAddressFacts"
import {
  ETHERFI_RECEIVE_ASSETS,
  etherfiRoutes,
  ETHERFI_SHARE_ADDRESS_URL,
} from "@obsidion/wallet-features/withdraw/etherfi"
import { useSavedEtherfiAddress } from "@obsidion/wallet-features/flows/withdraw/useEtherfi"
import { knownDestination } from "@obsidion/wallet-features/withdraw/knownDestinations"
import { ETHERFI_CONTACT_NAME } from "@obsidion/front-core"
import etherfiCopy from "@obsidion/wallet-features/withdraw/etherfi.copy"
import { useEtherfiAddressVerdict } from "@obsidion/wallet-features/flows/useEtherfiAddressVerdict"
import { networkHasSwapStack } from "@obsidion/front-core"
import {
  useFreshAddressAvailable,
  useEthPayoutAvailable,
} from "@obsidion/wallet-features/flows/withdraw/useSwapAvailability"
import { PrivacyRingIcon } from "../../parts/PrivacyBadge/PrivacyBadge"
import privacyCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import type { PrivacyRing } from "@obsidion/wallet-features/privacyRing"
import { FASTER_BLOCKED_COPY } from "../speedChoice"
import type {
  SpeedChoice,
  SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import { useFasterWithdrawal } from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
import { useWithdrawals } from "@obsidion/wallet-features/flows/withdraw/useWithdrawals"
import { ratePrivacy } from "@obsidion/wallet-features/walletPrivacy"
import { etaLabel } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"
import { useSwapSimulation } from "../withdrawQuote"
import quoteCopy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import { mainTransferAsset, receiveAssetIcon } from "../withdrawAssetIcons/withdrawAssetIcons"
import {
  WITHDRAWAL_RECEIVE_ASSETS,
  type WithdrawalReceiveAsset,
} from "@obsidion/wallet-features/withdraw/withdrawAssets"
import { useOxideTuple } from "@obsidion/wallet-features/flows/withdraw/useOxideTuple"
import { breakdown, FeeInfoButton } from "../../parts/FeeBreakdown/FeeBreakdown"
import type { FeeRow } from "../../parts/FeeBreakdown/FeeBreakdown"
import {
  addressName,
  asksName,
  connectedRecipient,
  walletPillName,
} from "@obsidion/wallet-features/flows/withdraw/walletRecipient"
import {
  openWithdrawFlow,
  withdrawFlowDeps,
  withdrawInitial,
} from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import type { WithdrawInputs } from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import { RecipientCoinBalance } from "../RecipientCoinBalance/RecipientCoinBalance"
import { SpeedCards } from "./SpeedCards/SpeedCards"
import { selectFeeNote } from "@obsidion/wallet-features/fees/feeNote"
import { InvestAmount, InvestAssetSteps } from "./InvestAssetSteps/InvestAssetSteps"
import { useInvestLines } from "@obsidion/wallet-features/flows/withdraw/useInvestLines"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import {
  selectInvestDestinations,
  selectInvestSources,
  selectWithdrawSource,
  withdrawSourceDestination,
} from "@obsidion/wallet-features/flows/withdraw/withdrawSource"
import { assetFigure } from "@obsidion/wallet-features/format"
import { useInvestWithdraw } from "../useInvestWithdraw"
import type { TransferAsset } from "../../parts/TransferWidget/TransferWidget"
import copy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import brandCopy from "../../parts/brand/brand.copy"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import balanceCopy from "../../parts/balance.copy"
import styles from "./WithdrawFlow.module.css"
import {
  lastWithdrawNetwork,
  rememberWithdrawNetwork,
} from "../../../platform/storage/lastDepositNetwork"
import { useToWallet } from "../../operations/OperationHandOff/useToWallet"
import { usdFigureGrouped } from "@obsidion/wallet-features/limits/publicLimitWords"
import { isEtherfiContact, type SavedL1Wallet } from "@obsidion/front-core"
import { AcrossTerms } from "../../parts/AcrossTerms/AcrossTerms"
import { useAcrossTerms } from "@obsidion/wallet-features/flows/useAcrossTerms"

/** A token amount floored to its coin's display decimals, grouped. */
const shownAmount = (atomic: bigint, decimals: number, symbol: string) => {
  const places = displayDecimals(symbol)
  return tokenAmount(floorTo(atomic, decimals, places), places)
}

/** How long the address reads and the screening may run before they count as unanswered. */
const READ_WAIT_MS = 5_000

const dollars = (atomic?: bigint) =>
  atomic === undefined ? copy.unpriced : usdFigure(formatUnits(atomic, DEFAULT_DECIMALS))

const SEGMENTS = ["activity", "linked", "identity"] as const

/** One phrase per segment that answered, as a sentence. */
function privacySummary(ring: PrivacyRing): string | undefined {
  const [first, second, third] = SEGMENTS.filter((s) => ring[s] !== "unknown").map((s, i) => {
    const pair = i === 0 ? copy.privacy.lead[s] : copy.privacy[s]
    return ring[s] === "clear" ? pair.clear : pair.weak
  })
  const { summary } = copy.privacy
  if (third !== undefined) return fmt(summary.three, { first: first!, second: second!, third })
  if (second !== undefined) return fmt(summary.two, { first: first!, second })
  return first !== undefined ? fmt(summary.one, { first }) : undefined
}

const ETHERFI_TONE: Record<
  Exclude<EtherfiAddressVerdict["kind"], "idle" | "checking">,
  "success" | "warning" | "error"
> = { confirmed: "success", account: "warning", rejected: "error", unknown: "warning" }

const UNRATED: PrivacyRing = { linked: "unknown", activity: "unknown", identity: "unknown" }
const CLEAR: PrivacyRing = { linked: "clear", activity: "clear", identity: "clear" }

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

/** The status step's phases: the burn (passkey, then proof), the release, then the outcome. */
type WithdrawView = "burning" | "releasing" | "done" | "failed"

const RING_PHASE: Record<WithdrawView, RingPhase> = {
  burning: "bridging",
  releasing: "arriving",
  done: "arrived",
  failed: "failed",
}

/** The From picker's row for Wallet's balance; an investing asset's row is its id. */
const WALLET_SOURCE = "wallet"

/** How deep each step of an investing asset's withdrawal sits past the amount. */
const INVEST_DEPTH = { form: 0, review: 1, working: 2 } as const

const same = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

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
  start,
}: {
  entry: WithdrawFlowEntry
  /** The bridge chains, in profile order. */
  routes: readonly BridgeOutChain[]
  l1ChainId: number
  onClose: () => void
  /** Where it opens, in place of its first step. */
  start?: WithdrawStart
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const { page } = session
  const acrossTerms = useAcrossTerms(session)
  const { config, demo } = page
  const { l1AddressUrl, recipientUrl } = l1Links({ config, demo })
  const statuses = [
    useStore(session.wallet, serviceStatus),
    useStore(session.account ?? NO_SERVICE, serviceStatus),
    useStore(session.token ?? NO_SERVICE, serviceStatus),
    useStore(session.contractService, serviceStatus),
  ]
  const wallet = useStore(session.balances.view)
  const txAmountCap = useTxAmountCap(session)
  const saved = useSavedL1Wallets(Infinity)
  const swapReady = useEthPayoutAvailable(session) === true
  const gasReady = useFreshAddressAvailable(session) === true
  const tuple = useOxideTuple(session)
  const stablecoinSwaps = !!tuple && stablecoinSwapsOffered(tuple)
  const identity = useStore(session.identity).value
  const handle = identity?.handle
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const busy = useUserFlowActive(session)
  const busyLabel = busyLabelOf(useCurrentOperation(session))
  const { records } = useWithdrawals(session)
  const outcome = useProvingOutcome("withdraw")
  const toWallet = useToWallet()
  const handOff = useRef<OperationHandOffHandle>(null)

  // Filled in below, once this render has read its quotes.
  let inputs: WithdrawInputs | undefined
  const flow = useScreenFlow(
    () => inputs!,
    (latest) => {
      // Ethereum, or the network last picked here while a route still reaches it.
      const last = lastWithdrawNetwork(session.device.get().lastWithdrawNetwork)
      const remembered =
        last === l1ChainId || routes.some((r) => r.chain.chainId === last) ? last : undefined
      const initial = withdrawInitial(
        { ...entry, startChainId: entry.startChainId ?? remembered },
        l1ChainId,
        start,
      )
      const deps = withdrawFlowDeps(session, initial, start?.signing)
      return openWithdrawFlow(deps, () => latest()())
    },
  )
  const s = useStore(flow.state)

  const opensAtAmount = !!entry.atAmount && !!entry.recipient
  const [picking, setPicking] = useState(!!start?.picker || (opensAtAmount && !!entry.pick))
  const [walletPicking, setWalletPicking] = useState(false)
  const [networkPicked, setNetworkPicked] = useState(!!start?.chainId)
  // The overlay last opened, still shown while it slides out.
  const [overlay, setOverlay] = useState<"network" | "wallet">("network")
  // Each opening remounts the picker, which starts it again from the current pick.
  const [opened, setOpened] = useState(0)
  const [query, setQuery] = useState<string>(start?.query ?? entry.recipient ?? "")
  const [typedName, setTypedName] = useState(start?.name ?? entry.name ?? "")
  // The investing asset picked as From, and whether the From picker is open.
  const [picked, setPicked] = useState<string>()
  // The network and token picked for the investing asset to land as.
  const [investChain, setInvestChain] = useState<number>()
  const [investToken, setInvestToken] = useState<string>()
  const [sourceOpen, setSourceOpen] = useState(false)
  // The address an ether.fi verdict named the empty field for; a cleared field stays cleared.
  const [namedFor, setNamedFor] = useState<Address | null>(null)

  const first: WithdrawStep = entry.start ?? "address"
  const step = s.history.at(-1) ?? first
  const onEtherfi = step === "etherfi"
  const choosingAddress = step === "address" || onEtherfi

  const savedEtherfi = useSavedEtherfiAddress(session)
  // Typing a new ether.fi address over the saved one.
  const [replacing, setReplacing] = useState(false)
  const [keep, setKeep] = useState(true)
  const usingSaved = onEtherfi && !!savedEtherfi && !replacing
  useOpened(
    () => onEtherfi && analytics.fireEvent("withdraw_opened", { method: "etherfi", asset: "main" }),
  )

  // The address and ether.fi steps read the field; later steps read the chosen address.
  const search = query.trim()
  const ens = useEnsAddress(search, page.ensAddress)
  const raw = usingSaved ? savedEtherfi : onEtherfi ? search : ens.name ? ens.address ?? "" : search
  const target = raw && isAddress(raw) ? getAddress(raw) : null
  const { chosen } = s
  const recipient = choosingAddress ? target : chosen?.recipient ?? null
  const match = saved.find((w) => same(w.address, recipient))
  const etherfiContact =
    (!!entry.etherfi && same(entry.recipient, recipient)) ||
    (!!chosen?.etherfi && same(chosen.recipient, recipient)) ||
    (!!match && isEtherfiContact(match.entry))
  const typed = asksName(search, target, !!match)
  const fieldName = addressName(typed, typedName, match?.name, ens.name)

  // A bridge-out's recipient is screened on the chain it lands on.
  const screened = useScreenedAddress(recipient, {
    chainId: s.route.chainId === l1ChainId ? undefined : s.route.chainId,
    debounceMs: 300,
    waitMs: READ_WAIT_MS,
  })
  const factsRead = useAddressFacts(session, recipient, READ_WAIT_MS)
  const read = factsRead
  const facts = read.kind === "read" ? read.facts : undefined
  const freshRead =
    read.kind === "read"
      ? verdictFromFacts(read.facts)
      : read.kind === "timeout"
      ? "unknown"
      : read.kind
  // The ether.fi step asks ether.fi even about a saved Cash address. A donation stays DAI on
  // Ethereum, so it asks nothing.
  const etherfiCheck = useEtherfiAddressVerdict(
    session,
    s.donation || (etherfiContact && !onEtherfi) ? null : recipient,
    READ_WAIT_MS,
  )
  const etherfiRead = etherfiCheck.kind
  const privacy = facts && ratePrivacy(facts, etherfiContact)
  const etherfiCash = !s.donation && (etherfiContact || isEtherfiCash(etherfiRead))
  const investLines = useInvestLines(session)
  const payee = { donation: !!s.donation, etherfiCash }
  const investSources = selectInvestSources(investLines, payee)
  const source = selectWithdrawSource(investLines, picked, payee)
  const investLine = source.kind === "invest" ? source.line : undefined
  const locked = withdrawSourceDestination(source, l1ChainId)
  const investShown = !!locked && step === "amount"
  const investDestinations = selectInvestDestinations(page.config, {
    chainId: l1ChainId,
    name: chainsCopy.ethereum,
  })
  // The network an investing asset lands on: the one picked for it, else Ethereum.
  const investTo =
    investDestinations.find((d) => d.chainId === investChain) ?? investDestinations[0]!
  // The token picked there, else the network's first.
  const investCoin = investTo.tokens.find((t) => t === investToken) ?? investTo.tokens[0]!
  // Read only while the investing asset's steps show; another asset, or none, starts an empty form.
  const investWithdrawal = useInvestWithdraw({
    line: investShown ? investLine : undefined,
    address: investShown ? recipient ?? "" : "",
    chainId: investTo.chainId,
    token: investCoin,
    onClose,
  })
  if (
    step === "address" &&
    etherfiCash &&
    recipient &&
    typedName === "" &&
    namedFor !== recipient
  ) {
    setNamedFor(recipient)
    setTypedName(ETHERFI_CONTACT_NAME)
  }
  const contract = freshRead === "contract"
  const screenAnswer = screened.verdict?.status ?? "screening"
  const screenStatus = screenAnswer === "screening" && screened.late ? "timeout" : screenAnswer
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
    if (readFailed) factsRead.retry()
    if (etherfiRead === "unknown") etherfiCheck.retry()
    if (screenFailed) screened.rescreen()
  }

  const connected = l1.account
  const faster = useFasterWithdrawal(session, { active: !choosingAddress })

  // Cash credits only its own assets, from its top-up chains.
  const ethCoins: readonly WithdrawalReceiveAsset[] = etherfiCash
    ? ETHERFI_RECEIVE_ASSETS
    : WITHDRAWAL_RECEIVE_ASSETS.map((a) => a.id).filter((id) =>
        id === "DAI" ? true : id === "ETH" ? swapReady : stablecoinSwaps,
      )
  const ctx: WithdrawContext = {
    l1ChainId,
    l1Name: chainsCopy.ethereum,
    routes: etherfiCash ? etherfiRoutes(routes) : routes,
    ethCoins,
    // An address with code can refuse the gas share, so a failed code read offers none.
    gasOffered: gasReady && !etherfiCash && facts?.code === false && !s.donation,
    contract,
    hasEth: (privacy?.balance ?? 0n) > 0n,
    fresh: freshRead === "fresh",
    cleared: screened.cleared,
    offer: faster.offer,
    eta: faster.eta,
    speedLoading: faster.loading,
  }
  const balance = { wallet, txAmountCap }
  const asks = withdrawAsks(s, ctx, balance)
  const quoteArgs = { recipient: recipient ?? undefined, network: config.network }
  const quote = useSwapSimulation({ ...asks.swapAsk, ...quoteArgs, quotes: flow.swapQuote })
  const gaslessSimulated = useSwapSimulation({ ...asks.gaslessAsk, ...quoteArgs })
  const gaslessQuote = asks.gaslessLive ? gaslessSimulated : quote
  const ask = bridgeAsk(asks, asks.onL1 ? undefined : quote.fee?.floorAtomic)
  const { provider, l2Token, chainId: askChain, token: askToken } = ask ?? {}
  const { amount: askAmount, proverTip: askTip } = ask ?? {}
  const heldAsk = useMemo(
    () =>
      provider && l2Token && askChain !== undefined && askToken && askAmount !== undefined
        ? askTip === undefined
          ? undefined
          : {
              provider,
              l2Token,
              chainId: askChain,
              token: askToken,
              amount: askAmount,
              proverTip: askTip,
            }
        : undefined,
    [provider, l2Token, askChain, askToken, askAmount, askTip],
  )
  const bridgeLookup = useLookup(heldAsk, flow.bridgeQuote, { delayMs: 400 })
  // The review keeps its bridge quote current.
  useStore(step === "review" && heldAsk ? flow.bridgeReview(heldAsk) : UNREAD)
  const quotes = { ...ctx, swap: quote, gasless: gaslessSimulated, bridge: bridgeLookup }
  const v = selectWithdrawQuote(s, quotes, balance)
  const { onL1, coin, fundsAtomic, receivedAtomic, toDecimals } = v
  const coinLogo = { icon: receiveAssetIcon(coin) }
  const coinLabel = bridgeTokenLabel(page.config, "out", v.chainId, coin)

  const networks: PickerNetwork[] = [
    { chainId: l1ChainId, name: chainsCopy.ethereum },
    ...ctx.routes.map(({ chain }) => ({ chainId: chain.chainId, name: chain.name })),
  ]
  const coinsOn = (id: number): Coin[] =>
    v.offered(id).map((symbol) => ({
      symbol,
      label: bridgeTokenLabel(page.config, "out", id, symbol),
      name: tokenName(symbol),
      icon: <CoinIcon token={{ icon: receiveAssetIcon(symbol) }} size={40} />,
      // Only the connected wallet's balances: a typed or saved address is not read.
      trailing: recipient && same(recipient, connected) && (
        <RecipientCoinBalance
          recipient={recipient}
          chainId={id}
          symbol={symbol}
          l1ChainId={l1ChainId}
          routes={ctx.routes}
        />
      ),
    }))
  const network = networks.find((n) => n.chainId === v.chainId) ?? networks[0]!
  const coinBadge = { id: network.chainId, name: network.name }

  inputs = {
    view: v,
    quotes,
    balance,
    screener: screened.screener,
    network: network.name,
    etherfiCash,
    saved,
    outcome,
    handOff,
    onClose,
    toWallet,
  }

  const speedChoice: SpeedChoice = {
    offer: faster.offer,
    eta: faster.eta,
    loading: faster.loading,
    // A blocked Faster falls back to Standard.
    speed: v.blocked ? "standard" : v.speed,
    setSpeed: flow.speed,
    settled: v.settled,
    held: false,
    pricedTip: v.pricedTip,
  }
  const speedOutcome: SpeedOutcome = {
    blocked: v.blocked ? FASTER_BLOCKED_COPY : undefined,
    proverTip: v.proverTip,
  }
  const ready = statuses.every((status) => status === "ready")
  const typedText = s.amount.maxed ? "" : s.amount.text
  const typedError = amountError(typedText, v.typedDecimals)
  const hasAmount = s.amount.maxed ? v.canMax : !!v.typedAtomic
  const feeFigure = v.feeAtomic !== undefined ? dollars(v.feeAtomic) : undefined
  const wholeFigure = v.wholeAtomic !== undefined ? dollars(v.wholeAtomic) : undefined
  const receivedShown =
    receivedAtomic !== undefined ? shownAmount(receivedAtomic, toDecimals, coin) : undefined
  const maxAmount = v.canMax ? formatUnits(v.maxAtomic!, DEFAULT_DECIMALS) : undefined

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

  // Switching From keeps the amount step in place; only an asset's review and burn are steps of
  // their own.
  const { showPicker, key, dir } = useFlowSteps({
    key:
      investShown && investWithdrawal.phase !== "form" ? `invest-${investWithdrawal.phase}` : step,
    depth: s.history.length + (investShown ? INVEST_DEPTH[investWithdrawal.phase] : 0),
    picking: picking || walletPicking,
  })
  const back = () => {
    if (showPicker) {
      setPicking(false)
      return setWalletPicking(false)
    }
    flow.back()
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
  /** The connected wallet as the recipient opens on the wallet's network, until one is picked here. */
  const toWalletNetwork = (next: string) => {
    const chain = l1.chainId
    if (networkPicked || !connected || !same(next, connected) || chain == null) return
    if (chain !== l1ChainId && !ctx.routes.some((r) => r.chain.chainId === chain)) return
    flow.route(chain, s.route.coin)
  }
  /** A saved wallet is only an address to pay: it becomes the recipient at once, as on the landing. */
  const pickSaved = (picked: SavedL1Wallet) => {
    flow.pickSaved(picked, isEtherfiContact(picked.entry))
    toWalletNetwork(picked.address)
    setWalletPicking(false)
  }
  const choose = (nextChain: number, nextSymbol: string) => {
    setPicking(false)
    setNetworkPicked(true)
    rememberWithdrawNetwork(session.database, nextChain)
    flow.route(nextChain, nextSymbol as WithdrawalReceiveAsset)
  }
  const card = (label: string, children: ReactNode, backable = true, className?: string) => (
    <FlowCard
      label={label}
      onBack={backable ? back : undefined}
      onClose={flow.close}
      className={className}
    >
      {children}
    </FlowCard>
  )
  const type = (value: string) => {
    setQuery(value)
    setTypedName("")
  }
  const paste = () =>
    void bestEffort(
      "unknown",
      navigator.clipboard.readText().then((text) => type(text.trim())),
    )
  const connectWallet = () =>
    void flow.connectWallet().then((connectedWallet) => {
      if (!connectedWallet) return
      type(connectedWallet.account)
      setTypedName(connectedWallet.walletName ?? "")
    })

  // On the gas and review steps the no-gas quote is read apart, and either can fail.
  const quoteFailed =
    onL1 && (quote.status === "unavailable" || gaslessQuote.status === "unavailable")
  const blockers = (
    <>
      {v.problem && !v.overspent ? (
        <LimitNotice
          operation="withdrawal"
          problem={v.problem}
          maximum={
            maxAmount && v.max?.status === "available" && v.max.bound !== "protocol-ceiling"
              ? usdFigureGrouped(maxAmount)
              : undefined
          }
          onUseMaximum={maxAmount ? flow.max : undefined}
        />
      ) : (
        v.overspent && <span className="ww-pay__error">{copy.amount.overspent}</span>
      )}
      {typedError && <span className="ww-pay__error">{typedError}</span>}
      {quoteFailed && (
        <Warning
          title={
            v.direct || networkHasSwapStack(config.network)
              ? quoteCopy.feeUnavailable
              : copy.amount.noSwapStack
          }
        />
      )}
      {/* A saved contract is one the user already knows: its card opens on tap. */}
      {v.ethOnContract && (
        <Warning title={copy.amount.contract.title} expanded={!match}>
          {copy.amount.contract.body}
        </Warning>
      )}
      {/* ether.fi Cash takes funds at its address on its top-up chains; ETH's own card explains. */}
      {v.onContract && !v.ethOnContract && !etherfiCash && (
        <Warning title={copy.amount.contractRisk.title} expanded={!match}>
          {fmt(copy.amount.contractRisk.body, { token: coinLabel, network: network.name })}
        </Warning>
      )}
      {/* Past the amount step a typed From cannot move; a typed To re-solves From instead. */}
      {v.belowFee && s.amount.side === "from" && step !== "amount" && (
        <Warning title={copy.amount.feeMoved} />
      )}
      {screened.verdict &&
        (screened.verdict.status === "blocked" || screened.verdict.status === "error") && (
          <ScreeningNotice
            flow="withdraw"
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
    const answered = !!target && !reading && !blocked && !failed
    // A known destination is named in place of the rating.
    const known = answered ? knownDestination({ etherfi: etherfiCash }) : undefined
    const knownCopy = known && copy.address.known[known]
    // Only a high rating or a known destination tints the field.
    const high = answered && (!!known || privacy?.level === "High")
    const result = answered && !known && privacy
    return card(
      copy.title,
      <>
        <FlowHead title={copy.title} />
        <div className="ww-fund__fields">
          <div className="ww-withdraw__field">
            <span>{copy.address.label}</span>
            <span className={`ww-withdraw__box zkm-field-focus ${high ? styles.resolved : ""}`}>
              {target && !ens.name ? (
                <AddressParts address={target} />
              ) : (
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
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
                reading
                  ? undefined
                  : blocked
                  ? "blocked"
                  : failed
                  ? "error"
                  : known
                  ? "High"
                  : privacy?.level
              }
            >
              <span className={styles.privacyHead}>
                <span className={styles.privacyIcon}>
                  {reading || (!blocked && !failed && !known && !privacy) ? (
                    <Spinner size={16} />
                  ) : blocked || failed ? (
                    <Icon name="alert-triangle" size={18} color="currentColor" />
                  ) : (
                    <PrivacyRingIcon ring={known ? CLEAR : privacy?.ring ?? UNRATED} />
                  )}
                </span>
                {reading
                  ? copy.address.historyChecking
                  : blocked
                  ? screened.verdict?.reason?.message ?? copy.address.screening.blocked
                  : failed
                  ? copy.address.screening.unreachable
                  : knownCopy
                  ? knownCopy.title
                  : privacy
                  ? privacyCopy.meter[privacy.level]
                  : copy.address.historyChecking}
              </span>
              {!reading && blocked && screened.verdict && (
                <ScreeningBlockedReport address={screened.verdict.address} flow="withdraw" />
              )}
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
              {knownCopy && <p>{knownCopy.body}</p>}
              {result && summary && <p>{summary}</p>}
              {result && explorer && (
                <p>
                  {copy.address.etherscan}{" "}
                  <a href={explorer} target="_blank" rel="noreferrer">
                    {copy.address.openEtherscan} <Icon name="arrow-square-out" size={12} />
                  </a>
                </p>
              )}
            </div>
          )}
          {typed && (
            <div className="ww-withdraw__field">
              <span>{copy.address.name}</span>
              <label className="ww-withdraw__box zkm-field-focus">
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="words"
                  spellCheck={false}
                  aria-label={copy.address.name}
                  placeholder={copy.address.namePlaceholder}
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>
        <PrimaryGradientButton
          title={copy.continue}
          testId="withdraw-address-continue"
          isDisabled={!target || reading || !screened.cleared}
          onClick={() => {
            if (!target) return
            flow.choose({ recipient: target, name: fieldName }, "amount")
            toWalletNetwork(target)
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
              className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-connect-wallet"
              onClick={() => {
                if (!connected) return connectWallet()
                type(connected)
                setTypedName(l1.walletName ?? "")
              }}
            >
              <span className="ww-deposit__connect-icon">
                <Icon name="plugs-connected" size={20} color="var(--ink)" />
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
        <FlowHead title={ec.title} subtitle={fmt(ec.subtitle, { assets: etherfiCopy.assets })} />
        <div className="ww-fund__fields">
          {savedEtherfi === undefined ? null : usingSaved ? (
            <Card>
              <div className="ww-withdraw__saved">
                <div className="ww-deposit__actions" style={{ borderRadius: 8 }}>
                  <span
                    className="zkm-btn-reset ww-deposit__connect ww-paymethod"
                    style={{ flex: 1, paddingBlock: 12, background: "none" }}
                  >
                    <Blockie address={savedEtherfi} size={40} />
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
                <Icon name="arrow-square-out" size={16} color="var(--text-secondary)" />
              </a>
              <div className="ww-withdraw__field">
                <span>{ec.field}</span>
                <span
                  className={`ww-withdraw__box zkm-field-focus ${target ? styles.resolved : ""}`}
                >
                  {target ? (
                    <AddressParts address={target} />
                  ) : (
                    <input
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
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
              flow="withdraw"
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
          onClick={() =>
            target &&
            flow.chooseEtherfi(target, {
              save: !usingSaved && keep,
              unsaved: !usingSaved && !keep,
              previous: savedEtherfi ?? undefined,
            })
          }
          className="ww-deposit-sheet__cta"
        />
      </>,
      false,
    )
  }

  const sourceSymbol = (id: string) => assetSymbol(config.investCopy, id)
  /** Whose balance From is, whichever account it draws on. */
  const fromWho = handle ? fmt(copy.amount.handle, { handle }) : copy.amount.balanceLabel
  /** The From chip: Wallet's DAI or the picked asset, with the picker while an asset is held. */
  const fromAsset = (): TransferAsset => {
    const base: TransferAsset =
      investLine && locked
        ? {
            icon: (
              <CoinIcon token={{ icon: receiveAssetIcon(locked.coin) }} size={32} badge="brand" />
            ),
            symbol: sourceSymbol(investLine.asset.id),
            detail: copy.source.invest,
          }
        : mainTransferAsset()
    if (investSources.length === 0 && !investLine) return base
    const pick = (id: string) => {
      setSourceOpen(false)
      setPicked(id === WALLET_SOURCE ? undefined : id)
    }
    return {
      ...base,
      testId: "withdraw-source",
      onPick: () => setSourceOpen((open) => !open),
      onDismiss: () => setSourceOpen(false),
      menu: sourceOpen
        ? {
            label: copy.source.menu,
            selected: investLine?.asset.id ?? WALLET_SOURCE,
            onPick: pick,
            focusSearch: false,
            items: [
              {
                id: WALLET_SOURCE,
                icon: (
                  <CoinIcon token={{ icon: receiveAssetIcon("DAI") }} size={32} badge="brand" />
                ),
                title: copy.source.wallet,
                detail: coinFigure(
                  floorAtomic(v.balanceAtomic, DEFAULT_DECIMALS, displayDecimals("DAI")),
                  DEFAULT_DECIMALS,
                  "DAI",
                ),
                testId: "withdraw-source-wallet",
              },
              ...investSources.map((line) => {
                const symbol = sourceSymbol(line.asset.id)
                const leaves = line.exit.coin
                return {
                  id: line.asset.id,
                  icon: (
                    <CoinIcon token={{ icon: receiveAssetIcon(leaves) }} size={32} badge="brand" />
                  ),
                  title: copy.source.invest,
                  tag: symbol,
                  detail: assetFigure(line.units, line.asset.decimals, symbol),
                  testId: `withdraw-source-${line.asset.id}`,
                }
              }),
            ],
          }
        : undefined,
    }
  }

  const investStep = () => {
    const bridgeSeconds = (investTo.etaMinutes ?? 0) * 60
    const steps = {
      coin: investCoin,
      // Only Wallet's standard ETA: its offer and tip are DAI's. Another network adds the bridge's.
      standardEta: faster.eta && {
        standardSeconds: faster.eta.standardSeconds + bridgeSeconds,
      },
      withdrawal: investWithdrawal,
      from: fromAsset(),
      fromWho,
      to: { who, name: name ?? short4, address: recipient ?? "" },
      pill: walletId,
      network: { chainId: investTo.chainId, name: investTo.name },
      onPickNetwork: investDestinations.length > 1 ? openPicker : undefined,
      onPickWho: walletId ? openWalletPicker : undefined,
    }
    // The amount takes Wallet's amount card, so switching From updates the step in place.
    if (investWithdrawal.phase === "form")
      return card(copy.title, <InvestAmount {...steps} />, s.history.length > 1, styles.amountStep)
    return (
      <InvestAssetSteps
        {...steps}
        onBack={s.history.length > 1 ? back : undefined}
        onClose={flow.close}
        className={styles.amountStep}
      />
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
          who: fromWho,
          testId: "withdraw-from",
          inputTestId: "withdraw-amount",
          ariaLabel: copy.amount.amount,
          value:
            s.amount.side === "from"
              ? s.amount.maxed && v.maxAtomic !== undefined
                ? floorTo(v.maxAtomic, DEFAULT_DECIMALS, displayDecimals("DAI"))
                : s.amount.text
              : fundsAtomic !== undefined
              ? floorTo(fundsAtomic, DEFAULT_DECIMALS, displayDecimals("DAI"))
              : "",
          onChange: (next) => flow.typed(next, "from"),
          balance: {
            figure: coinFigure(
              floorAtomic(v.balanceAtomic, DEFAULT_DECIMALS, displayDecimals("DAI")),
              DEFAULT_DECIMALS,
              "DAI",
            ),
            loading: !wallet.readThisSession,
          },
          max: { disabled: !v.canMax, onClick: flow.max },
          asset: fromAsset(),
        }}
        receive={{
          who,
          onPickWho: walletId && !s.donation ? openWalletPicker : undefined,
          whoTestId: walletId && !s.donation ? "withdraw-change-wallet" : undefined,
          testId: "withdraw-to",
          inputTestId: "withdraw-receive",
          approx: s.amount.side === "from" && !v.direct,
          value:
            s.amount.side === "to"
              ? s.amount.text
              : receivedAtomic !== undefined
              ? floorTo(receivedAtomic, toDecimals, displayDecimals(coin))
              : "",
          onChange: (next) => flow.typed(next, "to"),
          // Below a bridge's floor the floor is the fee.
          fee:
            hasAmount && !onL1 && v.bridgeBelow && v.bridgeFloorAtomic !== undefined
              ? { figure: dollars(v.bridgeFloorAtomic) }
              : selectFeeNote({
                  typed: hasAmount,
                  fee: feeFigure,
                  lastFee: v.staleFeeAtomic !== undefined ? dollars(v.staleFeeAtomic) : undefined,
                  pricing: v.pricing,
                  failed: v.bridgeFailed || quoteFailed ? copy.amount.quoteFailed : undefined,
                }),
          asset: {
            icon: <CoinIcon token={coinLogo} size={32} badge={coinBadge} />,
            symbol: coinLabel,
            detail: network.name,
            onPick: s.donation ? undefined : openPicker,
          },
        }}
        disabledHint={
          v.belowFee && v.floorFeeAtomic !== undefined
            ? fmt(amountCopy.belowFee, { fee: dollars(v.floorFeeAtomic) })
            : undefined
        }
        // What the amount or address already rules out shows under To, above the speeds.
        notices={
          <>
            {blockers}
            <SpeedCards choice={speedChoice} outcome={speedOutcome} />
          </>
        }
        button={{
          title: wallet.readThisSession ? copy.continue : balanceCopy.checking,
          testId: "withdraw-amount-continue",
          disabled: !v.valid,
          onClick: () => (v.gasStep ? flow.go("gas") : flow.enterReview()),
        }}
      />,
      s.history.length > 1,
      styles.amountStep,
    )

  const gasStepView = () => {
    const label = name ?? short4
    const noEth = privacy?.balance === 0n
    const { hasEth } = ctx
    const body = hasEth ? copy.gas.hasEthBody : noEth ? copy.gas.noEthBody : copy.gas.other
    // A gas share the stablecoin withdrawal executor swaps adds no fee; one on the MultiStepExecutor raises the release tip.
    const extraFee =
      v.gasTopUp === undefined ? (
        quoteFailed ? undefined : (
          copy.gas.quoting
        )
      ) : v.gasTopUp === 0n ? undefined : v.topUpPending ? (
        <span className={styles.stale}>{fmt(copy.gas.extraFee, { fee: dollars(v.gasTopUp) })}</span>
      ) : (
        fmt(copy.gas.extraFee, { fee: dollars(v.gasTopUp) })
      )
    const chip = v.chipAtomic
    const gasFigure = usdFigure(formatUnits(chip, DEFAULT_DECIMALS))
    const lands = { received: receivedShown ?? copy.pending, coin: coinLabel }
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
              const off = value > 0n && !v.chipFits(value)
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={value === chip}
                  disabled={off}
                  aria-disabled={off || undefined}
                  className={
                    "zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat" +
                    (off ? " zkm-amount-chip--disabled" : " zkm-pressable") +
                    (value === chip ? " zkm-amount-chip--selected" : "")
                  }
                  onClick={() => flow.gas(value)}
                >
                  {value === 0n
                    ? copy.gas.none
                    : fmt(copy.gas.chip, { amount: formatUnits(value, DEFAULT_DECIMALS) })}
                </button>
              )
            })}
          </div>
          <small className={styles.gasNote}>
            {chip === 0n
              ? fmt(copy.gas.noShare, lands)
              : fmt(copy.gas.share, {
                  gas: gasFigure,
                  ...lands,
                })}
          </small>
          {extraFee && <small className={styles.gasNote}>{extraFee}</small>}
        </div>
        {blockers}
        <PrimaryGradientButton
          title={chip > 0n ? fmt(copy.gas.with, { gas: gasFigure }) : copy.gas.without}
          testId="withdraw-gas-continue"
          isDisabled={!v.valid}
          onClick={flow.enterReview}
          className="ww-deposit-sheet__cta"
        />
      </>,
    )
  }

  const reviewStep = () => {
    const amountFigure = shownAmount(fundsAtomic ?? 0n, DEFAULT_DECIMALS, "DAI")
    const fb = copy.review.feeBreakdown
    const whole = v.wholeAtomic
    let feeRows: FeeRow[] | undefined
    if (onL1 && whole !== undefined && (v.gasAtomic === 0n || v.gasTopUp !== undefined)) {
      feeRows = breakdown(
        fb.withdrawal,
        whole,
        [
          [fb.fast, v.tipInFee],
          [fb.gas, v.topUp],
        ],
        DEFAULT_DECIMALS,
      )
    } else if (!onL1 && v.bridgeQuote && whole !== undefined) {
      const acrossFee = acrossFeeInDai(v.bridgeQuote)
      // Only Across's cut is the bridge's own; the escrow tip and swap floor stay in the rest.
      feeRows = breakdown(
        fb.withdrawal,
        whole,
        [
          [fb.bridge, acrossFee],
          [fb.fast, v.bridgeQuote.proverTip],
        ],
        DEFAULT_DECIMALS,
      )
    }
    const speedName = v.fast ? copy.review.fast : copy.review.standard
    const eta = v.etaMinutes
    // Only a verified link's title names the payee; any other donation names its address.
    const reviewTitle = s.donation
      ? fmt(copy.review.donateTitle, { title: s.donation.verified ? s.donation.title : short4 })
      : copy.title
    return card(
      reviewTitle,
      <>
        <div className="ww-deposit-sheet__head ww-deposit-sheet__head--tight">
          <CoinIcon token={coinLogo} badge={coinBadge} />
          <GradientText size={24} weight={700}>
            {reviewTitle}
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
                  icon: <img src={receiveAssetIcon("DAI")} alt="" width={16} height={16} />,
                },
                ...(coin === "DAI"
                  ? []
                  : [
                      {
                        label: coinLabel,
                        icon: <img src={coinLogo.icon} alt="" width={16} height={16} />,
                      },
                    ]),
              ]}
            />
          }
          send={fmt(copy.review.send, { amount: amountFigure })}
          receive={fmt(copy.review.receive, {
            received: receivedShown ?? copy.pending,
            coin: coinLabel,
          })}
          gas={
            v.gasAtomic > 0n
              ? fmt(copy.review.gas, { gas: usdFigure(formatUnits(v.gasAtomic, DEFAULT_DECIMALS)) })
              : undefined
          }
          speed={
            <DepositFact label={copy.review.speedLabel}>
              <b>
                {eta === undefined
                  ? speedName
                  : fmt(copy.review.speed, { speed: speedName, eta: etaLabel(eta * 60) })}
              </b>
            </DepositFact>
          }
          feeLabel={onL1 ? copy.review.fee : copy.review.bridgeFee}
          fee={wholeFigure ?? copy.unpriced}
          feeInfo={
            // One row would only repeat the fee line.
            feeRows &&
            feeRows.length > 1 &&
            wholeFigure !== undefined && (
              <FeeInfoButton rows={feeRows} total={wholeFigure} testId="withdraw-fee-info" />
            )
          }
          total={dollars(v.burnAtomic)}
          network={{
            hops: [brandCopy.name, network.name],
            arrivesInMinutes: v.arrivesIn,
          }}
        />
        {s.donation && !s.donation.verified && (
          <Warning title={copy.review.donateUnverified} testId="withdraw-donation-unverified" />
        )}
        {blockers}
        {s.review.changed && (
          <Warning title={copy.review.feeChanged} testId="withdraw-fee-changed" />
        )}
        {!onL1 && <AcrossTerms terms={acrossTerms} />}
        <LocalPasskeyHint />
        <PrimaryGradientButton
          title={
            busy
              ? busyLabel
              : !ready
              ? copy.review.connecting
              : s.donation
              ? copy.review.donate
              : copy.review.confirm
          }
          testId="withdraw-confirm"
          isDisabled={!ready || !v.valid || busy || (!onL1 && !acrossTerms.accepted)}
          onClick={() => {
            if (!onL1) void acrossTerms.save()
            void flow.submit()
          }}
          className="ww-deposit-sheet__cta"
        />
      </>,
    )
  }

  const walletPicker = () => (
    <FlowCard label={walletCopy.title} onBack={back} onClose={flow.close}>
      <FlowHead title={walletCopy.title} />
      <ChangeWalletPicker
        key={opened}
        l1={l1}
        saved={saved}
        onSaved={pickSaved}
        switchable={!!connected && same(recipient, connected)}
        onPicked={(changed) => {
          if (changed) flow.walletPicked()
          // The connected wallet's own row: it becomes the recipient.
          else if (connected && !same(connected, recipient)) {
            flow.choose(connectedRecipient(connected, saved, l1.walletName))
            toWalletNetwork(connected)
          }
          setWalletPicking(false)
        }}
      />
    </FlowCard>
  )
  const investPicker = () => (
    <NetworkCoinPicker
      titleAside={walletPill}
      key={opened}
      title={copy.picker.title}
      networks={investDestinations.map(({ chainId, name }) => ({ chainId, name }))}
      coinsOn={(id) =>
        (investDestinations.find((d) => d.chainId === id)?.tokens ?? []).map((symbol) => ({
          symbol,
          label: bridgeTokenLabel(page.config, "out", id, symbol),
          name: tokenName(symbol),
          icon: <CoinIcon token={{ icon: receiveAssetIcon(symbol) }} size={40} />,
        }))
      }
      current={{ chainId: investTo.chainId }}
      selected={investCoin}
      onPick={(chainId, symbol) => {
        setInvestChain(chainId)
        setInvestToken(symbol)
        setPicking(false)
      }}
      onBack={back}
      onClose={flow.close}
      testIdPrefix="withdraw-invest"
    />
  )
  const picker = () => (
    <NetworkCoinPicker
      titleAside={walletPill}
      key={opened}
      title={copy.picker.title}
      networks={networks}
      coinsOn={coinsOn}
      current={{ chainId: network.chainId }}
      onPick={choose}
      onBack={back}
      onClose={flow.close}
      testIdPrefix="withdraw"
    />
  )

  const statusStep = () => {
    const { sent, stage } = s
    if (!sent) return card(copy.status.label, null, false)
    const { plan: p, chain } = sent
    const bridge = p.route.kind === "bridge"
    const to = p.name ?? shortL1Addr(p.recipient)
    const toLink = (
      <AddressLink
        address={p.recipient}
        label={to}
        url={recipientUrl({
          recipient: p.recipient,
          bridgeOut: p.route.kind === "bridge" ? p.route.choice.chain : undefined,
        })}
      />
    )
    const { donation } = s
    // A verified link's title names the payee; any other donation names its address, marked unverified.
    const payee = donation?.verified ? donation.title : to
    const donationLine =
      donation &&
      (donation.verified
        ? fmt(copy.done.donationSees, { title: payee })
        : copy.done.donationUnverified)
    const record = sent.localId ? records.find((r) => r.localId === sent.localId) : undefined
    const phase = record?.phase
    // From the burn's start until the prompt is answered: the build is brief and the prompt follows.
    const prompted = (stage === "building" || stage === "proving") && s.signing
    const view: WithdrawView =
      phase === "done"
        ? "done"
        : phase === "failed" || phase === "recoverable"
        ? "failed"
        : prompted || !record?.l2TxHash || phase === "submitting"
        ? "burning"
        : "releasing"
    const failed = phase === "failed"
    // Released, a bridge-out's leg is what is left; its pill counts that leg alone.
    const bridging = phase === "bridging"
    const legMinutes =
      p.route.kind === "bridge" && bridging ? p.route.choice.chain.etaMinutes : p.etaMinutes
    const legChip = bridging ? copy.status.bridgeChip : copy.status.chip
    const sentDai = fmt(copy.review.send, {
      amount: shownAmount(p.amountAtomic, DEFAULT_DECIMALS, "DAI"),
    })
    const line = fmtNodes(copy.status.line, { amount: sentDai, name: toLink })
    const sentLabel = bridgeTokenLabel(
      page.config,
      "out",
      p.route.kind === "bridge" ? p.route.choice.chain.chainId : undefined,
      p.coin,
    )
    const landed = (atomic: bigint, decimals: number) =>
      fmt(copy.done.coin, { received: shownAmount(atomic, decimals, p.coin), coin: sentLabel })
    // Exact on a plain withdrawal or a filled bridge; else the quote's estimate.
    const filled = record?.bridgeOut?.filledAmount
    const quoted = landed(p.receivedAtomic, p.receivedDecimals)
    const exact =
      p.route.kind === "direct"
        ? quoted
        : filled !== undefined && p.route.kind === "bridge"
        ? landed(
            BigInt(filled),
            bridgeOutDecimals(p.route.choice.token, p.route.choice.chain.chainId),
          )
        : undefined
    const estimate =
      p.route.kind === "direct" ? quoted : fmt(sendCopy.arrived.approx, { amount: quoted })
    const gasFigure =
      p.gasAtomic > 0n ? usdFigure(formatUnits(p.gasAtomic, DEFAULT_DECIMALS)) : undefined
    const delivered = record?.stablecoinPayout?.gasDelivered
    // A skipped gas share arrived on the route, so the quote undercounts it.
    const arrived =
      delivered === "0" && record?.receivedAmount !== undefined
        ? landed(BigInt(record.receivedAmount), p.receivedDecimals)
        : undefined
    const doneLine = (amount: string) =>
      !gasFigure
        ? fmtNodes(copy.done.body, { amount, name: toLink, chain })
        : delivered === undefined
        ? fmtNodes(copy.done.bodyGas, { amount, name: toLink, chain, gas: gasFigure })
        : delivered === "0"
        ? fmtNodes(copy.done.bodyGasSkipped, { amount, name: toLink, chain, coin: sentLabel })
        : fmtNodes(copy.done.bodyGasDelivered, {
            amount,
            name: toLink,
            chain,
            gas: shownAmount(BigInt(delivered), 18, "ETH"),
          })
    const blocks: RingStageBlock[] = [
      {
        key: "burning",
        title: fmt(copy.status.title, { chain }),
        line,
        note: prompted ? copy.status.passkey : undefined,
        noteTone: "wait",
      },
      {
        key: "releasing",
        chip: {
          text:
            legMinutes === undefined
              ? legChip
              : fmt(copy.status.chipAbout, { chip: legChip, minutes: legMinutes }),
          tone: "live",
        },
        title: donation
          ? fmt(copy.status.donating, { title: payee })
          : fmt(bridging ? copy.status.bridging : copy.status.releasing, { chain }),
        line: gasFigure
          ? fmtNodes(copy.status.onItsWayGas, { amount: estimate, name: toLink, gas: gasFigure })
          : fmtNodes(copy.status.onItsWay, { amount: estimate, name: toLink }),
        note: donationLine ?? copy.status.note,
        button: { label: sendCopy.arrived.close, onClick: flow.close },
      },
      {
        key: "done",
        title: donation
          ? fmt(copy.done.donated, { amount: dollars(p.receivedAtomic), title: payee })
          : fmt(sendCopy.arrived.sentTitle, { amount: sentDai }),
        line: donationLine ?? doneLine(arrived ?? exact ?? estimate),
        // Linked only while shown; a hidden block only reserves space.
        note: fmtNodes(copy.done.note, {
          activity:
            view === "done" ? (
              <Link to="/activity" onClick={onClose}>
                {copy.done.activity}
              </Link>
            ) : (
              copy.done.activity
            ),
        }),
        button: { label: copy.done.done, onClick: onClose },
      },
      {
        key: "failed",
        title: failed
          ? copy.failed.withdrawTitle
          : bridge
          ? sendCopy.failed.title
          : copy.failed.swapTitle,
        line: failed
          ? copy.failed.failed
          : bridge
          ? fmt(copy.failed.bridge, { chain })
          : copy.failed.swap,
        note: failed
          ? copy.failed.failedLine
          : bridge
          ? copy.failed.bridgeLine
          : copy.failed.swapLine,
        button: { label: sendCopy.failed.retry, onClick: flow.retry },
      },
    ]
    return card(
      copy.status.label,
      <>
        {stage && s.live && (
          // Stays on the status view through the proof; the bell takes over only on close.
          <OperationHandOff
            ref={handOff}
            onLeave={() => {}}
            until="prepared"
            // The flow draws the status itself.
            renderWorking={() => null}
            onBeat={flow.beat}
          />
        )}
        <RingStage
          active={view}
          ring={RING_PHASE[view]}
          // The flip lands on the network, the landing icon.
          front={<ChainIcon chainId={p.chainId} name={chain} size={RING_TOKEN_SIZE} />}
          back={<CoinIcon token={{ icon: receiveAssetIcon(p.coin) }} size={RING_TOKEN_SIZE} />}
          landing={<ChainIcon chainId={p.chainId} name={chain} size={RING_TOKEN_SIZE} />}
          blocks={blocks}
        />
        {prompted && <LocalPasskeyHint />}
      </>,
      false,
      ringStageSheet,
    )
  }

  const own = () => {
    if (step === "status") return statusStep()
    if (step === "review") return reviewStep()
    if (step === "gas") return gasStepView()
    if (investShown && locked) return investStep()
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
        {showPicker
          ? overlay === "wallet"
            ? walletPicker()
            : investShown && locked
            ? investPicker()
            : picker()
          : own()}
      </Fragment>
    </ModalSteps>
  )
}
