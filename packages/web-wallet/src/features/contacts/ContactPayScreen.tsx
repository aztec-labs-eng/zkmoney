import { useCallback, useEffect, useRef, useState } from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import {
  ContactStorage,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
  type Contact,
} from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GradientInitialAvatar,
  GradientSpinner,
  PrimaryGradientButton,
  TextField,
  TopNavIconButton,
  avatarColors,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { MessagingBanner } from "../../platform/xmtp/MessagingBanner"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useBack } from "../../ui/hooks"
import { usd } from "../../ui/format"
import { requestFromContact, sendToContact, type PayStage } from "./contactPay"
import { findContactEntry } from "./contactsView"
import { resolveTagForCommit } from "./registryResolution"
import { fulfillLinkRequestById, fulfillRequestById } from "./requestActions"
import { SendScreen } from "./SendScreen"
import { addContact } from "./useInlineContactSearch"

/** Router state: a fulfilling send carries the request (activity-row Send, or a decoded request
 *  link via `/request`); `from` marks entry from the contact detail so the success exit pops
 *  instead of pushing a duplicate. Link requests add: `source:"link"` (no local row — the fulfilled
 *  signal must not require one), the packet's `requesterAddress` pin, and the note. amount 0 =
 *  any-amount link (starts on the amount phase). */
interface PayScreenState {
  request?: {
    id: string
    tag?: string
    amount: number
    source?: "link"
    requesterAddress?: string
    note?: string
  }
  from?: "detail"
}

type Phase = "amount" | "confirm" | "working"

// ponytail: the rail only reports stages, not proof %; stage → fixed bar fill until it does.
const STAGE_VIEW: Record<PayStage, { label: string; percent: number }> = {
  resolving: { label: "Preparing transaction…", percent: 10 },
  proving: { label: "Keeping transaction private…", percent: 50 },
  submitting: { label: "Submitting to the network…", percent: 90 },
}

/** Send to / request from a saved contact as a modal over the Send page: amount → confirm →
 *  progress, then straight into the contact chat. A fulfilling send (activity-row Send on an
 *  incoming request) also works for an unsaved requester tag — the send rail registry-resolves the
 *  tag itself — starts on confirm with the requested amount, and on success fulfills the request
 *  and saves the requester as a contact (mobile parity). */
export function ContactPayScreen({ mode }: { mode: "send" | "request" }) {
  const navigate = useNavigate()
  const { idOrTag } = useParams()
  const routerState = useLocation().state as PayScreenState | null
  const request = routerState?.request
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [phase, setPhase] = useState<Phase>(request && request.amount > 0 ? "confirm" : "amount")
  const [amount, setAmount] = useState(request && request.amount > 0 ? String(request.amount) : "")
  const [note, setNote] = useState(request?.note ?? "")
  const [stage, setStage] = useState<PayStage>("resolving")
  // Cancel is honoured only before proving starts; the sponsored rail can't abort a proof.
  const cancelled = useRef(false)

  useEffect(() => {
    ContactStorage.get()
      .getEntries()
      .then((entries) => setEntry(findContactEntry(entries, idOrTag ?? "") ?? null))
      .catch(console.warn)
  }, [idOrTag])

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  const isSend = mode === "send"
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount.
  const overspent = isSend && assetsLoaded && parsed > (walletAsset?.balance ?? 0)
  const targetTag = entry?.tag ?? (isSend ? request?.tag : undefined)
  const ready = isSend
    ? !!(obsidionWallet && obsidionAccount && tokenService && contractService)
    : !!tokenService
  // Abandoning the flow: pop history so the close returns wherever the user came from.
  const back = useBack(entry ? `/contacts/${idOrTag}` : "/send")
  // Finishing the flow: replace so the next back reaches the true origin, not the finished flow.
  const finish = useCallback(() => {
    if (routerState?.from === "detail") navigate(-1)
    else navigate(entry ? `/contacts/${idOrTag}` : "/activity", { replace: true })
  }, [navigate, routerState, entry, idOrTag])

  const submit = async () => {
    setPhase("working")
    setStage("resolving")
    cancelled.current = false
    const elapsed = lapTimer()
    try {
      const tag = targetTag
      // Behind WalletGate, which already applied the stricter onboarded-identity read.
      const senderTag = loadWalletIdentity()?.handle
      if (!tag || !senderTag) throw new Error("Contact or wallet identity unavailable")
      if (isSend) {
        // The confirm CTA gates on `ready`, so the four context values are present here.
        const { txHash } = await sendToContact(
          {
            wallet: obsidionWallet!,
            account: obsidionAccount!,
            tokenService: tokenService!,
            contractService: contractService!,
          },
          {
            tag,
            senderTag,
            amountDisplay: amount,
            expectedL2Address: request?.requesterAddress,
            note: note.trim() || undefined,
          },
          (s) => {
            if (s === "proving" && cancelled.current) throw new Error("Cancelled")
            setStage(s)
          },
        )
        // sendToContact waits for the mine, so duration spans confirm → mine; the per-phase
        // split rides tx_timing (flow "send"). Range only — never the exact amount or tag.
        fireEvent("send_submitted", {
          duration_ms: elapsed(),
          amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
        })
        if (request) {
          // Fire-and-forget, mirroring mobile: flip the local row + signal the requester, and
          // save an unsaved requester as a contact. The on-chain transfer is the fallback truth.
          // Link requests have no local row on the payer's device, so the link variant signals
          // with the packet's tag instead of requiring a stored row.
          if (request.source === "link") {
            void fulfillLinkRequestById(request.id, txHash, tag).catch(console.warn)
          } else {
            void fulfillRequestById(request.id, txHash).catch(console.warn)
          }
          if (!entry) {
            void resolveTagForCommit(tag)
              .then(async (r) => {
                if (r.status === "resolved")
                  await addContact(tag, r.l2Address, undefined, true, tag)
              })
              .catch(console.warn)
          }
        }
      } else {
        setStage("submitting")
        await requestFromContact(
          { tokenService: tokenService! },
          { tag, requesterTag: senderTag, amountDisplay: amount },
        )
      }
      finish()
    } catch (e) {
      if (cancelled.current) {
        setPhase("confirm")
        return
      }
      fireEvent("action_failed", {
        action: isSend ? "contact:send" : "contact:request",
        code: failureCode(e),
      })
      showReportableError(e, isSend ? "contact:send" : "contact:request")
      setPhase("confirm")
    }
  }

  if (entry === undefined && !request) return null

  const notFound = entry === null && !request
  const handle = targetTag ?? (entry ? entry.tag ?? entry.name : "")
  const title = isSend ? "Send" : "Request"
  const canCancel = stage === "resolving"
  const view = STAGE_VIEW[stage]

  return (
    <>
      <SendScreen />
      <div className="ww-modal-overlay">
        <div className="ww-modal ww-pay" onClick={(e) => e.stopPropagation()}>
          {phase === "working" ? (
            <div className="ww-pay__working">
              {stage === "resolving" ? (
                <GradientSpinner size={32} />
              ) : (
                <span className="ww-pay__percent">{view.percent}%</span>
              )}
              <span className="ww-pay__stage">{view.label}</span>
              {stage !== "resolving" && (
                <div className="ww-pay__bar">
                  <span style={{ width: `${view.percent}%` }} />
                </div>
              )}
              <button
                type="button"
                className="zkm-btn-reset ww-pay__cancel"
                disabled={!canCancel}
                onClick={() => {
                  cancelled.current = true
                }}
              >
                Cancel
              </button>
              <span className="ww-pay__warn">
                Don't close this page,
                <br />
                your transaction may be lost
              </span>
            </div>
          ) : (
            <>
              <div className="ww-pay__close">
                <TopNavIconButton
                  icon="x"
                  ariaLabel="Close"
                  onClick={() => (phase === "confirm" && !request ? setPhase("amount") : back())}
                />
              </div>
              <div className="ww-pay__head">
                <GradientInitialAvatar name={handle} colors={avatarColors(handle)} size={52} />
                <span className="ww-pay__title">{title}</span>
                <span className="ww-pay__handle">@{handle}.zk.money</span>
              </div>
              {/* Requests hard-fail without a live XMTP leader; surface the state before submit. */}
              {!isSend && <MessagingBanner />}

              {notFound && <div className="ww-pay__handle">Contact not found.</div>}

              {!notFound && phase === "amount" && (
                <div className="ww-pay__form">
                  <div className="ww-pay__field">
                    <span className="ww-pay__available">
                      Available: <b>${walletBalance}</b>
                    </span>
                    <TextField
                      label="Amount"
                      placeholder="$0.00"
                      inputMode="decimal"
                      autoFocus
                      value={amount}
                      onChange={setAmount}
                      onSubmit={() => validAmount && !overspent && setPhase("confirm")}
                      error={overspent ? "Balance not enough" : undefined}
                      trailing={
                        isSend && (
                          <button
                            type="button"
                            className="zkm-btn-reset ww-pay__max"
                            onClick={() => setAmount(walletBalance)}
                          >
                            MAX
                          </button>
                        )
                      }
                    />
                  </div>
                  <TextField
                    label="Add note (optional)"
                    placeholder="e.g. dinner"
                    value={note}
                    onChange={setNote}
                    onSubmit={() => validAmount && !overspent && setPhase("confirm")}
                  />
                  <PrimaryGradientButton
                    title={isSend ? "Send money" : "Request money"}
                    isDisabled={!validAmount || overspent}
                    onClick={() => setPhase("confirm")}
                  />
                </div>
              )}

              {!notFound && phase === "confirm" && (
                <div className="ww-pay__form">
                  <div className="ww-pay__summary">
                    <ConfirmationSheetDetailRow label="Type" value={title} />
                    <ConfirmationSheetDetailRow label="Amount" value={usd(parsed)} />
                    {note.trim() && <ConfirmationSheetDetailRow label="Note" value={note.trim()} />}
                  </div>
                  {/* Reachable when the balance lands after Continue — the CTA is dead without this. */}
                  {overspent && <span className="ww-pay__error">Balance not enough</span>}
                  <PrimaryGradientButton
                    title={ready ? `Confirm & ${isSend ? "send" : "request"}` : "Connecting…"}
                    isDisabled={!ready || overspent}
                    onClick={submit}
                  />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}
