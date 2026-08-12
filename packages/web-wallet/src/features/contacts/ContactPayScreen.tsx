import { useCallback, useEffect, useState } from "react"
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
  AmountChipRow,
  Card,
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { StageProgress } from "../../ui/StageProgress"
import { useBack } from "../../ui/hooks"
import { requestFromContact, sendToContact, type PayStage } from "./contactPay"
import { findContactEntry } from "./contactsView"
import { resolveTagForCommit } from "./registryResolution"
import { fulfillLinkRequestById, fulfillRequestById } from "./requestActions"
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

type Phase = "amount" | "confirm" | "working" | "success"

const SEND_STAGES: { key: PayStage; label: string }[] = [
  { key: "resolving", label: "Looking up recipient" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const REQUEST_STAGES: { key: PayStage; label: string }[] = [
  { key: "submitting", label: "Delivering your request" },
]

/** Send to / request from a saved contact: amount → confirm → progress → done. A fulfilling send
 *  (activity-row Send on an incoming request) also works for an unsaved requester tag — the send
 *  rail registry-resolves the tag itself — starts on confirm with the requested amount, and on
 *  success fulfills the request and saves the requester as a contact (mobile parity). */
export function ContactPayScreen({ mode }: { mode: "send" | "request" }) {
  const navigate = useNavigate()
  const { idOrTag } = useParams()
  const routerState = useLocation().state as PayScreenState | null
  const request = routerState?.request
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { boldAsset, boldBalance, assetsLoaded } = useBalance()

  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [phase, setPhase] = useState<Phase>(request && request.amount > 0 ? "confirm" : "amount")
  const [amount, setAmount] = useState(request && request.amount > 0 ? String(request.amount) : "")
  const [stage, setStage] = useState<PayStage>()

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
  const overspent = isSend && assetsLoaded && parsed > (boldAsset?.balance ?? 0)
  const targetTag = entry?.tag ?? (isSend ? request?.tag : undefined)
  const ready = isSend
    ? !!(obsidionWallet && obsidionAccount && tokenService && contractService)
    : !!tokenService
  // Abandoning the flow: pop history so the arrow returns wherever the user came from.
  const back = useBack(entry ? `/contacts/${idOrTag}` : "/activity")
  // Finishing the flow: replace so the next back reaches the true origin, not the finished flow.
  const finish = useCallback(() => {
    if (routerState?.from === "detail") navigate(-1)
    else navigate(entry ? `/contacts/${idOrTag}` : "/activity", { replace: true })
  }, [navigate, routerState, entry, idOrTag])

  const submit = async () => {
    setPhase("working")
    const elapsed = lapTimer()
    try {
      const tag = targetTag
      const senderTag = loadOnboardedIdentity()?.handle
      if (!tag || !senderTag) throw new Error("Contact or wallet identity unavailable")
      if (isSend) {
        if (!obsidionWallet || !obsidionAccount || !tokenService || !contractService) {
          throw new Error("Wallet not ready — try again in a moment")
        }
        const { txHash } = await sendToContact(
          {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
          },
          { tag, senderTag, amountDisplay: amount, expectedL2Address: request?.requesterAddress },
          setStage,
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
        if (!tokenService) throw new Error("Wallet not ready — try again in a moment")
        setStage("submitting")
        await requestFromContact(
          { tokenService },
          { tag, requesterTag: senderTag, amountDisplay: amount },
        )
      }
      setPhase("success")
    } catch (e) {
      fireEvent("action_failed", {
        action: isSend ? "contact:send" : "contact:request",
        code: failureCode(e),
      })
      showReportableError(e, isSend ? "contact:send" : "contact:request")
      setPhase("confirm")
    }
  }

  if (entry === undefined && !request) return null

  const handle = targetTag ?? (entry ? entry.tag ?? entry.name : "")
  const title = isSend ? "Send" : "Request"
  return (
    <div className="ww-flow">
      <ScreenNavBar
        title={`${title} — @${handle}`}
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "amount") back()
          else if (phase === "success") finish()
          else if (phase === "confirm") setPhase("amount")
        }}
      />

      {entry === null && !request && (
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Contact not found.
          </div>
        </Card>
      )}

      {(entry || request) && phase === "amount" && (
        <>
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
            <TextField
              label="Amount (zkUSD)"
              placeholder="0.00"
              inputMode="decimal"
              autoFocus
              value={amount}
              onChange={setAmount}
              onSubmit={() => validAmount && !overspent && setPhase("confirm")}
              error={overspent ? `Not enough funds — your balance is $${boldBalance}` : undefined}
            />
            <AmountChipRow
              values={[5, 10, 25, 50]}
              selectedValue={validAmount ? parsed : undefined}
              onSelect={(v) => setAmount(String(v))}
            />
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title="Continue"
              isDisabled={!validAmount || overspent}
              onClick={() => setPhase("confirm")}
            />
          </div>
        </>
      )}

      {(entry || request) && phase === "confirm" && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              {isSend ? `Send to @${handle}.zk.money` : `Request from @${handle}.zk.money`}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${parsed.toFixed(2)}</div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            {request?.note && <ConfirmationSheetDetailRow label="Note" value={request.note} />}
            {isSend && <ConfirmationSheetDetailRow label="Network fee" value="Free — sponsored" />}
          </Card>
          {/* Reachable when the balance lands after Continue — the CTA is dead without this. */}
          {overspent && (
            <div style={{ color: "var(--accent-pink)", fontSize: 13, marginTop: 12 }}>
              Not enough funds — your balance is ${boldBalance}
            </div>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={ready ? (isSend ? "Send" : "Request") : "Connecting…"}
              isDisabled={!ready || overspent}
              onClick={submit}
            />
          </div>
        </>
      )}

      {(entry || request) && phase === "working" && (
        <div style={{ marginTop: 32 }}>
          <StageProgress stages={isSend ? SEND_STAGES : REQUEST_STAGES} activeKey={stage} />
        </div>
      )}

      {(entry || request) && phase === "success" && (
        <>
          <div style={{ textAlign: "center", padding: "40px 0 24px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 4px" }}>
              {isSend ? "Sent" : "Requested"}
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              {isSend
                ? `$${parsed.toFixed(2)} sent to @${handle}`
                : `$${parsed.toFixed(2)} requested from @${handle}`}
            </div>
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton title="Done" onClick={finish} />
          </div>
        </>
      )}
    </div>
  )
}
