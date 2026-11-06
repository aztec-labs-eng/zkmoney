import { useCallback, useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits, parseUnits, type Address } from "viem"
import {
  bestEffort,
  broadcastJobs,
  depositsOffered,
  holdArrival,
  maximumCreditAtomic,
  maximumSendAtomic,
  maximumSendForCapacity,
  unresolvedSendState,
  useStore,
  type AddressRoute,
  type SIPADepositPhase,
  type UnresolvedSend,
  useContractServiceContext,
  useResource,
} from "@obsidion/front-core"
import type { SipaIntentName } from "@obsidion/core/oxide"
import {
  ContactRow,
  GradientText,
  Icon,
  RowChevron,
  PrimaryGradientButton,
  Spinner,
} from "@obsidion/web-ds"
import paylinkCoins from "../../../assets/home/paylink-coins.webp"
import { getConfig } from "../../../config/env"
import { useUserFlowActive } from "../../operations/operations"
import { showReportableError } from "../../../errors/errorModal"
import { errorCopy, errorMessage } from "../../../errors/catalog"
import {
  amountBucket,
  failureCode,
  fireEvent,
  fireOnboardingEvent,
  lapTimer,
} from "../../../lib/analytics"
import { useCopy } from "../../../ui/hooks"
import { shortL1Addr, tokenFigure, usdFigure } from "../../../ui/format"
import { groupedCents } from "../../../ui/groupedCents"
import {
  useRegistrationEscalated,
  useTagPresentationPending,
} from "../../registration/webRegistration"
import { RegistrationPendingError } from "../../registration/registrationRail"
import { useOwedRegistration } from "../../registration/owedRegistration"
import type { ChosenNameClaim } from "../../registration/chooseOwnName"
import { useRegistrationDepositTarget } from "../../registration/registrationDepositTarget"
import {
  RegistrationAskLine,
  useRegistrationAsk,
} from "../../registration/RegistrationAskLine/RegistrationAskLine"
import { formatDepositDue } from "../../registration/depositAmounts"
import { ChooseNameSheet } from "../ChooseNameSheet/ChooseNameSheet"
import {
  useOpenRegistration,
  useRegistrationTagConfirmed,
} from "../../registration/openRegistration"
import { buildErc20TransferUriWithoutAmount } from "../../requests/eip681"
import {
  DepositFromWalletModal,
  type CarriedAmount,
  type SentDeposit,
} from "../DepositFromWalletModal/DepositFromWalletModal"
import { DepositSentSheet } from "../DepositSentSheet"
import { DepositCoinModal, DepositTokensStatus } from "../DepositCoinModal/DepositCoinModal"
import { isDemoMode } from "../../../dev/demoFlag"
import { DepositDetailModal } from "../../../ui/screens/DepositDetailModal"
import {
  depositCreditNote,
  loadDepositDisplayFacts,
  settlementOf,
  useDepositTokensRead,
  type DepositDisplayFacts,
  type DepositTokenOption,
  type DepositTokens,
} from "../../sipa/loadDepositFacts"
import { sentDepositRecord } from "../sentDepositRecord"
import { AddressLimitsDetail } from "../AddressLimits"
import { ADDRESS_RECHECK_NOTE, swapCapacityNote } from "../../limits/limitsCopy"
import { WalletAboutLimitsSheet } from "../../limits/AboutLimitsSheet"
import { InfoButton } from "../../limits/InfoButton"
import { formatPublicLimit, usdFigureGrouped } from "../../limits/publicLimit"
import { sourceFromTarget } from "../../limits/capacitySources"
import type { LimitsTopic } from "../../limits/aboutLimitsView"
import { targetEligibility, useTargetCapacity } from "../targetCapacity"
import { fundingCapacityView } from "../fundingCapacity"
import {
  permittedAccount,
  pickAccount,
  savedInWallet,
  useL1Wallet,
} from "../../../session/l1Wallet"
import {
  ChangeWalletPicker,
  ConnectedTrailing,
} from "../../../ui/flow/ChangeWalletPicker/ChangeWalletPicker"
import { useDepositWatch } from "../../sipa/useDepositWatch"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { OneTimeAddressPoints, type OneTimeAddressPoint } from "../OneTimeAddressWarning"
import { DepositPrivacyDisclaimer } from "../DepositPrivacyDisclaimer"
import { MethodOption } from "../../../ui/MethodOption"
import { ChainIcon, IconStack } from "../../../ui/ChainIcon"
import { ChainStack } from "../../../ui/flow/ChainStack/ChainStack"
import { BridgeInModal, SwitchAccountModal } from "../BridgeInModal"
import { bridgeInProvider, bridgeLanding, bridgeRoutes, profileBridge } from "../bridgeChains"
import {
  DepositFlow,
  type DepositFlowNav,
  type DepositOrigin,
  type DepositFlowSheet,
  type DepositIntent,
  type WalletKind,
} from "../DepositFlow/DepositFlow"
import { useSavedL1WalletList } from "../../../session/savedL1Wallets"
import type { SavedL1Wallet } from "../../../session/savedL1Wallets"
import { tokenName } from "../../token/tokenName"
import {
  CoinIcon,
  DepositAddressSheet,
  LimitsRow,
  type DepositSheetPhase,
  type DepositSpottedProblem,
} from "../DepositAddressSheet/DepositAddressSheet"
import { CheckAgainPill } from "../../../ui/WaitingBlock"
import type { DepositStage } from "../sipaAddresses"
import type { ShownAddress } from "../../sipa/depositTarget"
import { AddressesPublishingError, addressesPublishing } from "../addressesPublishing"
import { depositValuation } from "../depositValuation"
import { useDepositArrivalMinutes } from "../depositArrival"
import { useSession } from "../../../session/session"
import { reloadPage } from "../../../platform/storage/walletStorage"
import { fmt } from "../../../lib/fmt"
import depositCopy from "./DepositScreen.copy"
import sendCopy from "../sendFromWallet.copy"
import styles from "./DepositScreen.module.css"
import {
  DepositMockList,
  endDepositMock,
  mockBridgeIn,
  mockDeposit,
  mockFunded,
  mockSent,
  mockSentRecord,
  showMockError,
  useMockL1,
} from "../../../dev/mockDeposit"

/** Shown, unfunded addresses still publishing above which the screen waits instead of deriving. */
const PUBLISHING_LIMIT = 2

/** How long the sheet says "Address copied!" before it waits for the funds. */
const COPIED_MS = 2_000

/** A sent deposit in these phases never credits: it shows its detail, not the progress sheet. */
const SENT_ENDED: SIPADepositPhase[] = ["failed", "recoverable", "recovered"]

/** The smallest deposit the relayer sweeps, as the limits drawer states it. */
const MINIMUM_DEPOSIT = "$1"

const coinName = (token: DepositTokenOption) => tokenName(token.symbol)

/** "USDC, USDT and DAI". */
const listed = (symbols: string[]) =>
  symbols.length < 2 ? symbols.join("") : `${symbols.slice(0, -1).join(", ")} and ${symbols.at(-1)}`

const DEPOSIT_INFO_POINTS: OneTimeAddressPoint[] = [
  {
    id: "loss",
    icon: "coins",
    title: depositCopy.info.lossTitle,
    body: depositCopy.info.lossBody,
  },
  {
    id: "rotates",
    icon: "shield-check",
    title: depositCopy.info.rotatesTitle,
    body: depositCopy.info.rotatesBody,
  },
]

/** Map raw errors to something a user can act on (esp. the stale-identity resolve revert). */
function friendlyError(e: unknown): string {
  const msg = errorMessage(e)
  if (/UserNotFound|User not found/i.test(msg)) {
    return depositCopy.userNotFound
  }
  return errorCopy(e) ?? msg
}

/**
 * Deposit: pick a coin, then a sheet hands out a single-use SIPA address for THIS wallet's
 * `<tag>.<ensDomain>` to copy or scan, or funds it from a connected wallet. Anything sent there is
 * discovered and credited automatically by the SIPA sync loop mounted in WalletGate; the screen
 * watches the address itself so the sheet can say when funds are spotted. With `onClose` it is a
 * modal over Home instead of a page: the coin pick, then the same address sheet. An owed
 * registration's address takes the place of a fresh deposit address.
 */
export function DepositScreen(props: { claimName: ChosenNameClaim; onClose?: () => void }) {
  const owed = useOwedRegistration() !== null
  // Unknown while the withdrawals load: the screen waits rather than offer a plain deposit.
  const open = useOpenRegistration()
  const known = open === null || open.stage !== undefined
  // A registration settles on the fee token's row.
  const intent = owed ? "registration" : "deposit"
  const { tokens, failed, retry } = useDepositTokensRead(intent)
  // Each dev mock mounts its own screen, so its seeded state starts over.
  const { search } = useLocation()
  const mockKey = import.meta.env.DEV ? search : undefined
  // Dev `/deposit?mock=list`: links to every mocked view. Production drops it.
  if (import.meta.env.DEV && mockDeposit()?.name === "list") return <DepositMockList />
  if (known && tokens?.offered.length)
    return <DepositScreenBody key={mockKey} {...props} tokens={tokens} intent={intent} />
  const title = owed ? depositCopy.titleActivate : depositCopy.title
  // A table that offers Main no token has nothing to deposit, as when it cannot be read.
  const status = (
    <DepositTokensStatus failed={failed || (!!tokens && !tokens.offered.length)} onRetry={retry} />
  )
  if (props.onClose) {
    return <DepositCoinModal title={title} status={status} onClose={props.onClose} />
  }
  return (
    <div className="ww-panel ww-deposit">
      <div className={`ww-deposit__stealth ${styles.top}`}>
        <GradientText size={24} weight={700}>
          {title}
        </GradientText>
        {status}
      </div>
    </div>
  )
}

function DepositScreenBody({
  claimName,
  onClose,
  tokens,
  intent,
}: {
  claimName: ChosenNameClaim
  onClose?: () => void
  tokens: DepositTokens
  intent: SipaIntentName
}) {
  const navigate = useNavigate()
  // Dev `/deposit?mock=<view>` (src/dev/mockDeposit.tsx). Production drops it.
  const mock = import.meta.env.DEV ? mockDeposit() : undefined
  const session = useSession()
  const identity = useStore(session.identity).value
  const handle = (import.meta.env.DEV && mock?.handle) || identity?.handle
  // The gate is effectful, not cosmetic: while the registration is unconfirmed, deriving and
  // publishing a deposit address for a name that may be lost must not happen at all.
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const owedRegistration = useOwedRegistration()
  const owed = owedRegistration !== null
  const registration = owedRegistration?.needsCheck === false ? owedRegistration.record : null
  const [choosingName, setChoosingName] = useState(false)
  const tagConfirmed = useRegistrationTagConfirmed(registration)
  const registrationAsk = useRegistrationAsk()
  // The registration's funds landed: Home carries its progress, so this screen does not turn into
  // a plain deposit (and its privacy disclaimer) under the user.
  const wasOwed = useRef(owed)
  useEffect(() => {
    if (owed) wasOwed.current = true
    else if (wasOwed.current) {
      if (onClose) onClose()
      else navigate("/", { replace: true })
    }
  }, [owed, navigate, onClose])
  const obsidionWallet = useResource(session.wallet)
  const { contractService } = useContractServiceContext()
  const { sipaAddresses } = session
  const config = getConfig()
  const { l1Chain, l1ChainId, l1RpcUrl, oxideProfile } = config
  const manifestUrl = oxideProfile.manifestUrl
  const chainName = l1Chain.name

  const [deposit, setDeposit] = useState<ShownAddress>()
  const target = useRegistrationDepositTarget(registration, handle, registrationAsk)
  // Read by callbacks the funding poll holds, so a new ask does not restart the poll.
  const targetRef = useRef(target)
  targetRef.current = target
  const shown = target ? target.address : deposit
  const [generating, setGenerating] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [capped, setCapped] = useState(false)
  const busy = useUserFlowActive()
  const realL1 = useL1Wallet({ expectedChainId: l1ChainId, rpcUrl: l1RpcUrl })
  // eslint-disable-next-line react-hooks/rules-of-hooks -- `import.meta.env.DEV` is a build-time constant
  const l1 = (import.meta.env.DEV ? useMockL1(mock, l1ChainId, realL1.wagmi) : undefined) ?? realL1
  // Desktop launcher: no wallet extension, the transfer is approved in the default browser.
  const bridgeMode = isDesktopL1SubmitActive()
  const canFund = bridgeMode || !!l1.account
  const [sheetOpen, setSheetOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(true)
  // Copying hands the address over; the sheet then waits for the funds.
  const [step, setStep] = useState<"address" | "awaiting">("address")
  // The balance seen at the shown address; set once, no new address appears after it.
  const [funded, setFunded] = useState<bigint>()
  const [balance, setBalance] = useState(0n)
  const [lastReadAt, setLastReadAt] = useState<number>()
  const [readError, setReadError] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [fundOpen, setFundOpen] = useState(false)
  const [aboutLimits, setAboutLimits] = useState<LimitsTopic>()
  // A funding or "Connect wallet" click made while disconnected, waiting on the wallet the picker is
  // asking for; "pick" opens the deposit modal on it.
  const [onConnect, setOnConnect] = useState<{
    kind: WalletKind | "pick"
    saved?: SavedL1Wallet
  }>()
  const bridge = profileBridge()
  const bridgeIn = import.meta.env.DEV && mock ? mockBridgeIn() : bridgeInProvider()
  const realSaved = useSavedL1WalletList(Infinity)
  const savedWallets = import.meta.env.DEV && mock ? mock.saved : realSaved.wallets
  const [bridging, setBridging] = useState<{ saved?: SavedL1Wallet }>()
  const [switching, setSwitching] = useState<{ kind: WalletKind; saved: SavedL1Wallet }>()
  // The landing's deposit modal, what it was opened for, and the saved wallet it was opened from.
  const [entry, setEntry] = useState<{ intent?: DepositIntent; saved?: SavedL1Wallet }>()
  const resolvedAddress = useRef<Address>(undefined)
  // A desktop send may have been approved without a known hash: that address may still be funded, so
  // new funding waits until funds reach it or the user starts again.
  const holds = session.unresolvedSends
  const saved = unresolvedSendState(useStore(holds.view))
  // A send reported unresolved holds this page even when its saved hold is gone.
  const [heldHere, setHeldHere] = useState<UnresolvedSend>()
  const unresolved = saved.status === "held" ? saved.send : heldHere
  const [holdError, setHoldError] = useState(false)
  // After the wallet broadcasts a deposit the detail sheet tracks it: a client-side `funding` view
  // until event discovery creates the store record, then that record as it advances.
  const [sent, setSent] = useState<SentDeposit>()
  const { records } = useStore(session.sipaDeposits.view)
  // Funds reached the address the unresolved send was going to: its deposit shows, and closing it
  // ends the hold.
  const arrived = holdArrival(unresolved, records)
  const hold = arrived
    ? { status: "none" as const }
    : unresolved
    ? { status: "held" as const, send: unresolved }
    : saved
  // Nothing new is offered while the saved holds are still being read.
  const offering = depositsOffered(hold)
  // A close whose clear failed still closes; the saved hold reopens this sheet on the next visit.
  const [closedArrival, setClosedArrival] = useState<string>()
  const arrivedShown = arrived && arrived.sipaAddress !== closedArrival ? arrived : undefined
  const stored = sent
    ? (import.meta.env.DEV && mockSentRecord(mock, sent, tokens)) ||
      records.find((r) => r.sipaAddress.toLowerCase() === sent.address.toLowerCase())
    : undefined
  // The user's explicit choice; the hold stays until the saved marker is really gone.
  const clearHold = useCallback(
    (only?: { address?: string }) =>
      holds.apply({ type: "cleared", only }).then(
        () => {
          setHoldError(false)
          setHeldHere(undefined)
        },
        () => setHoldError(true),
      ),
    [holds],
  )
  // `startDeposit` in router state opens the deposit flow at its first step.
  const startDeposit = !!(useLocation().state as { startDeposit?: boolean } | null)?.startDeposit
  useEffect(() => {
    if (!startDeposit || onClose) return
    setEntry({})
    navigate(".", { replace: true, state: null })
  }, [startDeposit, onClose, navigate])
  const coins = tokens.offered
  // The default pick, when Main offers it: a pinned product row is never offered.
  const [token, setToken] = useState<DepositTokenOption>(
    () => coins.find((t) => t.address === tokens.settlement.address) ?? coins[0]!,
  )
  const settlement = settlementOf(tokens, token)
  // Over Home the flow opens at once; on the page a card opens it. A registration skips the privacy step.
  const [flow, setFlow] = useState<"closed" | "privacy" | "coin">(
    !onClose ? "closed" : owed ? "coin" : "privacy",
  )
  const closeFlow = () => (onClose ? onClose() : setFlow("closed"))
  const [facts, setFacts] = useState<DepositDisplayFacts>()
  const [factsFailed, setFactsFailed] = useState(false)
  const [factsAttempt, setFactsAttempt] = useState(0)
  const fee = facts?.fee
  // A target's sweep takes its own fee, so a deposit sent to it is shown at that fee.
  const sentFacts =
    facts && target?.fee !== undefined ? { ...facts, sweepFeeAtomic: target.fee } : facts
  const sentRecord = sent ? sentDepositRecord(sent, stored, l1ChainId, sentFacts) : undefined
  const { copied, copy } = useCopy()
  // Without the fee nothing may be funded: the wallet path would charge amount + 0 while the sweep
  // still takes the real fee. Copy/Deposit stay disabled until it loads.
  const quoteFailed = fee == null && factsFailed
  const quoteLoading = fee == null && !factsFailed
  const reloadFacts = () => setFactsAttempt((n) => n + 1)

  useEffect(() => {
    fireEvent("deposit_sheet_opened", owed ? { registration: true } : undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, [])
  const reportedOwed = useRef(false)
  useEffect(() => {
    if (!owed || reportedOwed.current) return
    reportedOwed.current = true
    fireOnboardingEvent("registration_deposit_opened")
  }, [owed])

  // The quote is the picked token's row for the screen's intent, read again on Retry and when the row, the intent or
  // the deployment changes.
  useEffect(() => {
    let stale = false
    setFacts(undefined)
    setFactsFailed(false)
    void loadDepositDisplayFacts(token, intent)
      .then((next) => {
        if (!stale) setFacts(next)
      })
      .catch((e) => {
        if (stale) return
        console.warn("[deposit] fee quote failed:", e)
        fireEvent("action_failed", { action: "deposit:facts", code: failureCode(e) })
        setFactsFailed(true)
      })
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the row it settles on keys the quote
  }, [factsAttempt, l1RpcUrl, l1ChainId, manifestUrl, token.settlesIn, intent])

  // A demo page's fixture address stands in for a derived one.
  const { demoDepositAddress } = session
  const mockCreating = mock?.seed?.address === "creating" || mock?.seed?.address === "capped"
  useEffect(() => {
    if (!demoDepositAddress || mockCreating || claiming || deposit || !handle) return
    setDeposit(demoDepositAddress(handle))
  }, [demoDepositAddress, mockCreating, claiming, deposit, handle])

  // A resolve waiting for the account's keys ends when the screen does.
  const screen = useRef<AbortController | null>(null)
  useEffect(() => {
    const life = (screen.current = new AbortController())
    return () => life.abort()
  }, [])
  // One resolve at a time: a second would derive, and owe a proof for, an address nobody sees. The
  // open reads the pool only (limit 0); the coin row may derive, after a pool read still in flight.
  const resolving = useRef<{ limit: number; run: Promise<boolean> } | null>(null)
  const resolveAddress = useCallback(
    (limit: number = PUBLISHING_LIMIT): Promise<boolean> => {
      if (!handle || !obsidionWallet || !contractService || !sipaAddresses || claiming)
        return Promise.resolve(false)
      if (resolving.current) {
        const current = resolving.current
        if (current.limit >= limit) return current.run
        return current.run.then((ok) => (ok ? true : resolveAddress(limit)))
      }
      // The open's pool read fails quietly and stays out of the derive funnel; the coin row reports.
      const quiet = limit === 0
      setGenerating(true)
      setResolveFailed(false)
      setCapped(false)
      const elapsed = lapTimer()
      const stageLap = lapTimer()
      let sawResolving = false
      if (!quiet) fireEvent("address_resolve_started", { fresh: false })
      const onStage = (next: DepositStage) => {
        if (next === "resolving") sawResolving = true
        fireEvent("deposit_resolve_stage", { stage: next, prev_stage_ms: stageLap() })
      }
      const signal = screen.current?.signal
      const run = (async () => {
        const next = await sipaAddresses.depositAddress(handle, {
          onStage,
          publishingLimit: limit,
          signal,
        })
        if (!quiet)
          fireEvent("address_resolve_succeeded", {
            duration_ms: elapsed(),
            cached: !sawResolving,
            fresh: false,
          })
        const { publish, source } = next
        resolvedAddress.current = next.address as Address
        setDeposit({ address: next.address, name: next.name, source, publishing: !!publish })
        if (publish) {
          const publishLap = lapTimer()
          // The ledger keeps it owed whatever this reports; the status row shows where it stands.
          void publish().then(
            () => {
              if (!quiet) fireEvent("address_published", { duration_ms: publishLap() })
              setDeposit((d) => (d?.address === next.address ? { ...d, publishing: false } : d))
            },
            (e) => {
              if (e instanceof RegistrationPendingError) {
                fireEvent("address_publish_deferred", { reason: e.state.pending })
              } else {
                fireEvent("address_publish_failed", {
                  duration_ms: publishLap(),
                  code: failureCode(e),
                })
              }
            },
          )
        }
        return true
      })()
        .catch((e) => {
          if (signal?.aborted) return false
          if (e instanceof AddressesPublishingError) {
            if (!quiet) setCapped(true)
            return false
          }
          if (!quiet) {
            fireEvent("address_resolve_failed", { duration_ms: elapsed(), code: failureCode(e) })
            showReportableError(e, "deposit:resolve", { message: friendlyError(e) })
            setResolveFailed(true)
          }
          return false
        })
        .finally(() => {
          resolving.current = null
          setGenerating(false)
        })
      resolving.current = { limit, run }
      return run
    },
    [sipaAddresses, handle, obsidionWallet, contractService, claiming],
  )

  // The address appears on open: one nobody was shown from the pool, else a fresh derivation. While
  // a sent deposit's detail is open, the next address waits for the user to come back to the sheet.
  useEffect(() => {
    if (target || claiming || deposit || capped || resolveFailed || busy || sent) return
    if (hold.status !== "none" || !handle || !obsidionWallet || !contractService) return
    void resolveAddress(0)
  }, [
    target,
    claiming,
    deposit,
    capped,
    resolveFailed,
    busy,
    sent,
    hold.status,
    handle,
    obsidionWallet,
    contractService,
    resolveAddress,
  ])

  // Held by the limit until one of the counted addresses lands or is funded.
  const stillPublishing = addressesPublishing(broadcastJobs(records))
  useEffect(() => {
    if (!capped || stillPublishing >= PUBLISHING_LIMIT) return
    setCapped(false)
    // The sheet is waiting on it: derive now.
    if (sheetOpen) void resolveAddress()
  }, [capped, stillPublishing, sheetOpen, resolveAddress])

  /** Open the funding sheet. Funding needs the address the user is shown, so derive one first. */
  const beginFunding = useCallback(() => {
    if (!offering || fee == null || (claiming && !target)) return
    // The sheet moves the wallet's money, so it opens only for an address whose broadcast landed.
    if (shown) return void setFundOpen(true)
    if (!generating) void resolveAddress().then((ok) => ok && setFundOpen(true))
  }, [offering, fee, shown, generating, resolveAddress, claiming, target])

  // `l1.connect` only opens the wallet picker; the account lands renders later, so the click that
  // asked to fund would otherwise stop at "Wallet connected" and need a second one. A picker that
  // closes without a wallet takes the click with it, so a wallet connecting on its own later does
  // not find it waiting. A successful pick cannot close the picker ahead of its account: wagmi
  // stores the connection before RainbowKit reacts to it.
  /** Fund or bridge in from the connected wallet; a saved one must be the account it has selected. */
  const beginWallet = useCallback(
    (kind: WalletKind, saved?: SavedL1Wallet) => {
      if (kind === "fund" && bridgeMode) return beginFunding()
      if (!l1.account) {
        setOnConnect({ kind, saved })
        return void l1.connect()
      }
      // The wallet is asked for a saved account it has not granted; this carries on once it does.
      if (saved && !pickAccount(l1, saved.address)) return setSwitching({ kind, saved })
      if (kind === "fund") beginFunding()
      else setBridging({ saved })
    },
    [l1, bridgeMode, beginFunding],
  )
  const beginBridge = useCallback(
    (saved?: SavedL1Wallet) => beginWallet("bridge", saved),
    [beginWallet],
  )
  /** Connects a new wallet, then opens the deposit modal to pick what it sends. */
  const connectThenPick = () => {
    if (bridgeMode) {
      setEntry({ intent: "wallet" })
      return beginFunding()
    }
    setOnConnect({ kind: "pick" })
    l1.connectAnother()
  }
  useEffect(() => {
    if (!onConnect) return
    const { kind, saved } = onConnect
    if (kind === "fund" ? canFund : !!l1.account) {
      setOnConnect(undefined)
      if (kind === "pick") setEntry({ intent: "wallet" })
      else beginWallet(kind, saved)
    } else if (!l1.pickerOpen) {
      setOnConnect(undefined)
    }
  }, [onConnect, canFund, l1.account, l1.pickerOpen, beginWallet])
  // Switching to the saved account in the wallet carries on where the switch was asked for. A
  // connect picker closed without a wallet drops the switch.
  useEffect(() => {
    if (!switching) return
    if (permittedAccount(l1.accounts, switching.saved.address)) {
      setSwitching(undefined)
      beginWallet(switching.kind, switching.saved)
    } else if (!l1.account && !l1.pickerOpen) {
      setSwitching(undefined)
    }
  }, [switching, l1.accounts, l1.account, l1.pickerOpen, beginWallet])

  // A target's sweep takes its own fee, not the plain deposit fee. Priced in the settlement token,
  // which a stablecoin matches one to one.
  const depositFee = target
    ? target.fee !== undefined
      ? formatUnits(target.fee, settlement.decimals)
      : undefined
    : fee
  const ready = !!shown && !generating && fee != null
  const qrToken = token.address
  // A swapped token is converted into its row's token before the portal credits it.
  const swap = token.swapped
  const route: AddressRoute = {
    kind: "deposit",
    decimals: token.decimals,
    swap,
    feeAtomic: target ? target.fee : facts?.sweepFeeAtomic,
    txAmountCap: facts?.txAmountCap,
  }
  const valuation = depositValuation(token, tokens)
  const maxSend = maximumSendAtomic(route, valuation)
  // The address on this screen is derived from the active deployment, so its bucket is the active one.
  const capacity = useTargetCapacity({ kind: "active", token: token.settlesIn })
  const arrivalMinutes = useDepositArrivalMinutes(obsidionWallet?.node)
  const capacityEligibility = targetEligibility(capacity, { status: "unknown" })
  const capacityView = fundingCapacityView({
    eligibility: capacityEligibility,
    mode: "address",
    symbol: settlement.symbol,
    sentSymbol: token.symbol,
    exactCredit: !swap,
  })
  const capacityKnown = capacityEligibility.kind === "amount-unknown"
  // No figure fits a swap: the settlement credited is set by the swap.
  const fitsNow =
    !swap && capacityKnown && !capacityEligibility.zero
      ? maximumSendForCapacity(route, capacityEligibility.snapshot.availableAtomic, valuation)
      : undefined
  const limitNow =
    capacityKnown && capacityEligibility.zero
      ? "$0"
      : fitsNow !== undefined && maxSend !== undefined && fitsNow < maxSend
      ? usdFigureGrouped(formatUnits(fitsNow, token.decimals))
      : formatPublicLimit()
  const capacityNote =
    capacityView.tone === "ok" || capacityView.tone === "checking"
      ? undefined
      : [capacityView.statusText, capacityView.detailText].filter(Boolean).join(" ")
  // A swapped coin's credit is set by the swap rate, so no figure is promised for it.
  // The sweep floors each coin on its own, so only what the address holds in the picked coin counts.
  const held = token.symbol === settlement.symbol ? target?.held ?? 0n : 0n
  // The least to send, before the address: a target's ask, less what its address holds.
  const askLeft =
    target?.ask === undefined
      ? undefined
      : held > 0n && held < target.ask
      ? target.ask - held
      : target.ask
  const depositMinimum = !target
    ? MINIMUM_DEPOSIT
    : askLeft === undefined
    ? depositCopy.quotePending
    : formatDepositDue(askLeft, settlement.decimals).replace(/\.00$/, "")
  const minimumRow = (
    <LimitsRow
      label={depositCopy.limits.minimum}
      value={depositMinimum}
      testId="deposit-minimum"
      info={
        <InfoButton
          label={depositCopy.limits.aboutLimit}
          outline
          onClick={() => setAboutLimits("limit")}
        />
      }
    />
  )
  /** The address sheet re-reads the limit in place; the privacy step leaves it to About limits. */
  const limitRow = (checkAgain: boolean) => (
    <LimitsRow
      label={depositCopy.limits.now}
      value={
        capacityKnown
          ? fmt(depositCopy.limits.nowValue, { limit: limitNow })
          : capacityEligibility.kind === "checking"
          ? depositCopy.quotePending
          : depositCopy.limits.unchecked
      }
      testId="deposit-limit-now"
      info={
        <InfoButton
          label={depositCopy.limits.aboutCapacity}
          testId="about-capacity-link"
          outline
          onClick={() => setAboutLimits("capacity")}
        />
      }
      action={
        checkAgain && (
          <CheckAgainPill
            checking={capacityEligibility.kind === "checking"}
            onClick={capacity.retry}
            testId="funding-capacity-retry"
          />
        )
      }
    />
  )
  const feeRow = (
    <LimitsRow
      label={depositCopy.limits.fee}
      value={
        depositFee != null
          ? usdFigure(depositFee)
          : quoteFailed
          ? depositCopy.limits.unavailable
          : depositCopy.quotePending
      }
      testId="deposit-fee"
      info={
        <InfoButton
          label={depositCopy.limits.aboutFee}
          outline
          onClick={() => setAboutLimits("limit")}
        />
      }
      action={
        quoteFailed && (
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            data-testid="deposit-facts-retry"
            onClick={reloadFacts}
          >
            {depositCopy.limits.retry}
          </button>
        )
      }
    />
  )
  const limitsDrawer = (
    <>
      {minimumRow}
      {limitRow(true)}
      {feeRow}
      <LimitsRow
        label={depositCopy.limits.arrival}
        value={
          arrivalMinutes === undefined
            ? depositCopy.limits.arrivalUnknown
            : fmt(depositCopy.limits.arrivalMinutes, { minutes: arrivalMinutes })
        }
      />
      {quoteFailed && (
        <p className="ww-deposit-sheet__fine" data-testid="deposit-fee-unavailable">
          {depositCopy.feeUnavailableNote}
        </p>
      )}
      <p
        className="ww-deposit-sheet__fine"
        data-testid={swap ? "deposit-swap-note" : "deposit-credit-note"}
      >
        {depositCreditNote(token, settlement)}
      </p>
    </>
  )
  const limitsDetails = {
    limit: (
      <AddressLimitsDetail
        symbol={token.symbol}
        decimals={token.decimals}
        checking={quoteLoading}
        maxSendAtomic={maxSend}
        maxCreditAtomic={maximumCreditAtomic(route, valuation)}
        swapInto={swap ? settlement.symbol : undefined}
      />
    ),
    capacity: (
      <>
        {swap && (
          <p className="ww-about-limits__note" data-testid="address-capacity-swap">
            {swapCapacityNote(settlement.symbol, token.symbol)}
          </p>
        )}
        <p className="ww-about-limits__note">{ADDRESS_RECHECK_NOTE}</p>
      </>
    ),
  }

  // Terminal: overlapping slow reads can both settle funded in the same tick.
  const fundedSeen = useRef(false)
  const markFunded = useCallback(
    (next: bigint) => {
      if (fundedSeen.current) return
      fundedSeen.current = true
      const funded = targetRef.current
      fireEvent("deposit_funded", {
        funding: "external",
        amount_bucket: amountBucket(next, token.decimals),
        ...(funded?.kind === "registration" && { registration: true }),
      })
      setFunded(next)
      // The scanner moves the record on; back on its per-tick lane, the row shows within a tick.
      if (funded) funded.onFunded(next, token.decimals)
    },
    [token.decimals],
  )
  // The ask is priced in the settlement token; any stablecoin funds it one to one, in its own units.
  const settledToToken = (settled: bigint) =>
    (settled * 10n ** BigInt(token.decimals)) / 10n ** BigInt(settlement.decimals)
  // A target's address short of its floor is not funded: the sweep refuses it, so it waits. Rounded
  // up, so a coin with fewer decimals still covers all of it.
  const floorRef = useRef<bigint | undefined>(undefined)
  const unit = 10n ** BigInt(settlement.decimals)
  floorRef.current =
    target?.floor === undefined
      ? undefined
      : (target.floor * 10n ** BigInt(token.decimals) + unit - 1n) / unit
  const recordRead = useCallback(
    (next: bigint, at: number) => {
      setReadError(false)
      setBalance(next)
      setLastReadAt(at)
      if (next === 0n) return
      const floor = floorRef.current
      if (targetRef.current && (floor === undefined || next < floor)) return
      markFunded(next)
    },
    [markFunded],
  )

  // A third-party send leaves no local trace: the rail's record of the address is what moves the
  // sheet to spotted, and the sweep credits it. The demo's fake L1 reports a balance for every
  // address, which would read as an instant external send; the connected-wallet path is tracked by
  // its own detail sheet.
  const watched = useDepositWatch(
    shown &&
      qrToken &&
      !fundOpen &&
      !sent &&
      funded == null &&
      !(import.meta.env.DEV && isDemoMode())
      ? shown.address
      : null,
  )
  const watchedBalance = settledToToken(watched.balance)
  useEffect(() => {
    if (watched.readAt !== undefined) recordRead(watchedBalance, watched.readAt)
  }, [watched.readAt, watchedBalance, recordRead])

  /** A check, on demand. */
  const refresh = () => {
    if (!shown || !qrToken || refreshing) return
    setRefreshing(true)
    watched
      .read()
      .catch((e) => {
        setReadError(true)
        console.warn("[deposit] balance read failed:", e)
      })
      .finally(() => setRefreshing(false))
  }

  // Once per address per mount, when the sheet shows it.
  const reportedShown = useRef(new Set<string>())
  useEffect(() => {
    if (!sheetOpen || !shown || reportedShown.current.has(shown.address)) return
    reportedShown.current.add(shown.address)
    if (targetRef.current) targetRef.current.onShown(shown.address)
    else fireEvent("deposit_address_shown", { address_source: shown.source })
  }, [sheetOpen, shown])

  // A sheet with nothing to show and nothing coming closes: the derivation failed or never started.
  useEffect(() => {
    if (sheetOpen && !shown && !generating && !capped) setSheetOpen(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on sheet or address changes
  }, [sheetOpen, shown, generating])

  const sheetCoin = useRef<string>(undefined)
  const waitTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(waitTimer.current), [])
  // Copying is the hand-off: after the copied feedback the sheet waits for the funds. A refused
  // clipboard copies nothing, so the sheet stays put.
  const copyAddress = () => {
    if (!shown) return
    void copy(shown.address).then((ok) => {
      if (!ok || step !== "address") return
      clearTimeout(waitTimer.current)
      waitTimer.current = setTimeout(() => setStep("awaiting"), COPIED_MS)
    })
  }
  /** Back to the address: a copy's pending hand-off goes with it. */
  const showAddress = () => {
    clearTimeout(waitTimer.current)
    setStep("address")
  }
  /** A coin row: the sheet for that coin, deriving an address when none is held yet. */
  const openSheet = (next: DepositTokenOption) => {
    if (!offering) return
    setSheetOpen(true)
    // Spotted funds belong to the coin they were read in.
    if (funded != null) return
    // The coin the sheet last showed reopens where it was, waiting included; another coin starts
    // at its address. The picker sets the coin before the sheet opens, so `token` cannot tell.
    if (sheetCoin.current !== undefined && next.symbol !== sheetCoin.current) {
      showAddress()
      setBalance(0n)
      setLastReadAt(undefined)
    }
    sheetCoin.current = next.symbol
    setToken(next)
    if (shown) return
    void resolveAddress()
  }
  /** The held address was spent or may be: the next sheet derives a fresh one. */
  const dropAddress = () => {
    setDeposit(undefined)
    setSheetOpen(false)
    showAddress()
    setBalance(0n)
    setLastReadAt(undefined)
  }
  const phase: DepositSheetPhase =
    funded != null ? "spotted" : !shown ? "creating" : step === "awaiting" ? "waiting" : "ready"
  const paymentUri =
    ready && qrToken
      ? buildErc20TransferUriWithoutAmount({
          token: qrToken,
          chainId: l1ChainId,
          to: shown.address,
        })
      : undefined
  // The sweep cannot credit an amount over the per-transaction limit; over current capacity, or with
  // none, it waits. Unknown capacity promises nothing either way.
  const spottedProblem: DepositSpottedProblem | undefined =
    funded == null
      ? undefined
      : maxSend !== undefined && funded > maxSend
      ? "limit"
      : (capacityKnown && capacityEligibility.zero) || (fitsNow !== undefined && funded > fitsNow)
      ? "capacity"
      : undefined
  // The least the funding sheet may credit, in the picked coin: the floor less what the sweep
  // takes (the sheet adds that fee to what it sends) and less what the address already holds.
  const targetMinimum =
    target?.floor !== undefined && target.fee !== undefined
      ? formatUnits(
          settledToToken(
            target.floor - target.fee - held > 0n ? target.floor - target.fee - held : 0n,
          ),
          token.decimals,
        )
      : undefined
  const arriving =
    !swap && funded != null && depositFee != null
      ? tokenFigure(
          String(Math.max(0, Number(formatUnits(funded, token.decimals)) - Number(depositFee))),
          token.symbol,
        )
      : undefined
  const bridgeArriving = (coin: DepositTokenOption, amount: bigint) =>
    depositFee == null
      ? undefined
      : {
          amount:
            groupedCents(
              String(Math.max(0, Number(formatUnits(amount, coin.decimals)) - Number(depositFee))),
            ) ?? "0",
          symbol: settlementOf(tokens, coin).symbol,
        }
  // The amount follows the user between the Ethereum and bridge-in sheets.
  const carried = useRef<CarriedAmount>(undefined)
  const carry = (next: CarriedAmount) => {
    carried.current = next
  }
  // Dev `/deposit?mock=<view>`: opens the mocked view. Production drops it.
  useEffect(() => {
    const seed = import.meta.env.DEV ? mock?.seed : undefined
    if (!mock || !seed) return
    const onL1 = mock.origin.chainId === l1ChainId
    const picked = (onL1 && coins.find((c) => c.symbol === mock.origin.symbol)) || token
    const sentFrom = mockSent(picked)
    setToken(picked)
    if (seed.entry) setEntry(seed.entry)
    if (seed.amount) carried.current = seed.amount
    if (seed.held) setHeldHere({ id: "send", address: sentFrom.address, at: Date.now() })
    const creating = seed.address === "creating" || seed.address === "capped"
    if (!creating) setDeposit({ address: sentFrom.address, name: `${mock.handle}.zk.money` })
    if (seed.address) {
      sheetCoin.current = picked.symbol
      setSheetOpen(true)
      setGenerating(creating)
      setCapped(seed.address === "capped")
      setStep(seed.address === "waiting" || seed.address === "read-error" ? "awaiting" : "address")
      setReadError(seed.address === "read-error")
      if (seed.address === "waiting") setLastReadAt(Date.now() - 8_000)
      setFunded(mockFunded(mock, picked))
    }
    if (seed.fund) setFundOpen(true)
    if (seed.sent) setSent(sentFrom)
    if (seed.bridge) setBridging({ saved: seed.entry?.saved })
    if (seed.switching && seed.entry?.saved)
      setSwitching({ kind: "bridge", saved: seed.entry.saved })
    if (seed.aboutLimits) setAboutLimits(seed.aboutLimits)
    showMockError(mock)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, from the mock's seed
  }, [])
  const bridgeNeeded = (coin: DepositTokenOption, amount: bigint) =>
    depositFee == null ? undefined : amount + parseUnits(depositFee, coin.decimals)
  // A mocked bridge-in never sends.
  const bridgeRecipient = async () =>
    import.meta.env.DEV && mock
      ? undefined
      : (shown?.address as Address | undefined) ??
        ((await resolveAddress()) ? resolvedAddress.current : undefined)
  // The desktop launcher signs Ethereum sends only, through its helper page.
  const canBridge = !!bridge && !!bridgeIn && !owed && !bridgeMode
  const bridgeChains = canBridge && bridge ? bridge.chains : []
  const tagLabel = handle ? `@${handle}` : depositCopy.tagFallback
  const walletLabel = l1.account
    ? fmt(depositCopy.fromWallet, {
        wallet: l1.walletName ?? depositCopy.walletFallback,
        address: shortL1Addr(l1.account),
      })
    : bridgeMode
    ? depositCopy.fromBrowser
    : depositCopy.connectWallet
  const connectLink = (
    <p className="ww-deposit__note">
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        data-testid="deposit-connect-link"
        // An unconfirmed tag has no broadcast queued to sweep what arrives, so nothing may be sent yet.
        disabled={!offering || fee == null || (claiming && !target) || (owed && !tagConfirmed)}
        onClick={() => {
          if (!canFund) {
            setOnConnect({ kind: "fund" })
            return void l1.connect()
          }
          beginFunding()
        }}
      >
        {walletLabel}
      </button>
      {l1.account && (
        <>
          {" "}
          <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={l1.disconnect}>
            {depositCopy.disconnect}
          </button>
        </>
      )}
    </p>
  )

  // Web has no background re-sign; the claim page owns the status check.
  const claimingBlock = claiming && !target && (
    <>
      <button
        type="button"
        className={`zkm-btn-reset ww-banner ww-banner--activate ${styles.claiming}`}
        data-testid="deposit-claiming"
        onClick={() => navigate(handle ? `/claim/${handle}` : "/claim")}
      >
        <span className="ww-banner__text">
          <span className="ww-banner__title">
            {owed
              ? depositCopy.claiming.checkTitle
              : fmt(depositCopy.claiming.title, { tag: tagLabel })}
          </span>
          <span className="ww-banner__body">
            {owed
              ? fmt(depositCopy.claiming.checkBody, { tag: tagLabel })
              : fmt(depositCopy.claiming.body, {
                  status: escalated ? depositCopy.claiming.slow : depositCopy.claiming.usual,
                })}
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        <span className="ww-banner__chevron">
          {owed || escalated ? (
            <Icon name="chevron-right" size={12} color="#fff" />
          ) : (
            <Spinner size={12} color="#fff" />
          )}
        </span>
      </button>
      <p className="ww-deposit__note">{fmt(depositCopy.claiming.note, { tag: tagLabel })}</p>
    </>
  )
  const holdBlock = (hold.status === "held" || hold.status === "unreadable") && (
    <div className="ww-deposit__unresolved" role="status" data-testid="deposit-send-unresolved">
      {unresolved ? (
        <>
          <b>{depositCopy.hold.waitingTitle}</b>
          <p>{fmt(depositCopy.hold.waitingBody, { address: shortL1Addr(unresolved.address) })}</p>
        </>
      ) : (
        <>
          <b>{depositCopy.hold.unreadTitle}</b>
          <p>{depositCopy.hold.unreadBody}</p>
        </>
      )}
      <p>{depositCopy.hold.paused}</p>
      {holdError && (
        <p data-testid="deposit-send-unresolved-error">{depositCopy.hold.writeFailed}</p>
      )}
      <div className="ww-deposit__unresolved-actions">
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={() => (unresolved ? navigate("/activity") : void reloadPage())}
        >
          {unresolved ? depositCopy.hold.viewActivity : depositCopy.hold.checkAgain}
        </button>
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          data-testid="deposit-send-unresolved-restart"
          onClick={() => void clearHold()}
        >
          {depositCopy.hold.restart}
        </button>
      </div>
    </div>
  )
  const shownCoin = (!owed || tagConfirmed) && !claimingBlock && !holdBlock

  /** In the deposit modal the sheet goes back to the step before it and closes the modal. */
  type InFlow = {
    onBack: () => void
    onClose: () => void
  }
  const addressSheet = (flow?: InFlow) => (
    <DepositAddressSheet
      token={token}
      chainName={chainName}
      phase={phase}
      address={shown?.address}
      paymentUri={paymentUri}
      publishing={!!shown?.publishing}
      creatingNote={capped ? new AddressesPublishingError().message : undefined}
      canCopy={ready}
      copied={copied}
      onCopy={copyAddress}
      balance={balance}
      lastReadAt={lastReadAt}
      checking={refreshing}
      onCheck={refresh}
      funded={funded}
      arriving={arriving}
      swapInto={swap ? settlement.symbol : undefined}
      limitNow={limitNow}
      limits={limitsDrawer}
      capacityNote={capacityNote}
      arrivalMinutes={arrivalMinutes}
      onPayWithWallet={
        flow || canBridge
          ? undefined
          : () => {
              setSheetOpen(false)
              if (!canFund) {
                setOnConnect({ kind: "fund" })
                return void l1.connect()
              }
              beginFunding()
            }
      }
      walletLabel={walletLabel}
      readError={readError}
      problem={spottedProblem}
      limitLabel={formatPublicLimit()}
      onOpenActivity={() => navigate("/activity")}
      ask={owed && <RegistrationAskLine />}
      onBack={flow?.onBack}
      onClose={() => {
        setSheetOpen(false)
        // Funds spotted: the deposit carries on in Activity, so the screen is done.
        if (phase === "spotted") {
          flow?.onClose()
          return onClose ? onClose() : navigate("/")
        }
        // A copy's pending hand-off is dropped; a sheet already waiting keeps waiting.
        clearTimeout(waitTimer.current)
        if (flow) flow.onClose()
        else closeFlow()
      }}
    />
  )

  // The saved wallet the modal was opened from names the connected account it is.
  const savedName =
    entry?.saved && entry.saved.address.toLowerCase() === l1.account?.toLowerCase()
      ? entry.saved.name
      : undefined
  const fundSheet = (flow?: InFlow & { onChange?: () => void; onChangeWallet?: () => void }) =>
    fundOpen &&
    shown && (
      <DepositFromWalletModal
        l1={l1}
        walletLabel={savedName}
        deposit={shown}
        token={token}
        fee={depositFee}
        target={target?.kind}
        minimum={targetMinimum}
        valuation={valuation}
        handle={handle}
        minutes={arrivalMinutes}
        initial={carried.current}
        onAmount={carry}
        onChangeOrigin={flow?.onChange}
        onChangeWallet={flow?.onChangeWallet}
        onBack={flow?.onBack}
        onClose={flow?.onClose ?? (() => setFundOpen(false))}
        onSent={(next) => {
          setFundOpen(false)
          setSent(next)
          // The address was spent; the next visit derives a fresh one.
          dropAddress()
          // A known hash replaces the hold; if it cannot be removed, the funded record ends it.
          void bestEffort("unknown", clearHold({ address: next.address }))
        }}
        onSendFailed={() => setSent(undefined)}
        onFeeChanged={reloadFacts}
        onApproving={(submission) =>
          holds.apply({
            type: "held",
            send: { address: shown.address, at: Date.now(), submission },
          })
        }
        onNotApproved={(submission) =>
          // Its hold can land after the refusal; nothing was sent, so it goes.
          void bestEffort("unknown", holds.apply({ type: "cleared", only: { submission } }))
        }
        onSendUnresolved={() => {
          // The hold was saved before the approval; this page holds even if it is gone now.
          setHeldHere({ id: "send", address: shown.address, at: Date.now() })
          setFundOpen(false)
          // That address may already hold the transfer; it is never offered again.
          dropAddress()
        }}
      />
    )
  const otherSheets = (
    <>
      {arrivedShown && (
        <DepositDetailModal
          record={arrivedShown}
          onClose={() => {
            setClosedArrival(arrivedShown.sipaAddress)
            void clearHold({ address: arrivedShown.sipaAddress })
          }}
        />
      )}
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic={aboutLimits}
          details={limitsDetails}
          capacity={sourceFromTarget(capacity)}
          settlementSymbol={settlement.symbol}
          onClose={() => setAboutLimits(undefined)}
        />
      )}
    </>
  )
  const sheets = (
    <>
      {sheetOpen && addressSheet()}
      {fundSheet()}
      {sentRecord && (
        <DepositDetailModal
          record={sentRecord}
          onClose={() => {
            setSent(undefined)
            // A registration's deposit is in flight: asking for it again risks a second payment.
            if (!target) return
            if (onClose) onClose()
            else navigate("/")
          }}
        />
      )}
      {otherSheets}
    </>
  )

  const symbols = listed(coins.map((coin) => coin.symbol))
  const flowStep = !sheetOpen && !fundOpen && !sentRecord && !arrivedShown ? flow : "closed"
  const bridgeSheet = (flow?: InFlow & { nav: DepositFlowNav }) =>
    bridging &&
    bridge &&
    bridgeIn && (
      <BridgeInModal
        bridge={bridge}
        provider={bridgeIn}
        depositMinutes={arrivalMinutes}
        account={l1.account}
        l1={l1}
        walletName={l1.walletName ?? "Wallet"}
        walletLabel={savedName}
        handle={handle}
        l1ChainId={l1ChainId}
        l1ChainName={chainName}
        coins={coins}
        arriving={bridgeArriving}
        needed={bridgeNeeded}
        initial={carried.current}
        onAmount={carry}
        recipient={bridgeRecipient}
        onSent={dropAddress}
        onRetry={() => {
          setBridging(undefined)
          if (flow) flow.nav.restart()
          else setFlow("coin")
        }}
        origin={flow?.nav.origin}
        onEthereum={() => {
          setBridging(undefined)
          if (flow) flow.nav.restart()
          else beginFunding()
        }}
        onChangeOrigin={flow?.nav.change}
        onChangeWallet={flow?.nav.changeWallet}
        onBack={flow?.onBack}
        onClose={flow?.onClose ?? (() => setBridging(undefined))}
      />
    )
  const switchSheet = (flow?: InFlow) =>
    switching &&
    l1.account &&
    // Granted, the effect above carries on; showing it for that render remounts the sheet under it.
    !permittedAccount(l1.accounts, switching.saved.address) && (
      <SwitchAccountModal
        walletName={l1.walletName ?? switching.saved.name ?? sendCopy.walletFallback}
        saved={switching.saved.address}
        connected={l1.account}
        onUseConnected={() => {
          setSwitching(undefined)
          if (switching.kind === "fund") beginFunding()
          else setBridging({})
        }}
        onBack={flow?.onBack}
        onClose={flow?.onClose ?? (() => setSwitching(undefined))}
      />
    )
  const flowModals = (
    <>
      {bridgeSheet()}
      {switchSheet()}
      {flowStep === "privacy" && (
        <DepositPrivacyDisclaimer
          rows={
            <>
              {feeRow}
              {minimumRow}
              {limitRow(false)}
            </>
          }
          onContinue={() => setFlow("coin")}
          onClose={closeFlow}
        />
      )}
      {flowStep === "coin" && (
        <DepositCoinModal
          title={owed ? depositCopy.titleActivate : depositCopy.title}
          subtitle={owed ? undefined : fmt(depositCopy.coinSubtitle, { chain: chainName })}
          coins={coins}
          coinName={coinName}
          chainName={chainName}
          token={token}
          onPick={setToken}
          rows={
            owed && (
              <>
                {feeRow}
                {minimumRow}
              </>
            )
          }
          note={
            !owed && (
              <>
                {fmt(depositCopy.coinNote.only, { symbols, chain: chainName })}
                {canBridge && (
                  <>
                    {" "}
                    {depositCopy.coinNote.otherChain}{" "}
                    <button
                      type="button"
                      className="zkm-btn-reset ww-deposit__link"
                      onClick={() => {
                        setFlow("closed")
                        beginBridge()
                      }}
                    >
                      {depositCopy.coinNote.bridgeIn}
                    </button>
                    .
                  </>
                )}
              </>
            )
          }
          footer={
            canBridge && (
              <button
                type="button"
                className="zkm-btn-reset ww-deposit__link"
                data-testid="deposit-bridge-link"
                onClick={() => {
                  setFlow("closed")
                  beginBridge()
                }}
              >
                {depositCopy.coinNote.bridgeInWallet}
              </button>
            )
          }
          status={claimingBlock || holdBlock || undefined}
          canContinue={shownCoin && offering && !(busy && !shown)}
          onContinue={() => openSheet(token)}
          onClose={closeFlow}
        />
      )}
    </>
  )

  if (onClose)
    return (
      <>
        {flowModals}
        {sheets}
      </>
    )

  const closeEntry = () => {
    if (import.meta.env.DEV) endDepositMock()
    clearTimeout(waitTimer.current)
    setSheetOpen(false)
    setFundOpen(false)
    setBridging(undefined)
    setSwitching(undefined)
    setSent(undefined)
    setEntry(undefined)
    carried.current = undefined
  }
  const closeSent = () => {
    closeEntry()
    // A registration's deposit is in flight: asking for it again risks a second payment.
    if (target) navigate("/")
  }
  /** The sheet the deposit modal shows over its own steps, latest first. */
  const entrySheet = (nav: DepositFlowNav): DepositFlowSheet | undefined => {
    const inFlow = (onBack: () => void) => ({ onBack, onClose: closeEntry })
    const onL1 = (next: DepositOrigin) => next.chainId === l1ChainId
    const closeAddress = () => {
      clearTimeout(waitTimer.current)
      setSheetOpen(false)
    }
    // A deposit that cannot credit shows its detail and exit.
    if (sentRecord && SENT_ENDED.includes(sentRecord.phase))
      return { key: "sent", node: <DepositDetailModal record={sentRecord} onClose={closeSent} /> }
    if (sentRecord)
      return {
        key: "sent",
        node: (
          <DepositSentSheet
            record={sentRecord}
            network={chainName}
            minutes={arrivalMinutes}
            onClose={closeSent}
          />
        ),
      }
    // Over the fund or bridge sheet it was asked from.
    const switchTo = switchSheet(inFlow(() => setSwitching(undefined)))
    if (switchTo) return { key: "switch", node: switchTo }
    const fund = fundSheet({
      ...inFlow(() => setFundOpen(false)),
      onChange: nav.change,
      onChangeWallet: nav.changeWallet,
    })
    if (fund)
      return {
        key: "fund",
        node: fund,
        // The flow already picked the L1 coin the sheet sends.
        onOrigin: (next) => {
          if (onL1(next)) return "kept"
          setFundOpen(false)
          // Another chain bridges in from the same wallet.
          if (!l1.account || !bridge || !bridgeIn) return "closed"
          setBridging({})
          return "kept"
        },
      }
    if (sheetOpen) {
      const node = addressSheet(inFlow(closeAddress))
      return {
        key: "address",
        node,
        onOrigin: (next) => {
          const coin = onL1(next) && coins.find((c) => c.symbol === next.symbol)
          if (coin) {
            openSheet(coin)
            return "kept"
          }
          closeAddress()
          return "closed"
        },
      }
    }
    const bridgeNode = bridgeSheet({ ...inFlow(() => setBridging(undefined)), nav })
    if (bridgeNode)
      return {
        key: "bridge",
        node: bridgeNode,
        // The sheet follows a bridged origin itself.
        onOrigin: (next) => {
          if (!onL1(next)) return "kept"
          setBridging(undefined)
          // Ethereum sends from the same wallet to the address already made for it.
          if (!offering || !shown || fee == null || (claiming && !target)) return "closed"
          setFundOpen(true)
          return "kept"
        },
      }
    return undefined
  }

  const isConnected = (address: string) => address.toLowerCase() === l1.account?.toLowerCase()

  if (!owed)
    return (
      <div className="ww-move-landing">
        <h1>{depositCopy.landing.title}</h1>
        {claimingBlock || holdBlock || (
          <section className="ww-move-landing__wallets">
            <div className="ww-move-landing__intro">
              <div className="ww-method-banners">
                {bridgeChains.length > 0 && (
                  <MethodOption
                    glow="blue"
                    title={depositCopy.landing.bridgeTitle}
                    body={depositCopy.landing.bridgeBody}
                    testId="deposit-bridge-in"
                    onOpen={() => setEntry({ intent: "bridge" })}
                  >
                    <span className="ww-deposit-banner__icons">
                      <ChainStack
                        chains={[{ chainId: l1ChainId, name: chainName }, ...bridgeChains]}
                        size={26}
                        label={fmt(depositCopy.landing.networks, {
                          count: bridgeChains.length + 1,
                        })}
                      />
                    </span>
                  </MethodOption>
                )}
                <MethodOption
                  glow="purple"
                  title={depositCopy.landing.addressTitle}
                  body={fmt(depositCopy.landing.addressBody, { chain: chainName })}
                  testId="deposit-show-address"
                  onOpen={() => setEntry({ intent: "address" })}
                >
                  <span className="ww-deposit-banner__icons">
                    <IconStack>
                      <ChainIcon chainId={l1ChainId} name={chainName} size={26} />
                    </IconStack>
                    {depositCopy.landing.moreSoon}
                  </span>
                </MethodOption>
              </div>
            </div>
            <span className="ww-move-landing__wallets-head">
              {depositCopy.landing.savedWallets}
            </span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-move-landing__new ww-move-landing__new--wallet"
              data-testid="deposit-new-address"
              onClick={connectThenPick}
            >
              <span className="ww-move-landing__plus">
                <Icon name="wallet" size={20} color="#fff" />
              </span>
              <span>
                <b>{depositCopy.landing.connect}</b>
                {!bridgeMode && <small>{depositCopy.landing.bridgeFrom}</small>}
              </span>
              <RowChevron />
            </button>
            {!bridgeMode && savedWallets.length > 0 && (
              <div className="ww-move-landing__list">
                {savedWallets.map((wallet) => (
                  <ContactRow
                    key={wallet.address}
                    name={wallet.name}
                    tag={shortL1Addr(wallet.address)}
                    isL1
                    trailing={isConnected(wallet.address) ? <ConnectedTrailing /> : undefined}
                    onClick={() => setEntry({ intent: "wallet", saved: wallet })}
                  />
                ))}
              </div>
            )}
          </section>
        )}
        {entry && (
          <DepositFlow
            l1ChainId={l1ChainId}
            chainName={chainName}
            coins={coins}
            token={token}
            onPickToken={setToken}
            routes={canBridge && bridge ? bridgeRoutes(bridge, bridgeLanding(coins)) : []}
            saved={entry.saved}
            wallet={
              l1.account
                ? {
                    name: savedName ?? l1.walletName ?? sendCopy.walletFallback,
                    address: shortL1Addr(l1.account),
                  }
                : undefined
            }
            // The wallet's chain, once the account the flow sends from is the connected one.
            walletChainId={
              l1.account &&
              (!entry.saved || entry.saved.address.toLowerCase() === l1.account.toLowerCase())
                ? l1.chainId ?? undefined
                : undefined
            }
            intent={entry.intent}
            fundReady={fee != null && !(claiming && !target)}
            addressReady={!(busy && !shown)}
            status={claimingBlock || holdBlock || undefined}
            privacyRows={
              <>
                {feeRow}
                {minimumRow}
                {limitRow(false)}
              </>
            }
            onAddress={() => openSheet(token)}
            onWallet={beginWallet}
            sheet={entrySheet}
            walletPicker={
              bridgeMode
                ? undefined
                : (done) => (
                    <ChangeWalletPicker
                      l1={l1}
                      saved={savedWallets}
                      onSaved={(saved) => {
                        done()
                        if (permittedAccount(l1.accounts, saved.address))
                          return void pickAccount(l1, saved.address)
                        // An account of another wallet connects that wallet first.
                        const inWallet = !!l1.account && savedInWallet(saved.entry, l1.walletName)
                        if (inWallet) void l1.switchAccount(saved.address)
                        else l1.connectAnother()
                        setSwitching({ kind: fundOpen ? "fund" : "bridge", saved })
                      }}
                      onPicked={done}
                    />
                  )
            }
            onClose={closeEntry}
          />
        )}
        {otherSheets}
      </div>
    )

  return (
    <div className="ww-panel ww-deposit">
      <div className={`ww-deposit__stealth ${styles.top}`}>
        <GradientText size={24} weight={700}>
          {depositCopy.title}
        </GradientText>

        {claimingBlock || holdBlock || (
          <>
            <div className="ww-deposit__fields">
              {owed && (
                <div className={styles.tag} data-testid="deposit-tag-row">
                  <span>{depositCopy.yourName}</span>
                  <b>@{handle}</b>
                  {tagConfirmed ? (
                    <Icon name="lock" size={14} color="var(--text-secondary)" />
                  ) : (
                    <button
                      type="button"
                      className="zkm-btn-reset ww-deposit__link"
                      onClick={() => setChoosingName(true)}
                    >
                      {depositCopy.chooseOwn}
                    </button>
                  )}
                </div>
              )}
              {owed && !tagConfirmed && registration && (
                <div className={styles.confirm} data-testid="deposit-confirm-tag">
                  <p>{fmt(depositCopy.keepOrChoose, { tag: handle ?? "" })}</p>
                  <PrimaryGradientButton
                    title={fmt(depositCopy.keep, { tag: String(handle) })}
                    onClick={() => session.confirmTag(registration)}
                  />
                </div>
              )}
              {owed && <RegistrationAskLine />}
              {(!owed || tagConfirmed) && (
                <>
                  <p className={styles.label}>{depositCopy.whichToken}</p>
                  <div className={styles.coins}>
                    {coins.map((t) => (
                      <button
                        key={t.symbol}
                        type="button"
                        className="zkm-btn-reset ww-deposit__coin"
                        data-testid={`deposit-coin-${t.symbol}`}
                        disabled={!offering || (busy && !shown)}
                        onClick={() => openSheet(t)}
                      >
                        <CoinIcon token={t} />
                        <span className="ww-deposit__coin-name">
                          {t.symbol}
                          <small>{coinName(t)}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className={styles.network}>
                    <span>
                      {depositCopy.network}
                      <Icon name="lock" size={14} />
                    </span>
                    <b>{chainName}</b>
                  </div>
                </>
              )}
            </div>
            <section className="ww-deposit__info">
              <button
                type="button"
                className="zkm-btn-reset ww-deposit__info-head"
                aria-expanded={infoOpen}
                onClick={() => setInfoOpen((o) => !o)}
              >
                {depositCopy.info.head}
                <Icon name={infoOpen ? "chevron-up" : "chevron-down"} size={16} />
              </button>
              {infoOpen && <OneTimeAddressPoints points={DEPOSIT_INFO_POINTS} />}
            </section>
            {connectLink}
          </>
        )}
      </div>

      {sheets}
      {choosingName && handle && (
        <ChooseNameSheet tag={handle} claim={claimName} onClose={() => setChoosingName(false)} />
      )}
    </div>
  )
}
