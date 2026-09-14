import { Modal } from "../../ui/Modal"
import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useBalance, parseEscrowAmount } from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { PAYLINK_MEMO_MAX_BYTES, truncateUtf8 } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  GradientToggle,
  Icon,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { getConfig } from "../../config/env"
import { SendScreen } from "../contacts/SendScreen"
import { PayWorking } from "../contacts/PayWorking"
import { trackCreateProgress } from "../notifications/txProgress"
import type { CreateStage, PaymentLink } from "./types"
import {
  DEFAULT_CLAIM_WINDOW_DAYS,
  createSponsoredLink,
  hasPendingDeposits,
  voucherAvailable,
} from "./sponsoredPaylink"
import { rememberLink } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack, useProvingOutcome } from "../../ui/hooks"
import { useUserFlowActive } from "../provingGate"
import { amountError, decimalInput, floorToCents, parseAmount, usd } from "../../ui/format"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

type Phase = "amount" | "options" | "confirm" | "working"

const EXPIRY_DAYS = [1, 7, 30]
const MIN_AMOUNT = 1

/**
 * Create a payment link as a modal over Send: amount → expiry/protect → review → passkey → share.
 * Sponsored, so the fee rows read free and the charged amount is the amount itself. The link exists
 * before the passkey prompt, so the modal leaves as the ceremony ends: the link's own detail sheet
 * opens over Activity with the URL ready to copy, and the deposit proves behind it as a
 * notification row — the same hand-off a send makes.
 */
export function NewLinkScreen() {
  const navigate = useNavigate()
  const back = useBack("/send")
  const deps = usePaylinkDeps()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [phase, setPhase] = useState<Phase>("amount")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [expiryDays, setExpiryDays] = useState(DEFAULT_CLAIM_WINDOW_DAYS)
  const [protectEnabled, setProtectEnabled] = useState(false)
  const [email, setEmail] = useState("")
  const [stage, setStage] = useState<CreateStage>("building")
  const [signing, setSigning] = useState(false)
  const [failedOnce, setFailedOnce] = useState(false)
  // Whether the link will carry a cash-out voucher; undefined while the allowance read is in flight.
  const [voucher, setVoucher] = useState<boolean>()
  // Cancel is honoured only before proving starts; the sponsored rail can't abort a proof.
  const cancelled = useRef(false)
  const handedOff = useRef(false)
  const link = useRef<PaymentLink | null>(null)

  useEffect(() => fireEvent("paylink_create_opened"), [])
  const outcome = useProvingOutcome("paylink-create")

  // Also the exit for a create that never signs (an already-authorized session). Nothing to show
  // until the link exists, so an early signing-end just leaves the flow on screen.
  const handOff = useCallback(() => {
    if (handedOff.current || !link.current) return
    handedOff.current = true
    outcome.finish()
    navigate("/activity", { replace: true, state: { openPaylink: link.current.url } })
  }, [navigate, outcome])

  useEffect(() => {
    if (phase !== "working") return
    const onSigning = () => setSigning(true)
    const onSigned = (e: { failed?: boolean }) => !e.failed && handOff()
    provingProgress.on("signing-start", onSigning)
    provingProgress.on("signing-end", onSigned)
    return () => {
      provingProgress.off("signing-start", onSigning)
      provingProgress.off("signing-end", onSigned)
    }
  }, [phase, handOff])

  const parsed = parseAmount(amount)
  const validAmount = Number.isFinite(parsed) && parsed >= MIN_AMOUNT
  const trimmedEmail = email.trim()
  // Minimal address-shape check; the SDK enforces the 64-byte cap at create.
  const validEmail =
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail) &&
    new TextEncoder().encode(trimmedEmail).length <= 64
  const emailLocked = protectEnabled && !!trimmedEmail
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount, and
  // parked deposits are spendable here without ever reaching `assets` (create redeems them itself).
  // Past those, a $0 account blocks too — the escrow it can't fund reverts a minute into proving,
  // after the passkey prompt, and the link never exists.
  const overspent =
    assetsLoaded &&
    !hasPendingDeposits() &&
    (validAmount ? parseEscrowAmount(amount, walletAsset?.decimals ?? 0).atomic : 0n) >
      (walletAsset?.balanceAtomic ?? 0n)
  const canNext = validAmount && !overspent
  const canConfirm = !protectEnabled || validEmail
  // The asset layer connects async after mount; the CTA waits for the full deps set.
  const ready = !!deps
  const busy = useUserFlowActive()
  // Resolved on the review sheet, so the row promises exactly what the create will do.
  useEffect(() => {
    if (phase !== "confirm" || !deps) return
    let stale = false
    setVoucher(undefined)
    void voucherAvailable(deps).then((ok) => !stale && setVoucher(ok))
    return () => {
      stale = true
    }
  }, [phase, deps])
  const voucherKnown = voucher !== undefined

  // Input complete (amount + options), review sheet next — email_locked is decided by here.
  const toConfirm = () => {
    fireEvent("paylink_create_amount_confirmed", { email_locked: emailLocked })
    setPhase("confirm")
  }

  const create = async () => {
    fireEvent("paylink_create_submitted", { email_locked: emailLocked })
    if (failedOnce) fireEvent("retry_clicked", { flow: "paylink-create" })
    outcome.start("building")
    setPhase("working")
    setStage("building")
    setSigning(false)
    const cancellation = new Error("Cancelled")
    cancelled.current = false
    handedOff.current = false
    link.current = null
    // Past the hand-off the create outlives this screen; every branch below has to reach the user
    // through the notification row, not component state.
    const progress = trackCreateProgress(`${usd(parsed)} paylink`)
    try {
      // The raw string goes through — parseEscrowAmount keeps full precision
      // at the token's decimals. The CTA gates on `ready`, so deps is present here.
      const created = await createSponsoredLink(
        deps!,
        amount,
        (s) => {
          if (s === "proving" && cancelled.current) throw cancellation
          outcome.updateStage(s)
          setStage(s)
          progress.stage(s)
        },
        {
          email: emailLocked ? trimmedEmail : undefined,
          expiryDays,
          memo: note.trim() || undefined,
          onLink: (l) => {
            link.current = l
          },
          voucher: voucher === true,
        },
      )
      outcome.finish()
      rememberLink(accountLocalStorage, {
        fragment: created.fragment,
        flavor: created.flavor,
        role: "created",
        detail: `$${created.amount}`,
      })
      progress.done(created.txHash)
      link.current ??= created
      handOff()
    } catch (e) {
      if (e === cancellation || isPasskeyCancelled(e)) {
        outcome.cancel()
        progress.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      progress.fail(e instanceof Error ? e.message : "Something went wrong")
      fireEvent("action_failed", { action: "paylink:create", code: failureCode(e) })
      if (handedOff.current) return
      showReportableError(e, "paylink:create")
      setFailedOnce(true)
      setPhase("confirm")
    }
  }

  const feeRows = (
    <div className="ww-pay__summary">
      <ConfirmationSheetDetailRow label="Fee" value="Free" />
      <hr className="ww-divider" />
      <ConfirmationSheetDetailRow
        label="Charged amount"
        value={validAmount ? usd(parsed) : "$--"}
      />
    </div>
  )

  return (
    <>
      <SendScreen />
      <Modal
        variant="bare"
        label="Send via paylink"
        className="ww-pay"
        onClose={phase === "working" ? undefined : back}
      >
        {phase === "working" ? (
          <PayWorking
            beat={signing ? "signing" : "preparing"}
            onCancel={
              stage === "building"
                ? () => {
                    cancelled.current = true
                  }
                : undefined
            }
          />
        ) : (
          <>
            <PayModalChrome
              title="Send via paylink"
              subtitle=""
              onClose={back}
              avatar={
                <span className="ww-send-option__icon">
                  <Icon name="link" size={24} color="#fff" />
                </span>
              }
            />

            {phase === "amount" && (
              <div className="ww-pay__form">
                <div className="ww-pay__field">
                  <span className="ww-pay__available">
                    Available: <b>${walletBalance}</b>
                  </span>
                  <TextField
                    label="Amount"
                    placeholder={`Minimum $${MIN_AMOUNT}`}
                    inputMode="decimal"
                    autoFocus
                    className="ww-autofocus"
                    value={amount}
                    onChange={(v) => setAmount(decimalInput(v))}
                    onSubmit={() => canNext && setPhase("options")}
                    error={overspent ? "Balance not enough" : amountError(amount)}
                    trailing={
                      <button
                        type="button"
                        className="zkm-btn-reset ww-pay__max"
                        onClick={() =>
                          walletAsset &&
                          setAmount(floorToCents(walletAsset.balanceAtomic, walletAsset.decimals))
                        }
                      >
                        MAX
                      </button>
                    }
                  />
                </div>
                <TextField
                  label="Add note (optional)"
                  placeholder="e.g. dinner"
                  value={note}
                  onChange={(v) => setNote(truncateUtf8(v, PAYLINK_MEMO_MAX_BYTES))}
                  onSubmit={() => canNext && setPhase("options")}
                />
                {feeRows}
                <PrimaryGradientButton
                  title="Next"
                  isDisabled={!canNext}
                  onClick={() => setPhase("options")}
                />
                {getConfig().splitLinksEnabled && (
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    style={{
                      display: "block",
                      margin: "16px auto 0",
                      color: "var(--text-secondary)",
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                    onClick={() => navigate("/pots/new-pot")}
                  >
                    Start a pot or group instead →
                  </button>
                )}
              </div>
            )}

            {phase === "options" && (
              <div className="ww-pay__form">
                <button
                  type="button"
                  className="zkm-btn-reset ww-pay__back"
                  aria-label="Back"
                  onClick={() => setPhase("amount")}
                >
                  <Icon name="chevron-left" size={14} color="var(--text-primary)" />
                </button>
                <label className="zkm-field">
                  <span className="zkm-field__label">Link expiry</span>
                  <span className="zkm-field__box ww-select">
                    <select
                      value={expiryDays}
                      onChange={(e) => setExpiryDays(Number(e.target.value))}
                    >
                      {EXPIRY_DAYS.map((d) => (
                        <option key={d} value={d}>
                          Expire in {d} {d === 1 ? "day" : "days"}
                        </option>
                      ))}
                    </select>
                    <Icon name="chevron-down" size={16} color="var(--text-primary)" />
                  </span>
                </label>
                <div className="zkm-field">
                  <span className="zkm-field__label" title="Only the owner of this email can claim">
                    Protect payment
                  </span>
                  <div className="ww-pay__summary">
                    <div className="ww-pay__protect">
                      <span>Require email to claim</span>
                      <GradientToggle isOn={protectEnabled} onChange={setProtectEnabled} />
                    </div>
                    {protectEnabled && (
                      <TextField
                        placeholder="recipient@example.com"
                        type="email"
                        inputMode="email"
                        autoFocus
                        value={email}
                        onChange={setEmail}
                        error={
                          trimmedEmail && !validEmail ? "Enter a valid email address" : undefined
                        }
                        onSubmit={() => canConfirm && toConfirm()}
                      />
                    )}
                  </div>
                </div>
                <PrimaryGradientButton
                  title="Confirm"
                  isDisabled={!canConfirm}
                  onClick={toConfirm}
                />
              </div>
            )}

            {phase === "confirm" && (
              <div className="ww-pay__form">
                <div className="ww-pay__summary">
                  <ConfirmationSheetDetailRow label="Type" value="Send" />
                  <ConfirmationSheetDetailRow label="Amount" value={usd(parsed)} />
                  <ConfirmationSheetDetailRow label="Fee" value="Free" />
                  <ConfirmationSheetDetailRow
                    label="Expiry"
                    value={`${expiryDays} ${expiryDays === 1 ? "day" : "days"}`}
                  />
                  {emailLocked && (
                    <ConfirmationSheetDetailRow label="Validation" value={trimmedEmail} />
                  )}
                  {note.trim() && <ConfirmationSheetDetailRow label="Note" value={note.trim()} />}
                  <ConfirmationSheetDetailRow
                    label="Cash out to Ethereum"
                    value={
                      voucher === undefined
                        ? "Checking…"
                        : voucher
                        ? "No account needed"
                        : "Not on this link"
                    }
                  />
                  <hr className="ww-divider" />
                  <ConfirmationSheetDetailRow label="Charged amount" value={usd(parsed)} />
                </div>
                {/* Reachable when the balance lands after Next — the CTA is dead without this. */}
                {overspent && <span className="ww-pay__error">Balance not enough</span>}
                <PrimaryGradientButton
                  testId="paylink-create"
                  title={
                    busy
                      ? "Another transaction in progress…"
                      : ready && voucherKnown
                      ? "Create paylink"
                      : "Connecting…"
                  }
                  isDisabled={!ready || !voucherKnown || overspent || busy}
                  onClick={create}
                />
              </div>
            )}
          </>
        )}
      </Modal>
    </>
  )
}
