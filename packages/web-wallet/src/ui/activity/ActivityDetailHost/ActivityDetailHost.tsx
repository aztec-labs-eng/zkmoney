import {
  createContext,
  useCallback,
  useContext,
  useState,
  type Context,
  type ReactNode,
} from "react"
import type { Network } from "@obsidion/sdk"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import {
  buildRequestShareUrl,
  depositDetailItem,
  depositDetailOffer,
  isWithdrawalDelayed,
  payerForPaidLink,
  registrationFor,
  registrationTagForDeposit,
  savingsMoveEta,
  findMoveItem,
  type MoveItem,
  moveExitOffer,
  selectMoveRecoverable,
  withdrawalExit,
  worstWithdrawalPhase,
  type CreatorLinkAction,
  type Feed,
  type FeedItem,
  type HoldingPrice,
  type PaymentRequest,
  type DepositOffer,
  type OldVersionRefund,
  type OldVersionWithdrawal,
  type SipaProcessingState,
  type SavingsMoveEta,
  type MoveRecord,
  type SipaDeposit,
  type SwapExitReason,
  type UpgradePricing,
  type WithdrawalExit,
  type WithdrawalRecord,
  type ReadonlyStore,
  type RecordSet,
  type Transaction,
  WalletError,
  serviceStatus,
  settlementDecimals,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useContactDirectory } from "../../../session/contacts"
import { savedTagName } from "@obsidion/wallet-features/contactName"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { openCopyFlow } from "@obsidion/wallet-features/flows/copyFlow"
import type { LinkOrigins } from "@obsidion/front-core"
import { useBalanceMovingPause } from "@obsidion/wallet-features/flows/backupPasskey/useBalanceMovingPause"
import { RequestDetailModal } from "../../contacts/RequestDetailModal/RequestDetailModal"
import { declineRequestById } from "@obsidion/wallet-features/flows/contacts/requestActions"
import type { RemindState } from "@obsidion/wallet-features/contacts/remind"
import { useRemind } from "@obsidion/wallet-features/flows/contacts/useRemind"
import { BridgeInDetailModal } from "../../deposit/BridgeInDetailModal/BridgeInDetailModal"
import { DepositExitModal } from "../../deposit/DepositExitModal/DepositExitModal"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { upgradeRunTitle } from "@obsidion/wallet-features/migration/upgradeCopy"
import { upgradeRunAccount } from "@obsidion/wallet-features/flows/migration/upgradeRunAccount"
import { RegistrationDepositDetailModal } from "../../onboarding/RegistrationDepositDetailModal/RegistrationDepositDetailModal"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import {
  useRegistrationDepositEntry,
  type RegistrationDepositEntry,
} from "@obsidion/wallet-features/flows/onboarding/useRegistrationDepositEntry"
import { LinkRecoverModal } from "../../paylink/LinkRecoverModal"
import { usePaylinkDeps } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { CancelRequestLinkModal } from "../../requests/CancelRequestLinkModal"
import { IncomingRequestDetailModal } from "../../requests/IncomingRequestDetailModal"
import { SharePaySheet, useAddMoneyFor } from "../../splits/SharePaySheet/SharePaySheet"
import { SharePaylinkModal } from "../../requests/SharePaylinkModal"
import { SavingsMoveDetailModal } from "../../savings/SavingsMoveDetailModal/SavingsMoveDetailModal"
import { investOrderRow } from "@obsidion/wallet-features/flows/invest/investTrade"
import { investOrderWords, type InvestOrderWords } from "../InvestOrderRow/orderWords"
import { useSpotAssets } from "@obsidion/wallet-features/flows/invest/useInvest"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import tradeCopy from "@obsidion/wallet-features/invest/InvestTradeSheet/InvestTradeSheet.copy"
import orderCopy from "@obsidion/wallet-features/invest/InvestOrders/InvestOrders.copy"
import { moveFinalizeDeployment } from "@obsidion/wallet-features/flows/savings/movesSession"
import { useSavingsMoveTiming } from "@obsidion/wallet-features/flows/savings/useSavingsMoveTiming"
import { OldVersionRefundExitModal } from "../../withdraw/OldVersionRefundExitModal"
import { useHoldingPrices } from "@obsidion/wallet-features/flows/savings/useSavings"
import { SwapExitModal } from "../../withdraw/SwapExitModal"
import { useWithdrawals } from "@obsidion/wallet-features/flows/withdraw/useWithdrawals"
import { WithdrawalExitModal } from "../../withdraw/WithdrawalExitModal"
import { writeClipboard } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { usdFigure } from "../../parts/format"
import { payWayName } from "@obsidion/wallet-features/flows/payDetails/payWays"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import { PasskeysSheet } from "../../backupPasskey/PasskeysSheet/PasskeysSheet"
import { DepositDetailModal } from "../../parts/DepositDetailModal/DepositDetailModal"
import { FreshWithdrawalDetailModal } from "../../withdraw/FreshWithdrawalDetailModal"
import { TxDetailModal } from "../TxDetailModal/TxDetailModal"
import { UpgradeBatchDetailModal } from "../../migration/UpgradeBatchDetailModal"
import { UpgradeRunDetailModal } from "../../migration/UpgradeRunDetailModal"
import { WithdrawalDetailModal, withdrawalHeroAmount } from "../../withdraw/WithdrawalDetailModal"
import {
  linkFragmentOf,
  txNoteFor,
  rowView,
  type RowItem,
  type ActivityRowView,
  DETECTING_AMOUNT,
} from "../../parts/activityView"
import { formatTokenAmount } from "../../deposit/DepositTermsRows/DepositTermsRows"
import copy from "../../parts/ActivityRow.copy"
import { exitTitle } from "../ActivityRow/ActivityRow"
import { useFeed } from "../useFeed"
import { useSession } from "../../../session/session"
import { bridgeTokenLabel } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { useAssetUnits } from "@obsidion/wallet-features/flows/token/useAssetUnits"
import { depositUnit, withdrawalUnit } from "@obsidion/wallet-features/flows/token/assetUnits"
import {
  routedDetail,
  rowHash,
  type DetailNotice,
  type DetailTarget,
  type RouterState,
} from "@obsidion/wallet-features/flows/activity/routedDetail"
import type { LinkShare } from "@obsidion/wallet-features/flows/splits/splitLanding"
import { Opened } from "../../parts/useScreenFlow"
import { linkSharePaid } from "@obsidion/wallet-features/splits/sharePay"
import { requestLinkOrigin } from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import { useDemoMode } from "../../../dev/demoFlag"

export function detailNoticeFor(
  notice: DetailNotice | undefined,
  row: Pick<ActivityRowView, "status"> | Pick<WithdrawalRecord, "phase">,
): string | undefined {
  const stale = "phase" in row ? row.phase !== "failed" : row.status === notice?.staleOn
  return notice?.staleOn && stale ? undefined : notice?.text
}

/**
 * The open exit sheet, held by value: a submitted exit advances its record out of the list under
 * it, and a sheet mid-submit must not go with it.
 */
type Exit =
  | ({ kind: "deposit"; record: SipaDeposit } & DepositOffer)
  /** `savings`: a move out's burn, finalized on the Savings deployment and its co-signer. */
  | { kind: "withdrawal"; record: WithdrawalRecord; savings?: boolean }
  | { kind: "swap"; record: WithdrawalRecord; reason: SwapExitReason }
  | { kind: "skyEscrow"; move: MoveRecord; burn?: WithdrawalRecord; run: boolean }
  | { kind: "oldVersion"; record: OldVersionWithdrawal; refund: OldVersionRefund }
  | {
      kind: "linkRecovery"
      action: CreatorLinkAction
      fragment: string
      amount: string
      createdMs: number
      untilClaimableSec?: number
      refundableUntilSec?: number
    }

/** `backRun`: the upgrade whose sheet opened this detail, which Back returns to. */
type Sheet =
  | { detail: DetailTarget; notice?: DetailNotice; backRun?: string }
  | { exit: Exit }
  /**
   * Where a backup passkey add shows its progress, or a stopped one's funding is recovered. Closing
   * it reopens the sheet it came from, if any.
   */
  | { passkeys: { back?: DetailTarget } }
  /** A request's pay sheet, a split share or not. */
  | { payRequest: string }
  /** The share a signed-in payer took on its split's link, paid here as E2.Z2 draws it. */
  | { linkShare: LinkShare }
  | null

export interface ActivityHost {
  feed: Feed
  open(target: DetailTarget): void
  depositExit(item: Extract<FeedItem, { kind: "deposit" }>): void
  withdrawalExit(record: WithdrawalRecord, exit: WithdrawalExit): void
  /** Process manually: the user sends a refund no relayer sent. */
  oldVersionExit(record: OldVersionWithdrawal, refund: OldVersionRefund): void
  linkRecovery(item: RowItem): void
  checkAgain(l2TxHash: string): void
  decline(id: string): void
  send(request: PaymentRequest): void
  /**
   * A request to the account opened from its row or bubble: its pay sheet, or once its payment is
   * signed, its detail.
   */
  openReceived(request: PaymentRequest): void
  remind(id: string): void
  remindState(id: string, remindedAt?: number): RemindState
  shareLink(url: string, text: string): void
  copyLink(id: string, url: string): void
  /** A request link's address to copy: its short link once published, else its full one. */
  requestUrl(request: PaymentRequest): string | undefined
  /** The page's network, which names the short-link host. */
  network: Network
  /** The origins a row's shared link opens on. */
  links: LinkOrigins
  /** The profile's L1. */
  l1ChainId: number
  /** A bridge chain's name from the profile; empty for a chain it does not list. */
  chainName(chainId: number): string
  copiedLinkId: string | null
  registration?: RegistrationDepositEntry
  /** The price of the holding a move is in, once read. */
  movePrice(holdingId: string | undefined): HoldingPrice | undefined
  /** What values an upgrade run in its credited asset. */
  upgradePricing: UpgradePricing
  /** The decimals of the row a deposit of `token` settles on. */
  depositDecimals(token: string | undefined): number | undefined
  /** The symbol `record` counts in, when it settles in an investing asset's token. */
  depositUnit(
    record: Pick<SipaDeposit, "rowToken" | "tokenAddress" | "tokenSymbol">,
  ): string | undefined
  /** The symbol `record` counts in, when it burned an investing asset's token. */
  withdrawalUnit(
    record: Pick<WithdrawalRecord, "deployment" | "executorUnwrap">,
  ): string | undefined
  savingsEta(move: MoveRecord, burn?: WithdrawalRecord): SavingsMoveEta | undefined
  /** A trade's row, in its asset's words; undefined for a Savings move and until the asset is read. */
  orderRow(item: MoveItem): InvestOrderWords | undefined
  /** The exit a stalled move offers, and the sheet that runs it. */
  moveExit(item: MoveItem): { offer: "finalize" | "run" | "recover"; start(): void } | undefined
}

// Kept across hot updates: a re-run module's new context would leave mounted rows outside its host.
const hot = import.meta.hot?.data as { hostContext?: Context<ActivityHost | null> } | undefined
const HostContext = hot?.hostContext ?? createContext<ActivityHost | null>(null)
if (hot) hot.hostContext = HostContext

export function useActivityHost(): ActivityHost {
  const host = useContext(HostContext)
  if (!host) throw new WalletError("invariant", "useActivityHost needs an ActivityDetailHost")
  return host
}

/**
 * Share sheet where the browser has one, and a copy where it has none or refuses one; the person
 * closing the sheet ends it. False when the link went nowhere.
 */
async function shareLink(url: string, text: string): Promise<boolean> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ text, url })
      return true
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return true
    }
  }
  return writeClipboard(url)
}

/**
 * Owns every detail and exit sheet a feed row opens, and the router deep links into them, so Home,
 * Activity and Requests share one path. Exit sheets outlive the row they came from.
 */
export function ActivityDetailHost({
  children,
  rows,
}: {
  children: ReactNode
  /** The activity rows the feed lists; Home's newest rows by default. */
  rows?: ReadonlyStore<RecordSet<Transaction>>
}) {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const pauseForMove = useBalanceMovingPause(session)
  const tokenAddress = useStore(session.mainToken)?.address
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const accountAddress = useStore(session.identity, (i) => i.value?.address)
  const { contacts } = useContactDirectory()
  const paylinkDeps = usePaylinkDeps(session)
  const demoMode = useDemoMode()
  const { checkAgain } = useWithdrawals(session)
  const holdingPrices = useHoldingPrices(session)
  const movePrice = (holdingId: string | undefined) =>
    holdingId === undefined ? undefined : holdingPrices.get(holdingId)
  const settleTask = session.tasks.settleMoves
  const recoverable = useStore(session.recoverableRails)
  const runnable = useStore(session.runnableRails)
  const depositTokens = useDepositTokens(session)
  const assetUnits = useAssetUnits(session)
  const upgradePricing = useStore(session.upgradePricing)
  const timing = useSavingsMoveTiming(session)
  const spotAssets = useSpotAssets(session)
  const { wallClock } = useSession().page
  const now = useStore(wallClock)
  const registrationDeposit = useRegistrationDepositEntry(session, {
    detecting: DETECTING_AMOUNT,
    formatTokenAmount,
  })
  const savedWallets = useSavedL1Wallets(Infinity)
  const location = useLocation()
  const routerState = location.state as RouterState | null
  const openPasskeys = routerState?.openPasskeys
  const [sheet, setSheet] = useState<Sheet>(null)
  const detail = sheet && "detail" in sheet ? sheet.detail : undefined
  // A row outside the listed rows stays watched by its hash while its sheet is open.
  const shownHash = detail?.kind === "tx" ? rowHash(detail.item) : undefined
  const { feed, registrations, handle } = useFeed({
    registration: registrationDeposit
      ? { sipaAddress: registrationDeposit.sipaAddress, ts: registrationDeposit.ts }
      : undefined,
    // A demo page has no paylink kit, but its chain clock dates its links' Cancel and Reclaim.
    chainTime: !!paylinkDeps || demoMode.active(),
    account: paylinkDeps && accountAddress,
    rows,
    txHash: routerState?.openTxHash ?? shownHash,
  })
  const notice = sheet && "detail" in sheet ? sheet.notice : undefined
  const backRun = sheet && "detail" in sheet ? sheet.backRun : undefined
  const back = backRun ? () => setSheet({ detail: { kind: "upgradeRun", id: backRun } }) : undefined
  const exit = sheet && "exit" in sheet ? sheet.exit : undefined
  const close = useCallback(() => setSheet(null), [])
  const addMoneyFor = useAddMoneyFor<Sheet>(setSheet)
  const sweep = session.paylinkSweep
  const open = useCallback(
    (target: DetailTarget) => {
      // A request link opens its page, as a split does.
      if (target.kind === "requestLink")
        return navigate(`/request-links/${encodeURIComponent(target.id)}`)
      // A sent link's sheet asks the chain whether it was claimed since the last sweep.
      if (target.kind === "tx" && target.item.kind === "link") sweep.recheck()
      const running =
        target.kind === "withdrawal" &&
        feed.items.some((i) => i.kind === "withdrawal" && i.id === target.id && i.running)
      setSheet(running ? { passkeys: {} } : { detail: target })
    },
    [sweep, feed.items, navigate],
  )
  const regs = { records: registrations, handle }

  // Desktop has no useful share sheet, so a sent link's row copies; the row's id keys the "Copied!"
  // beat, so it shows on the one row that was clicked.
  const linkCopy = useScreenFlow(session.page, () =>
    openCopyFlow({ clock: session.page, write: writeClipboard }),
  )
  const copiedLinkId = useStore(linkCopy.state, (s) => s.copied?.key ?? null)
  const copyLink = linkCopy.copy

  const { remind, stateOf } = useRemind(
    session,
    tokenAddress,
    import.meta.env.DEV && session.page.demo.active(),
  )
  const requests = feed.csv.requests
  const requestById = (id: string) => requests.find((r) => r.id === id)
  const { details: payWays } = usePayWays(session)
  const send = (request: PaymentRequest) =>
    guard("send", () => setSheet({ payRequest: request.id }))
  const sending = useStore(session.reads.transfers)
  const paying = useStore(session.reads.paying)
  const openReceived = (request: PaymentRequest) =>
    linkSharePaid(request, [sending, paying], request.id)
      ? open({ kind: "paidRequest", id: request.id })
      : send(request)
  const decline = (id: string) =>
    void declineRequestById(session, id).catch((cause: unknown) =>
      session.page.platform.errors.report(
        new WalletError("request.undeclined", id, { cause }),
        "activity:decline",
      ),
    )
  const savingsEta = (move: MoveRecord, burn?: WithdrawalRecord) =>
    timing ? savingsMoveEta(move, burn, timing, now) : undefined
  /**
   * The token a recovery pays: a vault's share, or an investing asset under the name Investments
   * shows.
   */
  const recoveryPrice = (holdingId: string) => {
    const spot = spotAssets?.find((asset) => asset.id === holdingId)
    return (
      holdingPrices.get(holdingId) ??
      (spot && {
        shareSymbol: assetSymbol(session.page.config.investCopy, spot.id),
        shareDecimals: spot.decimals,
      })
    )
  }
  const orderRow = (item: MoveItem) => {
    const asset = item.trade && spotAssets?.find((spot) => spot.id === item.move.holdingId)
    if (!asset) return undefined
    const symbol = assetSymbol(session.page.config.investCopy, asset.id)
    const row = investOrderRow({
      move: item.move,
      state: item.state,
      asset: { symbol, decimals: asset.decimals },
    })
    return investOrderWords(row, item.move, symbol, savingsEta(item.move, item.burn))
  }
  const moveExit = (item: MoveItem) => {
    const { move, burn } = item
    const rail = {
      recoverable: selectMoveRecoverable(move, recoverable),
      runnable: runnable.has(move.rail),
    }
    const offer = moveExitOffer(item, rail, now)
    if (offer === null) return undefined
    const exit: Exit =
      offer === "finalize" && burn
        ? { kind: "withdrawal", record: burn, savings: move.direction === "out" && !item.trade }
        : { kind: "skyEscrow", move, burn, run: offer === "run" }
    return { offer, start: () => setSheet({ exit }) }
  }

  const exitFor = (record: WithdrawalRecord, offer: WithdrawalExit): Exit =>
    offer.kind === "finalize"
      ? { kind: "withdrawal", record }
      : { kind: "swap", record, reason: offer.reason }
  const depositExit = (record: SipaDeposit, processing?: SipaProcessingState) => {
    const offer = depositDetailOffer(record, {
      processing,
      registration: registrationFor(regs, record.sipaAddress),
      now,
    })
    if (!offer) return
    setSheet({ exit: { kind: "deposit", record, ...offer } })
  }

  // A just-created paylink or a tapped notification lands here with its row key in router state;
  // open its detail once the row exists, then clear the state so a back or refresh doesn't reopen it.
  // A split's link sends its share the same way.
  const linkShare = routerState?.openLinkShare
  const routed: Sheet | undefined = linkShare ? { linkShare } : routedDetail(feed, routerState)

  const host: ActivityHost = {
    feed,
    open,
    depositExit: (item) => depositExit(item.record, item.processing),
    withdrawalExit: (record, offer) => setSheet({ exit: exitFor(record, offer) }),
    oldVersionExit: (record, refund) => setSheet({ exit: { kind: "oldVersion", record, refund } }),
    // Straight to the confirm sheet: the row's own status put the button there. A claim that beat
    // it spends the same nullifier, and that revert has its own copy.
    linkRecovery(item) {
      const row = rowView(item, session.page.now())
      const fragment = row.paylink ? linkFragmentOf(row.paylink) : null
      const { creatorAction: action, paylinkRow } = row
      if (!action || !fragment || !paylinkRow) return
      pauseForMove(() =>
        setSheet({
          exit: {
            kind: "linkRecovery",
            action,
            fragment,
            amount: usdFigure(formatUnits(item.amount.atomic, item.amount.decimals)),
            createdMs: row.timestampMs,
            untilClaimableSec: paylinkRow.untilClaimable,
            refundableUntilSec: paylinkRow.refundableUntil,
          },
        }),
      )
    },
    checkAgain: (hash) => void checkAgain(hash),
    decline,
    send,
    openReceived,
    remind,
    remindState: stateOf,
    shareLink: (url, text) =>
      void shareLink(url, text).then((shared) => {
        if (!shared)
          session.page.platform.errors.report(
            new WalletError("share.linkUncopied"),
            "activity:share",
          )
      }),
    copyLink: (id, url) => void copyLink(id, url),
    requestUrl: (request) =>
      request.shortLink ??
      buildRequestShareUrl(
        request,
        handle ?? "",
        requestLinkOrigin(window.location.origin, session.network),
      ) ??
      undefined,
    network: session.network,
    links: session.page.platform.links,
    l1ChainId: session.page.config.l1ChainId,
    chainName: (chainId) =>
      acrossBridge(session.page.config)?.chains.find((c) => c.chainId === chainId)?.name ?? "",
    copiedLinkId,
    registration: registrationDeposit ?? undefined,
    movePrice,
    upgradePricing,
    depositDecimals: (token) => settlementDecimals(depositTokens, token),
    depositUnit: (record) => depositUnit(assetUnits, record),
    withdrawalUnit: (record) => withdrawalUnit(assetUnits, record),
    savingsEta,
    orderRow,
    moveExit,
  }

  const withdrawalRecord = (localId: string) =>
    feed.bridge.flatMap((i) =>
      i.kind === "bridge.withdrawal" && i.record.localId === localId ? [i.record] : [],
    )[0]
  const depositItem = (id: string) => depositDetailItem(feed.bridge, id)
  const burns = feed.savingsCsv.burns
  const moveItem = (id: string) => findMoveItem([...feed.items, ...feed.savings.items], id)

  const modal = (): ReactNode => {
    if (exit) return exitModal(exit)
    const addMoney = (amountAtomic: bigint) => {
      close()
      addMoneyFor(sheet, amountAtomic)
    }
    if (sheet && "payRequest" in sheet)
      return <SharePaySheet requestId={sheet.payRequest} onClose={close} onAddMoney={addMoney} />
    if (sheet && "linkShare" in sheet)
      return <SharePaySheet linkShare={sheet.linkShare} onClose={close} onAddMoney={addMoney} />
    // A bell entry opens the sheet through router state, which closing it clears, so a back or
    // refresh doesn't reopen it.
    const passkeys = sheet && "passkeys" in sheet ? sheet.passkeys : openPasskeys ? {} : undefined
    if (passkeys) {
      const { back } = passkeys
      const leave = openPasskeys ? () => navigate(".", { replace: true, state: null }) : close
      return (
        <PasskeysSheet from="activity" onClose={back ? () => open(back) : leave} onLeave={leave} />
      )
    }
    if (!detail) return null
    switch (detail.kind) {
      case "tx": {
        // The sheet follows its row as it settles: its id moves from operation id to tx hash, and
        // a creator link's URL gains the tx; the link's record id is what stays put.
        const linkId = (i: RowItem) => (i.kind === "link" ? i.link.id : undefined)
        const live =
          feed.items.find(
            (i): i is RowItem =>
              (i.kind === "tx" || i.kind === "link") &&
              (i.id === detail.item.id ||
                (!!linkId(detail.item) && linkId(i) === linkId(detail.item))),
          ) ?? detail.item
        const row = rowView(live, now)
        return (
          <TxDetailModal
            row={row}
            note={txNoteFor(row, [...requests])}
            notice={detailNoticeFor(notice, row)}
            onClose={close}
          />
        )
      }
      case "withdrawal": {
        const group = feed.groups.find((g) => g.groupId === detail.id)
        if (group)
          return (
            <FreshWithdrawalDetailModal
              group={group}
              now={now}
              notice={detailNoticeFor(notice, { phase: worstWithdrawalPhase(group) })}
              onViewLeg={(record) => open({ kind: "withdrawal", id: record.localId })}
              onClose={close}
            />
          )
        const record = withdrawalRecord(detail.id)
        if (!record) return null
        const hash = record.l2TxHash
        const offer = withdrawalExit(record, now)
        // Only the feed item carries these: they read records the bridge list hides.
        const item = feed.items.flatMap((i) =>
          i.kind === "withdrawal" && i.id === record.localId ? [i] : [],
        )[0]
        const recovery = item?.recovery
        const fee = item?.fee
        const intent = item?.intent
        return (
          <WithdrawalDetailModal
            record={record}
            now={now}
            intent={intent}
            amount={withdrawalHeroAmount(
              record,
              fee?.amount ?? item?.cost,
              withdrawalUnit(assetUnits, record),
            )}
            unit={withdrawalUnit(assetUnits, record)}
            fee={fee}
            added={item?.added}
            running={item?.running}
            recovery={recovery}
            onOpenPasskeys={
              (recovery ? recovery.state !== "recovered" : item?.running)
                ? () => setSheet({ passkeys: { back: detail } })
                : undefined
            }
            notice={detailNoticeFor(notice, record)}
            onClose={close}
            onCheckAgain={
              isWithdrawalDelayed(record, now) && hash
                ? () => {
                    close()
                    void checkAgain(hash)
                  }
                : undefined
            }
            exit={
              offer
                ? {
                    title: exitTitle(offer),
                    onStart: () => setSheet({ exit: exitFor(record, offer) }),
                  }
                : undefined
            }
          />
        )
      }
      case "upgradeBatch": {
        const batch = feed.bridge.flatMap((i) =>
          i.kind === "upgrade.batch" && `${i.batch.run}/${i.batch.id}` === detail.id
            ? [i.batch]
            : [],
        )[0]
        return batch ? (
          <UpgradeBatchDetailModal batch={batch} onBack={back} onClose={close} />
        ) : null
      }
      case "upgradeRun": {
        const run = feed.upgradeRuns.find((r) => r.run === detail.id)
        return run ? (
          <UpgradeRunDetailModal
            run={run}
            now={now}
            title={upgradeRunTitle[upgradeRunAccount(session.page.config, run.run)]}
            pricing={upgradePricing}
            onViewDeposit={(deposit) =>
              setSheet({
                detail: { kind: "deposit", address: deposit.sipaAddress },
                backRun: run.run,
              })
            }
            onViewBatch={(batch) =>
              setSheet({
                detail: { kind: "upgradeBatch", id: `${batch.run}/${batch.id}` },
                backRun: run.run,
              })
            }
            onClose={close}
          />
        ) : null
      }
      case "deposit": {
        const item = depositItem(detail.address)
        if (!item) return null
        const { record, processing } = item
        const offer = depositDetailOffer(record, {
          processing,
          registration: registrationFor(regs, record.sipaAddress),
          now,
        })
        const bridgeIn = feed.items.flatMap((i) =>
          i.kind === "deposit" && i.record.sipaAddress === record.sipaAddress && i.bridgeIn
            ? [i.bridgeIn]
            : [],
        )[0]
        const funder =
          bridgeIn &&
          savedWallets.find((w) => w.address.toLowerCase() === bridgeIn.depositor.toLowerCase())
        return (
          <DepositDetailModal
            session={session}
            readsFills={readsBridgeFills(session.page.config)}
            record={record}
            unit={depositUnit(assetUnits, record)}
            bridgeIn={
              bridgeIn && {
                record: bridgeIn,
                walletName: funder?.name,
                chainName: acrossBridge(session.page.config)?.chains.find(
                  (c) => c.chainId === bridgeIn.originChainId,
                )?.name,
                label: bridgeTokenLabel(
                  session.page.config,
                  "in",
                  bridgeIn.originChainId,
                  bridgeIn.symbol,
                ),
              }
            }
            registrationTag={registrationTagForDeposit(regs, record)}
            exit={
              offer
                ? {
                    title: offer.action === "sweep" ? copy.action.sweep : copy.action.recover,
                    sweep: offer.canSweep,
                    onStart: () => depositExit(record, processing),
                  }
                : undefined
            }
            notice={notice?.text}
            onBack={back}
            onClose={close}
          />
        )
      }
      case "savings": {
        const item = moveItem(detail.id)
        if (!item) return null
        const { move, burn } = item
        const offer = moveExit(item)
        const order = orderRow(item)
        return (
          <SavingsMoveDetailModal
            move={move}
            state={item.state}
            burn={burn}
            price={holdingPrices.get(move.holdingId)}
            into={movePrice(move.intoHoldingId)}
            eta={savingsEta(move, burn)}
            onCheckAgain={settleTask ? () => void session.wake(settleTask) : undefined}
            order={
              order && {
                ...order,
                from: tradeCopy[order.side].from,
                to: tradeCopy[order.side].to,
              }
            }
            exit={
              offer && {
                title:
                  order && offer.offer === "recover"
                    ? orderCopy.recover
                    : {
                        finalize: copy.action.finalize,
                        run: copy.action.runMove,
                        recover: copy.action.recover,
                      }[offer.offer],
                onStart: offer.start,
              }
            }
            onWithdraw={() => navigate("/withdraw")}
            onClose={close}
          />
        )
      }
      case "requestLink": {
        const request = requestById(detail.id)
        const way = payWays?.methods.find((m) => m.id === request?.claimedPaid?.method)
        return request ? (
          <SharePaylinkModal
            request={request}
            requesterTag={handle ?? ""}
            paidBy={
              payerForPaidLink(request, feed.csv.transactions, contacts)?.displayName ??
              (way && payWayName(way))
            }
            onCancel={() => open({ kind: "cancelLink", id: request.id })}
            onClose={close}
          />
        ) : null
      }
      case "bridgeIn":
        return <BridgeInDetailModal id={detail.id} onClose={close} />
      case "cancelLink":
        return <CancelRequestLinkModal requestId={detail.id} onClose={close} />
      case "cancelRequest":
        return <RequestDetailModal requestId={detail.id} initialStep="confirm" onClose={close} />
      case "paidRequest":
        return <RequestDetailModal requestId={detail.id} onClose={close} />
      case "sentRequest":
        return (
          <RequestDetailModal
            requestId={detail.id}
            remind={stateOf(detail.id, requestById(detail.id)?.remindedAt)}
            onRemind={() => remind(detail.id)}
            onClose={close}
          />
        )
      case "incomingRequest": {
        // Closes when its row is hidden, so it offers no Send.
        const shown = feed.items.some(
          (i) => i.kind === "request" && i.role === "incoming" && i.id === detail.id,
        )
        const request = requestById(detail.id)
        return shown && request ? (
          <IncomingRequestDetailModal
            request={request}
            savedName={savedTagName(request.contactTag, contacts)}
            now={now}
            onClose={close}
            onDecline={() => {
              close()
              decline(request.id)
            }}
            onSend={() => {
              close()
              send(request)
            }}
          />
        ) : null
      }
    }
  }

  const exitModal = (sheet: Exit): ReactNode => {
    switch (sheet.kind) {
      case "deposit":
        return (
          <DepositExitModal
            record={sheet.record}
            reason={sheet.reason}
            canSweep={sheet.canSweep}
            sweepable={sheet.sweepable}
            onClose={close}
          />
        )
      case "linkRecovery":
        return (
          <LinkRecoverModal
            action={sheet.action}
            deps={paylinkDeps}
            fragment={sheet.fragment}
            amount={sheet.amount}
            createdMs={sheet.createdMs}
            untilClaimableSec={sheet.untilClaimableSec}
            refundableUntilSec={sheet.refundableUntilSec}
            onClose={close}
          />
        )
      case "withdrawal":
        return (
          <WithdrawalExitModal
            record={sheet.record}
            deployment={
              sheet.savings && walletBuilt
                ? () => moveFinalizeDeployment(session, sheet.record)
                : undefined
            }
            onClose={close}
          />
        )
      case "skyEscrow":
        return (
          <SwapExitModal
            record={sheet.burn && (burns.get(sheet.burn.localId) ?? sheet.burn)}
            move={{
              record: moveItem(sheet.move.id)?.move ?? sheet.move,
              run: sheet.run,
              price: recoveryPrice(sheet.move.holdingId),
            }}
            reason="stuck"
            pace={session.page.pace}
            onClose={close}
          />
        )
      case "oldVersion":
        return (
          <OldVersionRefundExitModal record={sheet.record} refund={sheet.refund} onClose={close} />
        )
      case "swap":
        return (
          <SwapExitModal
            record={burns.get(sheet.record.localId) ?? sheet.record}
            reason={sheet.reason}
            pace={session.page.pace}
            onClose={close}
          />
        )
    }
  }

  // An incoming request's sheet stays closed if its row comes back.
  const incomingGone =
    detail?.kind === "incomingRequest" &&
    !feed.items.some((i) => i.kind === "request" && i.role === "incoming" && i.id === detail.id)
  if (incomingGone) close()

  return (
    <HostContext.Provider value={host}>
      {children}
      {registrationDeposit?.detail && (
        <RegistrationDepositDetailModal {...registrationDeposit.detail} />
      )}
      {modal()}
      {routed && (
        <Opened
          key={location.key}
          fire={() => {
            setSheet(routed)
            navigate(".", { replace: true, state: null })
          }}
        />
      )}
    </HostContext.Provider>
  )
}
