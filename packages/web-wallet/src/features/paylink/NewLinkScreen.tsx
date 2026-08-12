import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useBalance,
  useContractServiceContext,
} from "@obsidion/front-core"
import {
  AmountChipRow,
  Card,
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GlassRowCard,
  GradientToggle,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import type { CreateStage, PaymentLink } from "./types"
import {
  createSponsoredLink,
  hasPendingDeposits,
  type SponsoredPaylinkDeps,
} from "./sponsoredPaylink"
import { useBack, useCopy } from "../../ui/hooks"
import { StageProgress } from "../../ui/StageProgress"

type Phase = "amount" | "confirm" | "proving" | "success"

const STAGES: { key: CreateStage; label: string }[] = [
  { key: "building", label: "Building your payment link" },
  { key: "signing", label: "Authorizing with your passkey" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

/** Create a payment link: amount → confirm (sponsored, fee-free) → prove → share. */
export function NewLinkScreen() {
  const navigate = useNavigate()
  const back = useBack("/")
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { boldAsset, boldBalance, assetsLoaded } = useBalance()

  const [phase, setPhase] = useState<Phase>("amount")
  const [amount, setAmount] = useState("")
  const [protectEnabled, setProtectEnabled] = useState(false)
  const [email, setEmail] = useState("")
  const [stage, setStage] = useState<CreateStage>()
  const [link, setLink] = useState<PaymentLink>()
  const { copied, copy } = useCopy()

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  const trimmedEmail = email.trim()
  // Same shape check as onboarding's EmailStep; the SDK enforces the 64-byte cap at create.
  const validEmail =
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail) &&
    new TextEncoder().encode(trimmedEmail).length <= 64
  const emailLocked = protectEnabled && !!trimmedEmail
  // Only a KNOWN shortfall blocks: a balance still loading reads 0 and would flag every amount, and
  // parked deposits are spendable here without ever reaching `assets` (create redeems them itself).
  // Past those, a $0 account blocks too — the escrow it can't fund reverts a minute into proving,
  // after the passkey prompt, and the link never exists.
  const overspent = assetsLoaded && !hasPendingDeposits() && parsed > (boldAsset?.balance ?? 0)
  const canContinue = validAmount && !overspent && (!protectEnabled || validEmail)
  // The asset layer (tokenService, teeSigner) connects async after mount; the CTA waits for it.
  const ready = !!(
    obsidionWallet &&
    obsidionAccount &&
    tokenService &&
    teeSigner &&
    contractService
  )

  const create = async () => {
    setPhase("proving")
    try {
      if (!obsidionWallet || !obsidionAccount || !tokenService || !teeSigner || !contractService) {
        throw new Error("Wallet not ready — try again in a moment")
      }
      const deps: SponsoredPaylinkDeps = {
        wallet: obsidionWallet,
        account: obsidionAccount,
        tokenService,
        contractService,
        teeSigner,
      }
      // The raw string goes through — parseEscrowAmount keeps full precision
      // at the token's decimals.
      setLink(
        await createSponsoredLink(deps, amount, setStage, emailLocked ? trimmedEmail : undefined),
      )
      setPhase("success")
    } catch (e) {
      showReportableError(e, "paylink:create")
      fireEvent("action_failed", { action: "paylink:create", code: failureCode(e) })
      setPhase("confirm")
    }
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="New payment link"
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "amount" || phase === "success") back()
          else if (phase === "confirm") setPhase("amount")
        }}
      />

      {phase === "amount" && (
        <>
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
            <TextField
              label="Amount (zkUSD)"
              placeholder="0.00"
              inputMode="decimal"
              autoFocus
              value={amount}
              onChange={setAmount}
              onSubmit={() => canContinue && setPhase("confirm")}
              error={overspent ? `Not enough funds — your balance is $${boldBalance}` : undefined}
            />
            <AmountChipRow
              values={[5, 10, 25, 50]}
              selectedValue={validAmount ? parsed : undefined}
              onSelect={(v) => setAmount(String(v))}
            />
            <Card radius={16} padding={16}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>Require email to claim</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
                    Only the owner of this email can claim the link
                  </div>
                </div>
                <GradientToggle isOn={protectEnabled} onChange={setProtectEnabled} />
              </div>
              {protectEnabled && (
                <div style={{ marginTop: 12 }}>
                  <TextField
                    placeholder="recipient@example.com"
                    type="email"
                    inputMode="email"
                    value={email}
                    onChange={setEmail}
                    error={trimmedEmail && !validEmail ? "Enter a valid email address" : undefined}
                    onSubmit={() => canContinue && setPhase("confirm")}
                  />
                </div>
              )}
            </Card>
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title="Continue"
              isDisabled={!canContinue}
              onClick={() => setPhase("confirm")}
            />
          </div>
        </>
      )}

      {phase === "confirm" && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              {emailLocked ? `Only ${trimmedEmail} can claim` : "Anyone with the link can claim"}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${parsed.toFixed(2)}</div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow
              label="Link type"
              value={emailLocked ? "Email-locked" : "Direct"}
            />
            {emailLocked && <ConfirmationSheetDetailRow label="Locked to" value={trimmedEmail} />}
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            <ConfirmationSheetDetailRow label="Network fee" value="Free — sponsored" />
          </Card>
          {/* Reachable when the balance lands after Continue — the CTA is dead without this. */}
          {overspent && (
            <div style={{ color: "var(--accent-pink)", fontSize: 13, marginTop: 12 }}>
              Not enough funds — your balance is ${boldBalance}
            </div>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={ready ? "Create link" : "Connecting…"}
              isDisabled={!ready || overspent}
              onClick={create}
            />
          </div>
        </>
      )}

      {phase === "proving" && (
        <div style={{ marginTop: 32 }}>
          <StageProgress stages={STAGES} activeKey={stage} />
        </div>
      )}

      {phase === "success" && link && (
        <>
          <div style={{ textAlign: "center", padding: "40px 0 24px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 4px" }}>Link created</h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              {link.flavor === "email"
                ? `$${link.amount} — only ${link.email} can claim it, by signing in with that email in the zk.money app.`
                : `$${link.amount} — share it with anyone, they claim it privately.`}
            </div>
          </div>
          <GlassRowCard>
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <Icon name="link" size={18} color="var(--text-secondary)" />
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontSize: 13,
                }}
              >
                {link.url}
              </span>
              <Icon name="copy" size={16} color={copied ? "var(--accent-green)" : "#fff"} />
            </div>
          </GlassRowCard>
          <div
            style={{
              marginTop: "auto",
              padding: "24px 0",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <PrimaryGradientButton
              title={copied ? "Copied!" : "Copy link"}
              onClick={() => copy(link.url)}
            />
            <PrimaryGradientButton
              title="View link"
              buttonStyle="dark"
              onClick={() => navigate(`/link#${link.fragment}`, { replace: true })}
            />
          </div>
        </>
      )}
    </div>
  )
}
