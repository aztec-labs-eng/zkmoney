import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  ContactStorage,
  useAccountContext,
  useAssetContext,
  useAztecContext,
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
  Toast,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { loadOnboardedIdentity } from "../identity/walletIdentity"
import { accountSetupPending, ensureAccountReady } from "../onboarding/accountSetup"
import { StageProgress } from "../../ui/StageProgress"
import { findContactEntry } from "./contactsView"
import { requestFromContact, sendToContact, type PayStage } from "./contactPay"

type Phase = "amount" | "confirm" | "working" | "success"
type Stage = PayStage | "setup"

const SETUP_STAGE = { key: "setup" as const, label: "Setting up your account (one-time)" }

const SEND_STAGES: { key: Stage; label: string }[] = [
  { key: "resolving", label: "Looking up recipient" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const REQUEST_STAGES: { key: Stage; label: string }[] = [
  { key: "submitting", label: "Delivering your request" },
]

/** Send to / request from a saved contact: amount → confirm → progress → done. */
export function ContactPayScreen({ mode }: { mode: "send" | "request" }) {
  const navigate = useNavigate()
  const { idOrTag } = useParams()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()

  const [entry, setEntry] = useState<Contact | null | undefined>(undefined)
  const [phase, setPhase] = useState<Phase>("amount")
  const [amount, setAmount] = useState("")
  const [stage, setStage] = useState<Stage>()
  const [withSetup, setWithSetup] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    ContactStorage.get()
      .getEntries()
      .then((entries) => setEntry(findContactEntry(entries, idOrTag ?? "") ?? null))
      .catch(console.warn)
  }, [idOrTag])

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  const isSend = mode === "send"
  const ready = isSend
    ? !!(obsidionWallet && obsidionAccount && tokenService && contractService)
    : !!tokenService
  const backToContact = useCallback(() => navigate(`/contacts/${idOrTag}`), [navigate, idOrTag])

  const submit = async () => {
    setPhase("working")
    setError(undefined)
    try {
      const tag = entry?.tag
      const senderTag = loadOnboardedIdentity()?.handle
      if (!tag || !senderTag) throw new Error("Contact or wallet identity unavailable")
      if (isSend) {
        if (!obsidionWallet || !obsidionAccount || !tokenService || !contractService) {
          throw new Error("Wallet not ready — try again in a moment")
        }
        if (accountSetupPending()) {
          setWithSetup(true)
          setStage("setup")
          await ensureAccountReady({
            wallet: obsidionWallet,
            account: obsidionAccount,
            contractService,
            config: getConfig(),
          })
        }
        await sendToContact(
          {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
          },
          { tag, senderTag, amountDisplay: amount },
          setStage,
        )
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
      setError(e instanceof Error ? e.message : String(e))
      setPhase("confirm")
    }
  }

  if (entry === undefined) return null

  const handle = entry ? entry.tag ?? entry.name : ""
  const title = isSend ? "Send" : "Request"
  return (
    <div className="ww-flow">
      <ScreenNavBar
        title={`${title} — @${handle}`}
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "amount" || phase === "success") backToContact()
          else if (phase === "confirm") setPhase("amount")
        }}
      />

      {entry === null && (
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Contact not found.
          </div>
        </Card>
      )}

      {entry && phase === "amount" && (
        <>
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
            <TextField
              label="Amount (zkUSD)"
              placeholder="0.00"
              inputMode="decimal"
              autoFocus
              value={amount}
              onChange={setAmount}
              onSubmit={() => validAmount && setPhase("confirm")}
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
              isDisabled={!validAmount}
              onClick={() => setPhase("confirm")}
            />
          </div>
        </>
      )}

      {entry && phase === "confirm" && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              {isSend ? `Send to @${handle}.zk.money` : `Request from @${handle}.zk.money`}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${parsed.toFixed(2)}</div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            {isSend && <ConfirmationSheetDetailRow label="Network fee" value="Free — sponsored" />}
          </Card>
          {error && (
            <div style={{ marginTop: 16 }}>
              <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
            </div>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={ready ? (isSend ? "Send" : "Request") : "Connecting…"}
              isDisabled={!ready}
              onClick={submit}
            />
          </div>
        </>
      )}

      {entry && phase === "working" && (
        <div style={{ marginTop: 32 }}>
          <StageProgress
            stages={
              isSend ? (withSetup ? [SETUP_STAGE, ...SEND_STAGES] : SEND_STAGES) : REQUEST_STAGES
            }
            activeKey={stage}
          />
        </div>
      )}

      {entry && phase === "success" && (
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
            <PrimaryGradientButton title="Done" onClick={backToContact} />
          </div>
        </>
      )}
    </div>
  )
}
