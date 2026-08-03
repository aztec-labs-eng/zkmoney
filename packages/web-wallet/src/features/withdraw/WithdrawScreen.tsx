import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, isAddress } from "viem"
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
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
  Toast,
} from "@obsidion/web-ds"
import { useL1Wallet } from "../deposit/l1Wallet"
import { getConfig } from "../../config/env"
import { accountSetupPending, ensureAccountReady } from "../onboarding/accountSetup"
import { StageProgress } from "../../ui/StageProgress"
import { submitSponsoredWithdrawal, type WithdrawStage } from "./withdrawGateway"

type Phase = "form" | "confirm" | "proving" | "success"
type Stage = WithdrawStage | "setup"

/** Unstyled wrapper so a GlassRowCard can act as a button without restyling it. */
const rowButtonStyle: React.CSSProperties = {
  all: "unset",
  cursor: "pointer",
  display: "block",
}

const SETUP_STAGE = { key: "setup" as const, label: "Setting up your account (one-time)" }

const STAGES: { key: Stage; label: string }[] = [
  { key: "building", label: "Preparing the withdrawal" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting the L2 burn" },
]

/**
 * Withdraw to L1: recipient + amount → confirm (sponsored, fee-free) → prove
 * the burn → hand off to the chain watcher. Finalization is oxide's relayer;
 * the Activity tab tracks the record to `done`.
 */
export function WithdrawScreen() {
  const navigate = useNavigate()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const { boldBalance } = useBalance()
  // Connected-wallet quick pick — withdrawing back to the wallet you funded
  // from is the common case, and the injected provider already knows it.
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })

  const [phase, setPhase] = useState<Phase>("form")
  const [recipient, setRecipient] = useState("")
  const [amount, setAmount] = useState("")
  const [stage, setStage] = useState<Stage>()
  const [withSetup, setWithSetup] = useState(false)
  const [error, setError] = useState<string>()

  const parsed = Number.parseFloat(amount)
  const validAmount = Number.isFinite(parsed) && parsed > 0
  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  const validRecipient = isAddress(recipient)
  const shortRecipient = validRecipient
    ? `${recipient.slice(0, 6)}…${recipient.slice(-4)}`
    : recipient

  const submit = async () => {
    setPhase("proving")
    setError(undefined)
    setStage(undefined)
    try {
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
          config,
        })
      }
      await submitSponsoredWithdrawal(
        {
          wallet: obsidionWallet,
          account: obsidionAccount,
          tokenService,
          contractService,
        },
        getAddress(recipient),
        amount,
        setStage,
      )
      setPhase("success")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPhase("confirm")
    }
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="Withdraw to Ethereum"
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "form" || phase === "success") navigate("/")
          else if (phase === "confirm") setPhase("form")
        }}
      />

      {phase === "form" && (
        <>
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
            <TextField
              label="Ethereum address"
              placeholder="0x…"
              autoFocus
              value={recipient}
              onChange={setRecipient}
            />
            {!l1.account && (
              <button type="button" style={rowButtonStyle} onClick={() => void l1.connect()}>
                <GlassRowCard>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Icon name="wallet" size={18} color="var(--text-secondary)" />
                    <span style={{ fontSize: 13 }}>
                      {l1.connecting ? "Connecting…" : "Use my connected wallet"}
                    </span>
                  </div>
                </GlassRowCard>
              </button>
            )}
            {l1.account && recipient.toLowerCase() !== l1.account.toLowerCase() && (
              <button
                type="button"
                style={rowButtonStyle}
                onClick={() => setRecipient(l1.account!)}
              >
                <GlassRowCard>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <Icon name="wallet" size={18} color="var(--text-secondary)" />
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
                      {l1.account}
                    </span>
                  </div>
                </GlassRowCard>
              </button>
            )}
            <TextField
              label={`Amount (balance ${boldBalance})`}
              placeholder="0.00"
              inputMode="decimal"
              value={amount}
              onChange={setAmount}
              onSubmit={() => validAmount && validRecipient && setPhase("confirm")}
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
              isDisabled={!validAmount || !validRecipient}
              onClick={() => setPhase("confirm")}
            />
          </div>
        </>
      )}

      {phase === "confirm" && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              Withdraw to Ethereum
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>${parsed.toFixed(2)}</div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow label="To" value={shortRecipient} />
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            <ConfirmationSheetDetailRow label="Network fee" value="Free — sponsored" />
            <ConfirmationSheetDetailRow label="Arrival" value="~1 hour after proving" />
          </Card>
          {error && (
            <div style={{ marginTop: 16 }}>
              <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
            </div>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={ready ? "Withdraw" : "Connecting…"}
              isDisabled={!ready}
              onClick={submit}
            />
          </div>
        </>
      )}

      {phase === "proving" && (
        <div style={{ marginTop: 32 }}>
          <StageProgress stages={withSetup ? [SETUP_STAGE, ...STAGES] : STAGES} activeKey={stage} />
        </div>
      )}

      {phase === "success" && (
        <>
          <div style={{ textAlign: "center", padding: "40px 0 24px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 4px" }}>
              Withdrawal submitted
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              ${parsed.toFixed(2)} is on its way to {shortRecipient}. Funds arrive on Ethereum once
              the network finalizes — track it in Activity.
            </div>
          </div>
          <div
            style={{
              marginTop: "auto",
              padding: "24px 0",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <PrimaryGradientButton title="View in Activity" onClick={() => navigate("/activity")} />
            <PrimaryGradientButton title="Done" buttonStyle="dark" onClick={() => navigate("/")} />
          </div>
        </>
      )}
    </div>
  )
}
