import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  addressShareDecision,
  isUnfundedSipaDeposit,
  maximumCreditAtomic,
  maximumSendAtomic,
  maximumSendForCapacity,
  SIPADepositStore,
  type AddressRoute,
  type SIPADepositRecord,
  useAztecContext,
  useCachedRecords,
  useContractServiceContext,
} from "@obsidion/front-core"
import { quotedDepositFee } from "@obsidion/core/constants"
import { GradientText, Icon, Spinner } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { useUserFlowActive } from "../provingGate"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { useCopy } from "../../ui/hooks"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { shortAddr, usdFigure } from "../../ui/format"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useRegistrationEscalated, useTagPresentationPending } from "../onboarding/webRegistration"
import { RegistrationPendingError } from "../onboarding/registrationRail"
import { buildErc20TransferUriWithoutAmount } from "../requests/eip681"
import { DepositFromWalletModal, type SentDeposit } from "./DepositFromWalletModal"
import { DepositQrSheet } from "./DepositQrSheet"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { isDemoMode } from "../../dev/demoFlag"
import { DepositDetailModal } from "../../ui/screens/DepositDetailModal"
import {
  depositTokensFor,
  loadDepositDisplayFacts,
  type DepositDisplayFacts,
  type DepositTokenOption,
} from "./loadDepositFacts"
import { sentDepositRecord } from "./sentDepositRecord"
import { AddressLimits, AddressLimitsDetail, tokenAmountLabel } from "./AddressLimits"
import { ADDRESS_RECHECK_NOTE, AddressCapacityPanel, capacityShareWarning } from "./AddressCapacity"
import { WalletAboutLimitsSheet } from "../limits/AboutLimitsSheet"
import { sourceFromTarget } from "../limits/capacitySources"
import type { LimitsTopic } from "../limits/aboutLimitsView"
import { targetEligibility, useTargetCapacity } from "./targetCapacity"
import { fundingCapacityView } from "./fundingCapacity"
import { useL1Wallet } from "./l1Wallet"
import { readL1TokenBalance } from "./l1DepositTokenBalance"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { isOneTimeAddressWarningHidden, OneTimeAddressWarning } from "./OneTimeAddressWarning"
import {
  DepositPrivacyDisclaimer,
  isDepositPrivacyDisclaimerHidden,
} from "./DepositPrivacyDisclaimer"
import { getSipaDepositGateway, type DepositAddress, type DepositStage } from "./sipaGateway"
import { AddressesPublishingError, addressesPublishing } from "./addressesPublishing"
import { getBroadcastLedger } from "../broadcasts/broadcasts"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { BroadcastStatusRow } from "../broadcasts/BroadcastStatusRow"
import {
  clearUnresolvedSend,
  holdUnresolvedSend,
  readUnresolvedSend,
  UnresolvedSendHeldError,
  type UnresolvedSendState,
} from "./unresolvedSend"
import { depositValuation } from "./depositValuation"
import ethIcon from "../../assets/deposit/ethereum.webp"
import connectIcon from "../../assets/deposit/eth-fill.svg"

const PREPARING_NOTE = "Getting your fresh deposit address ready."

/** Shown, unfunded addresses still publishing above which the screen waits instead of deriving. */
const PUBLISHING_LIMIT = 2

/** How often the address on screen is checked for a transfer nobody told us about. */
const FUNDING_POLL_MS = 10_000

/**
 * The address this screen holds. `publishing`: its broadcast has not landed. It shows, copies and
 * funds all the same: the broadcast ledger publishes it, and funds wait at the address until then.
 */
type ShownAddress = DepositAddress & { publishing?: boolean }

/** Map raw errors to something a user can act on (esp. the stale-identity resolve revert). */
function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/UserNotFound|User not found/i.test(msg)) {
    return "This @tag isn't registered on the current network — your saved login is likely from a previous deployment. Clear site data and claim again."
  }
  return msg
}

/** The Fee row while the quote is still being read. */
export const QUOTE_PENDING = "Checking\u2026"

/** What to do when the fee read failed and the funding controls are held. */
export const FEE_UNAVAILABLE_NOTE = "Use Retry above to load the fee and continue."

/**
 * Deposit: generate a single-use SIPA address for THIS wallet's `<tag>.<ensDomain>` and hand it to
 * the user (copy / QR) or funds it from a connected wallet. Anything sent there is discovered and
 * credited automatically by the SIPA sync loop mounted in WalletGate.
 */
export function DepositScreen() {
  const navigate = useNavigate()
  const handle = loadWalletIdentity()?.handle
  // The gate is effectful, not cosmetic: while the registration is unconfirmed, deriving and
  // publishing a deposit address for a name that may be lost must not happen at all.
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const gateway = getSipaDepositGateway()
  const { l1ChainId, l1RpcUrl, network, oxideProfile } = getConfig()
  const manifestUrl = oxideProfile.manifestUrl

  const [deposit, setDeposit] = useState<ShownAddress>()
  const [generating, setGenerating] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [capped, setCapped] = useState(false)
  const busy = useUserFlowActive()
  const l1 = useL1Wallet({ expectedChainId: l1ChainId, rpcUrl: l1RpcUrl })
  // Desktop launcher: no wallet extension, the transfer is approved in the default browser.
  const bridgeMode = isDesktopL1SubmitActive()
  const canFund = bridgeMode || !!l1.account
  // The one-time-address warning fronts every copy / QR until the user checks "Don't show this
  // again" and confirms. "Got it" continues to the QR when that was the intent, otherwise dismisses.
  // `qr-copy`: Copy inside the open QR sheet, which repeats only the capacity warning.
  const [warning, setWarning] = useState<"copy" | "qr" | "qr-copy">()
  const [showQr, setShowQr] = useState(false)
  // A phone cannot scan its own screen, so the QR is offered on desktop only.
  const phone = usePhoneLayout()
  const [fundOpen, setFundOpen] = useState(false)
  const [aboutLimits, setAboutLimits] = useState<LimitsTopic>()
  // A funding click made while disconnected, waiting on the wallet the picker is asking for.
  const [fundOnConnect, setFundOnConnect] = useState(false)
  // A desktop send may have been approved without a known hash: that address may still be funded, so
  // new funding waits until funds reach it or the user starts again.
  const unresolvedScope = loadWalletIdentity()?.address ?? "unknown"
  const [hold, setHold] = useState<UnresolvedSendState>(() =>
    readUnresolvedSend(network, unresolvedScope),
  )
  const unresolved = hold.status === "held" ? hold.send : undefined
  const [holdError, setHoldError] = useState(false)
  const [discovered, setDiscovered] = useState<SIPADepositRecord>()
  // After the wallet broadcasts a deposit the detail sheet tracks it: a client-side `funding` view
  // until event discovery creates the store record, then that record as it advances.
  const [sent, setSent] = useState<SentDeposit>()
  const depositStore = useMemo(() => SIPADepositStore.get(webStorage), [])
  const { records } = useCachedRecords(depositStore)
  const stored = sent
    ? records.find((r) => r.sipaAddress.toLowerCase() === sent.address.toLowerCase())
    : undefined
  // The user's explicit choice; the hold stays until the saved marker is really gone.
  const startNewDeposit = useCallback(() => {
    clearUnresolvedSend(network, unresolvedScope).then(
      () => {
        setHoldError(false)
        setHold({ status: "none" })
      },
      () => setHoldError(true),
    )
  }, [network, unresolvedScope])
  // Funds reached the address the unresolved send was going to: show that deposit. A published
  // address already has an unfunded record from discovery, which proves nothing.
  useEffect(() => {
    if (!unresolved) return
    const record = records.find(
      (r) =>
        r.sipaAddress.toLowerCase() === unresolved.address.toLowerCase() &&
        !isUnfundedSipaDeposit(r),
    )
    if (!record) return
    // The funded record ends the hold; a marker left behind ends the same way on the next mount.
    clearUnresolvedSend(network, unresolvedScope).catch((err: unknown) =>
      console.warn("[deposit] could not remove the unresolved send", err),
    )
    setHold({ status: "none" })
    setDiscovered(record)
  }, [unresolved, records, network, unresolvedScope])
  const tokens = depositTokensFor(network)
  const [token, setToken] = useState<DepositTokenOption>(tokens[0])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [disclaimer, setDisclaimer] = useState(() => !isDepositPrivacyDisclaimerHidden())
  const [facts, setFacts] = useState<DepositDisplayFacts>()
  const [factsFailed, setFactsFailed] = useState(false)
  const [factsAttempt, setFactsAttempt] = useState(0)
  const fee = facts?.fee
  const manifestToken = facts?.token
  const sentRecord = sent ? sentDepositRecord(sent, stored, l1ChainId, facts) : undefined
  const { copied, copy } = useCopy()
  // Without the fee nothing may be funded: the wallet path would charge amount + 0 while the sweep
  // still takes the real fee. Show/Copy/Deposit stay disabled until it loads.
  const quoteFailed = fee == null && factsFailed
  const quoteLoading = fee == null && !factsFailed
  const reloadFacts = () => setFactsAttempt((n) => n + 1)

  useEffect(() => {
    fireEvent("deposit_sheet_opened")
  }, [])

  // Both halves of the quote are per-deployment immutables, so the read is redone only on Retry
  // and when the deployment behind it changes.
  useEffect(() => {
    let stale = false
    setFactsFailed(false)
    void loadDepositDisplayFacts()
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
  }, [factsAttempt, l1RpcUrl, l1ChainId, manifestUrl])

  // Dev demo: the fixture address stands in for a derived one. `import.meta.env.DEV` is a
  // build-time literal, so a production build drops this body and the dynamic import with it.
  useEffect(() => {
    if (!import.meta.env.DEV || !isDemoMode() || claiming || deposit || !handle) return
    let stale = false
    void import("../../dev/demoDeposit")
      .then(({ demoDepositAddress }) => {
        if (!stale) setDeposit(demoDepositAddress(handle))
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [claiming, deposit, handle])

  // One resolve at a time: a second would derive, and owe a proof for, an address nobody sees.
  const resolving = useRef<Promise<boolean> | null>(null)
  const resolveAddress = useCallback((): Promise<boolean> => {
    if (!handle || !obsidionWallet || !contractService || claiming) return Promise.resolve(false)
    if (resolving.current) return resolving.current
    setGenerating(true)
    setResolveFailed(false)
    setCapped(false)
    const elapsed = lapTimer()
    const stageLap = lapTimer()
    let sawResolving = false
    fireEvent("address_resolve_started", { fresh: false })
    const onStage = (next: DepositStage) => {
      if (next === "resolving") sawResolving = true
      fireEvent("deposit_resolve_stage", { stage: next, prev_stage_ms: stageLap() })
    }
    const run = (async () => {
      const next = await gateway.depositAddress(obsidionWallet, contractService, handle, {
        onStage,
        publishingLimit: PUBLISHING_LIMIT,
      })
      fireEvent("address_resolve_succeeded", {
        duration_ms: elapsed(),
        cached: !sawResolving,
        fresh: false,
      })
      const { publish, owe } = next
      setDeposit({ address: next.address, name: next.name, owe, publishing: !!publish })
      fireEvent("deposit_address_shown", { pooled: !publish })
      if (publish) {
        const publishLap = lapTimer()
        // The ledger keeps it owed whatever this reports; the status row shows where it stands.
        void publish().then(
          () => {
            fireEvent("address_published", { duration_ms: publishLap() })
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
        if (e instanceof AddressesPublishingError) {
          setCapped(true)
          return false
        }
        fireEvent("address_resolve_failed", { duration_ms: elapsed(), code: failureCode(e) })
        showReportableError(e, "deposit:resolve", { message: friendlyError(e) })
        setResolveFailed(true)
        return false
      })
      .finally(() => {
        resolving.current = null
        setGenerating(false)
      })
    resolving.current = run
    return run
  }, [gateway, handle, obsidionWallet, contractService, claiming])

  // The address appears on open: one nobody was shown from the pool, else a fresh derivation. While
  // a sent deposit's detail is open, the next address waits for the user to come back to the sheet.
  useEffect(() => {
    if (claiming || deposit || capped || resolveFailed || busy || sent) return
    if (hold.status !== "none" || !handle || !obsidionWallet || !contractService) return
    void resolveAddress()
  }, [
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
  useEffect(() => {
    if (!capped) return
    const ledger = getBroadcastLedger()
    return ledger.onListChanged((jobs) => {
      if (addressesPublishing(jobs, getActiveStorageId()) < PUBLISHING_LIMIT) setCapped(false)
    })
  }, [capped])

  /** Open the funding sheet. Funding needs the address the user is shown, so derive one first. */
  const beginFunding = useCallback(() => {
    if (fee == null || claiming) return
    // The sheet moves the wallet's money, so it opens only for an address whose broadcast landed.
    if (deposit) return void setFundOpen(true)
    if (!generating) void resolveAddress().then((ok) => ok && setFundOpen(true))
  }, [fee, deposit, generating, resolveAddress, claiming])

  // `l1.connect` only opens the wallet picker; the account lands renders later, so the click that
  // asked to fund would otherwise stop at "Wallet connected" and need a second one. A picker that
  // closes without a wallet takes the click with it, so a wallet connecting on its own later does
  // not find it waiting. A successful pick cannot close the picker ahead of its account: wagmi
  // stores the connection before RainbowKit reacts to it.
  useEffect(() => {
    if (!fundOnConnect) return
    if (canFund) {
      setFundOnConnect(false)
      beginFunding()
    } else if (!l1.pickerOpen) {
      setFundOnConnect(false)
    }
  }, [fundOnConnect, canFund, l1.pickerOpen, beginFunding])

  const shown = deposit
  const preparing = generating
  const ready = !!shown && !generating && fee != null
  const qrToken = token.address ?? manifestToken
  // Tokens other than the manifest token are swapped into it before the portal credits them.
  const swap = !!token.address
  const route: AddressRoute = {
    kind: "deposit",
    decimals: token.decimals,
    swap,
    feeAtomic: facts && quotedDepositFee(facts.sweepFeeAtomic, facts.fpcFundingCutAtomic),
  }
  const valuation = manifestToken && depositValuation(token, manifestToken, l1ChainId)
  const maxSend = maximumSendAtomic(route, valuation)
  const settlement = tokens[0]
  // The address on this screen is derived from the active deployment, so its bucket is the active one.
  const capacity = useTargetCapacity({ kind: "active" })
  const capacityEligibility = targetEligibility(capacity, { status: "unknown" })
  const capacityView = fundingCapacityView({
    eligibility: capacityEligibility,
    mode: "address",
    symbol: settlement.symbol,
    sentSymbol: token.symbol,
    exactCredit: !swap,
  })
  const capacityWarning = capacityShareWarning(addressShareDecision(capacityEligibility, false))
  const fitsNow =
    capacityEligibility.kind === "amount-unknown" && !capacityEligibility.zero
      ? maximumSendForCapacity(route, capacityEligibility.snapshot.availableAtomic, valuation)
      : undefined
  const fitsLabel =
    fitsNow !== undefined && maxSend !== undefined && fitsNow < maxSend
      ? tokenAmountLabel(fitsNow, token.decimals, token.symbol)
      : undefined
  const limits = (
    <>
      <AddressLimits onInfo={() => setAboutLimits("limit")} />
      <AddressCapacityPanel
        view={capacityView}
        onRetry={capacity.retry}
        detail={!swap && fitsLabel && `To fit current capacity, send at most ${fitsLabel}.`}
        onAboutLimits={() => setAboutLimits("capacity")}
      />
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
            Maximum send amount for current capacity unavailable: the {settlement.symbol} credited
            from {token.symbol} is set by the swap.
          </p>
        )}
        <p className="ww-about-limits__note">{ADDRESS_RECHECK_NOTE}</p>
      </>
    ),
  }

  // A third-party send leaves no local trace, and the sync loop's own funding read drops to a
  // five-minute lane once the address is ten minutes old — too slow for a screen someone is
  // watching. Leaving is the whole signal: the deposit shows itself in the activity feed.
  useEffect(() => {
    // The connected-wallet path is tracked by its own detail sheet, not by leaving.
    if (!shown || !qrToken || fundOpen || sent) return
    // The demo's fake L1 reports a balance for every address, which would read as
    // an instant external send.
    if (import.meta.env.DEV && isDemoMode()) return
    let cancelled = false
    // Terminal: overlapping slow reads can both settle funded before the navigation unmounts us.
    let funded = false
    // ponytail: only the picked token is watched; funding in another one still lands via the
    // sync loop's own read, just without closing the screen.
    const timer = setInterval(() => {
      void readL1TokenBalance(qrToken, shown.address)
        .then((balance) => {
          if (cancelled || funded || balance === 0n) return
          funded = true
          fireEvent("deposit_funded", {
            funding: "external",
            amount_bucket: amountBucket(balance, token.decimals),
          })
          navigate("/")
        })
        .catch((e) => {
          if (!cancelled) console.warn("[deposit] funding poll failed:", e)
        })
    }, FUNDING_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [shown, qrToken, fundOpen, sent, navigate, token.decimals])

  // The warning gates first use, and every use while capacity is zero or unconfirmed: the
  // clipboard is written on "Got it", not before.
  const warnBeforeSharing = () => !!capacityWarning || !isOneTimeAddressWarningHidden()
  const copyAddress = () => {
    if (warnBeforeSharing()) setWarning("copy")
    else void copy(shown!.address)
  }

  const showQrCode = () => {
    if (warnBeforeSharing()) setWarning("qr")
    else setShowQr(true)
  }

  return (
    <div className="ww-panel ww-deposit">
      <div className="ww-deposit__stealth">
        <GradientText size={24} weight={700}>
          Deposit
        </GradientText>

        {claiming ? (
          <div className="ww-deposit__note" style={{ width: "auto" }}>
            Your @tag is still being claimed — deposit addresses become available once it settles.{" "}
            {escalated ? "This is taking longer than usual." : "This usually takes about a minute."}{" "}
            {/* Web has no background re-sign — the claim page owns the status check. */}
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__link"
              onClick={() => navigate(handle ? `/claim/${handle}` : "/claim")}
            >
              Check on your claim
            </button>
          </div>
        ) : hold.status !== "none" ? (
          <div
            className="ww-deposit__unresolved"
            role="status"
            data-testid="deposit-send-unresolved"
          >
            {unresolved ? (
              <>
                <b>Waiting for your browser wallet</b>
                <p>
                  A transfer to {shortAddr(unresolved.address)} may still be sent from your browser
                  wallet. If it is, the deposit appears in your activity.
                </p>
              </>
            ) : (
              <>
                <b>Deposit state unavailable</b>
                <p>This browser's saved deposit state can't be read.</p>
              </>
            )}
            <p>New deposits are paused here so the same funds are not sent twice.</p>
            {holdError && (
              <p data-testid="deposit-send-unresolved-error">
                This browser couldn't update its saved state. Try again.
              </p>
            )}
            <div className="ww-deposit__unresolved-actions">
              <button
                type="button"
                className="zkm-btn-reset ww-deposit__link"
                onClick={() =>
                  unresolved
                    ? navigate("/activity")
                    : setHold(readUnresolvedSend(network, unresolvedScope))
                }
              >
                {unresolved ? "View activity" : "Check again"}
              </button>
              <button
                type="button"
                className="zkm-btn-reset ww-deposit__link"
                data-testid="deposit-send-unresolved-restart"
                onClick={startNewDeposit}
              >
                Start a new deposit
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ww-deposit__fields">
              <div className="ww-deposit__facts">
                <div className="ww-deposit__fact">
                  <span>Token</span>
                  <button
                    type="button"
                    className="zkm-btn-reset ww-deposit__pill"
                    aria-expanded={pickerOpen}
                    onClick={() => setPickerOpen((o) => !o)}
                  >
                    <img src={token.icon} alt="" width={16} height={16} />
                    {token.symbol}
                    <Icon name={pickerOpen ? "chevron-up" : "chevron-down"} size={16} />
                  </button>
                  {pickerOpen && (
                    <div className="ww-deposit__picker">
                      {tokens.map((t) => (
                        <button
                          key={t.symbol}
                          type="button"
                          className="zkm-btn-reset ww-deposit__picker-row"
                          aria-selected={t === token}
                          onClick={() => {
                            setToken(t)
                            setPickerOpen(false)
                          }}
                        >
                          <img src={t.icon} alt="" width={30} height={30} />
                          <span>
                            <b>{t.symbol}</b>
                            <small>1 {t.symbol} ≈ $1</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="ww-deposit__fact">
                  <span>Network</span>
                  <b>
                    <img src={ethIcon} alt="" width={16} height={16} />
                    Ethereum (ERC20)
                  </b>
                </div>
                <hr className="ww-divider" />
                <div className="ww-deposit__fact">
                  <span>Fee</span>
                  {quoteFailed ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <b>Unavailable</b>
                      <button
                        type="button"
                        className="zkm-btn-reset ww-deposit__link"
                        data-testid="deposit-facts-retry"
                        onClick={reloadFacts}
                      >
                        Retry
                      </button>
                    </span>
                  ) : (
                    <b data-testid="deposit-fee">
                      {fee ? usdFigure(fee) : quoteLoading ? QUOTE_PENDING : "—"}
                    </b>
                  )}
                </div>
                {quoteFailed && (
                  <p
                    className="ww-deposit__note"
                    data-testid="deposit-fee-unavailable"
                    style={{ width: "100%", textAlign: "left" }}
                  >
                    {FEE_UNAVAILABLE_NOTE}
                  </p>
                )}
              </div>
              <div className="ww-deposit__input">
                <span>Deposit address</span>
                {shown ? (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-deposit__addr"
                    data-testid="deposit-address"
                    disabled={!ready}
                    onClick={copyAddress}
                    title={shown.address}
                  >
                    {shortAddr(shown.address)}
                    <Icon name={copied ? "check" : "copy"} size={16} />
                  </button>
                ) : resolveFailed ? (
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-deposit__generate"
                    onClick={() => void resolveAddress()}
                  >
                    Retry
                  </button>
                ) : (
                  <span className="ww-deposit__generate" data-testid="deposit-address-pending">
                    <Spinner size={12} />
                  </span>
                )}
              </div>
              {shown?.publishing && <BroadcastStatusRow address={shown.address} />}
              {limits}
            </div>

            <div className="ww-deposit__actions">
              {!phone && (
                <button
                  type="button"
                  className={["zkm-btn-reset ww-deposit__btn", ready ? "zkm-pressable" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  disabled={!ready}
                  onClick={showQrCode}
                >
                  Show <Icon name="qr-code" size={24} />
                </button>
              )}
              <button
                type="button"
                className={["zkm-btn-reset ww-deposit__btn", ready ? "zkm-pressable" : ""]
                  .filter(Boolean)
                  .join(" ")}
                disabled={!ready}
                onClick={copyAddress}
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </div>

            <p className="ww-deposit__note">
              {capped
                ? new AddressesPublishingError().message
                : preparing
                ? PREPARING_NOTE
                : "Each time you open this screen, a new address is created. Use it only once for higher privacy."}
            </p>
          </>
        )}
      </div>

      {hold.status === "none" && (
        <>
          <div className="ww-deposit__or">
            <hr className="ww-divider" />
            <span>or</span>
            <hr className="ww-divider" />
          </div>

          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__connect"
            disabled={fee == null || claiming}
            onClick={() => {
              if (!canFund) {
                setFundOnConnect(true)
                return void l1.connect()
              }
              beginFunding()
            }}
          >
            <span className="ww-deposit__connect-icon">
              <img src={connectIcon} alt="" width={24} height={24} />
            </span>
            <span className="ww-deposit__connect-text">
              <b>
                {canFund
                  ? bridgeMode
                    ? "Deposit from your browser"
                    : "Wallet connected"
                  : "Connect your wallet"}
              </b>
              <span>
                {l1.account
                  ? shortAddr(l1.account)
                  : bridgeMode
                  ? "Approve the transfer in your browser"
                  : "Use Rainbow, MetaMask, Rabby, or WalletConnect"}
              </span>
            </span>
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          </button>
          {l1.account && (
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__disconnect"
              onClick={l1.disconnect}
            >
              Disconnect
            </button>
          )}
        </>
      )}

      {fundOpen && shown && canFund && (
        <DepositFromWalletModal
          l1={l1}
          deposit={shown}
          token={token}
          fee={fee}
          valuation={manifestToken && depositValuation(token, manifestToken, l1ChainId)}
          onClose={() => setFundOpen(false)}
          onSent={(next) => {
            setFundOpen(false)
            setSent(next)
            // The address was spent; the next visit derives a fresh one.
            setDeposit(undefined)
            // A known hash replaces the hold; if the marker cannot be removed, the funded record ends it.
            clearUnresolvedSend(network, unresolvedScope, { address: next.address }).catch(
              (err: unknown) => console.warn("[deposit] could not remove the unresolved send", err),
            )
          }}
          onSendFailed={() => setSent(undefined)}
          onFeeChanged={reloadFacts}
          onApproving={async (submission) => {
            try {
              await holdUnresolvedSend(network, unresolvedScope, {
                address: shown.address,
                at: Date.now(),
                submission,
              })
            } catch (err) {
              // A saved hold this screen is not showing: it waits on it too.
              if (err instanceof UnresolvedSendHeldError) {
                setHold(readUnresolvedSend(network, unresolvedScope))
              }
              throw err
            }
          }}
          onNotApproved={(submission) =>
            // Its hold can land after the refusal; nothing was sent, so it goes.
            clearUnresolvedSend(network, unresolvedScope, { submission }).catch((err: unknown) =>
              console.warn("[deposit] could not remove the unresolved send", err),
            )
          }
          onSendUnresolved={() => {
            // The marker was saved before the approval; this page holds even if it is gone now.
            const saved = readUnresolvedSend(network, unresolvedScope)
            setHold(
              saved.status === "held"
                ? saved
                : { status: "held", send: { address: shown.address, at: Date.now() } },
            )
            setFundOpen(false)
            // That address may already hold the transfer; it is never offered again.
            setDeposit(undefined)
          }}
        />
      )}
      {discovered && (
        <DepositDetailModal record={discovered} onClose={() => setDiscovered(undefined)} />
      )}

      {sentRecord && <DepositDetailModal record={sentRecord} onClose={() => setSent(undefined)} />}

      {disclaimer && (
        <DepositPrivacyDisclaimer handle={handle} onClose={() => setDisclaimer(false)} />
      )}

      {warning && (
        <OneTimeAddressWarning
          symbol={token.symbol}
          capacityWarning={capacityWarning}
          privacy={warning !== "qr-copy" && !isOneTimeAddressWarningHidden()}
          onClose={() => setWarning(undefined)}
          onGotIt={() => {
            if (warning === "qr") setShowQr(true)
            else if (shown) void copy(shown.address)
            setWarning(undefined)
          }}
        />
      )}

      {showQr && shown && qrToken && (
        <DepositQrSheet
          address={shown.address}
          paymentUri={buildErc20TransferUriWithoutAmount({
            token: qrToken,
            chainId: l1ChainId,
            to: shown.address,
          })}
          copied={copied}
          limits={limits}
          // The capacity reading can change while the sheet is open, so each copy asks again.
          onCopy={() => (capacityWarning ? setWarning("qr-copy") : void copy(shown.address))}
          onClose={() => setShowQr(false)}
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
    </div>
  )
}
