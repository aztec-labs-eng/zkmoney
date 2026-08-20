import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { useBalance } from "@obsidion/front-core"
import {
  Card,
  ConfirmationSheetDetailRow,
  CopyableLinkRow,
  DoubleCheckIcon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { getConfig } from "../../config/env"
import type { CreateStage, PaymentLink } from "./types"
import { createSplitLink } from "./splitLink"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { useBack, useCopy } from "../../ui/hooks"
import { usd } from "../../ui/format"
import { StageProgress } from "../../ui/StageProgress"

type Phase = "details" | "confirm" | "proving" | "success"

const STAGES: { key: CreateStage; label: string }[] = [
  { key: "building", label: "Building your split link" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const MAX_MEMBERS = 10
const EXPIRY_DAYS = 7

function parseAddress(raw: string): AztecAddress | null {
  try {
    return AztecAddress.fromStringUnsafe(raw.trim())
  } catch {
    return null
  }
}

/** Create a split link: members + signatures threshold → confirm → prove → share. */
export function NewSplitLinkScreen() {
  const navigate = useNavigate()
  const back = useBack("/links/new")
  const deps = usePaylinkDeps()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [phase, setPhase] = useState<Phase>("details")
  const [memberInputs, setMemberInputs] = useState<string[]>([""])
  const [threshold, setThreshold] = useState(2)
  const [seedAmount, setSeedAmount] = useState("")
  const [stage, setStage] = useState<CreateStage>()
  const [link, setLink] = useState<PaymentLink>()
  const { copied, copy } = useCopy()

  const creator = deps?.account.getAddress()
  const others = memberInputs.map((raw) => ({ raw, parsed: parseAddress(raw) }))
  const filled = others.filter((o) => o.raw.trim() !== "")
  const allValid = filled.length > 0 && filled.every((o) => o.parsed !== null)
  const members = useMemo(() => {
    if (!creator || !allValid) return undefined
    const list = [creator, ...filled.map((o) => o.parsed!)]
    const distinct = new Set(list.map((a) => a.toString())).size === list.length
    return distinct && list.length >= 2 && list.length <= MAX_MEMBERS ? list : undefined
  }, [creator, allValid, memberInputs])

  const memberCount = members?.length ?? filled.length + 1
  const clampedThreshold = Math.min(threshold, memberCount)
  const seedParsed = Number.parseFloat(seedAmount)
  const validSeed = seedAmount.trim() === "" || (Number.isFinite(seedParsed) && seedParsed > 0)
  const overspent =
    assetsLoaded && seedAmount.trim() !== "" && seedParsed > (walletAsset?.balance ?? 0)
  const canContinue = !!members && validSeed && !overspent
  const ready = !!deps

  const create = async () => {
    setPhase("proving")
    try {
      setLink(
        await createSplitLink(
          deps!,
          members!,
          clampedThreshold,
          EXPIRY_DAYS,
          seedAmount.trim() === "" ? undefined : seedAmount,
          setStage,
        ),
      )
      setPhase("success")
    } catch (e) {
      showReportableError(e, "paylink:split-create")
      fireEvent("action_failed", { action: "paylink:split-create", code: failureCode(e) })
      setPhase("confirm")
    }
  }

  if (!getConfig().splitLinksEnabled) {
    return (
      <div className="ww-flow">
        <ScreenNavBar title="Split link" leadingIcon="back" onLeading={back} />
        <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 24 }}>
          Split links aren't enabled in this build.
        </div>
      </div>
    )
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="New split link"
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "details" || phase === "success") back()
          else if (phase === "confirm") setPhase("details")
        }}
      />

      {phase === "details" && (
        <>
          <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
            <Card radius={16} padding={16}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>Members</div>
                <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                  {memberCount} of {MAX_MEMBERS}
                </div>
              </div>
              <div style={{ color: "var(--text-secondary)", fontSize: 12, marginBottom: 12 }}>
                You, plus the addresses below. Any member can add any amount to the pot, as often
                as they like.
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {memberInputs.map((value, i) => (
                  <TextField
                    key={i}
                    placeholder="Member address (0x…)"
                    value={value}
                    onChange={(v: string) =>
                      setMemberInputs((prev) => prev.map((p, j) => (j === i ? v : p)))
                    }
                    error={
                      value.trim() !== "" && parseAddress(value) === null
                        ? "Not a valid Aztec address"
                        : undefined
                    }
                  />
                ))}
              </div>
              <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
                {memberInputs.length < MAX_MEMBERS - 1 && (
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    style={{ color: "var(--text-secondary)", fontSize: 13, fontWeight: 500 }}
                    onClick={() => setMemberInputs((prev) => [...prev, ""])}
                  >
                    + Add member
                  </button>
                )}
                {memberInputs.length > 1 && (
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    style={{ color: "var(--text-secondary)", fontSize: 13, fontWeight: 500 }}
                    onClick={() => setMemberInputs((prev) => prev.slice(0, -1))}
                  >
                    − Remove
                  </button>
                )}
              </div>
            </Card>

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
                  <div style={{ fontSize: 14, fontWeight: 600 }}>Signatures to pay out</div>
                  <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
                    Members who must sign the same payout amounts
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    style={stepBtnStyle}
                    onClick={() => setThreshold((t) => Math.max(1, t - 1))}
                  >
                    −
                  </button>
                  <span style={{ fontSize: 16, fontWeight: 600, minWidth: 56, textAlign: "center" }}>
                    {clampedThreshold} of {memberCount}
                  </span>
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    style={stepBtnStyle}
                    onClick={() => setThreshold((t) => Math.min(memberCount, t + 1))}
                  >
                    +
                  </button>
                </div>
              </div>
            </Card>

            <TextField
              label="Start the pot with (optional, zkUSD)"
              placeholder="0.00"
              inputMode="decimal"
              value={seedAmount}
              onChange={setSeedAmount}
              error={
                overspent
                  ? `Not enough funds — your balance is $${walletBalance}`
                  : seedAmount.trim() !== "" && !validSeed
                    ? "Enter a valid amount"
                    : undefined
              }
            />
            <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
              The link expires in {EXPIRY_DAYS} days. If the pot hasn't paid out by then, each
              member reclaims exactly what they put in.
            </div>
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
              {seedAmount.trim() !== "" ? "Your first contribution" : "Starting an empty pot"}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>
              {seedAmount.trim() !== "" ? usd(seedParsed) : "$0.00"}
            </div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow label="Link type" value={`Split — ${memberCount} members`} />
            <ConfirmationSheetDetailRow
              label="Signatures to pay out"
              value={`${clampedThreshold} of ${memberCount}`}
            />
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            <ConfirmationSheetDetailRow label="Expires" value={`${EXPIRY_DAYS} days`} />
            <ConfirmationSheetDetailRow label="Network fee" value="Paid from your balance" />
          </Card>
          <Card radius={16} padding={16} style={{ marginTop: 12 }}>
            <div style={{ fontSize: 13, lineHeight: 1.45 }}>
              Members add to the pot whenever they like, any amount. It pays out once — when{" "}
              {clampedThreshold} of the {memberCount} members sign the same payout amounts. After
              expiry, anything left goes back to whoever put it in.
            </div>
          </Card>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={
                ready
                  ? seedAmount.trim() !== ""
                    ? `Create & add ${usd(seedParsed)}`
                    : "Create split link"
                  : "Connecting…"
              }
              isDisabled={!ready}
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
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 4px" }}>
              Split link created
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              {Number(link.amount) > 0
                ? `Your $${link.amount} started the pot. `
                : "The pot is ready. "}
              Share the link — members use it to add funds and sign the payout.
            </div>
          </div>
          <CopyableLinkRow url={link.url} copied={copied} onCopy={() => copy(link.url)} />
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

const stepBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 32,
  height: 32,
  borderRadius: 9999,
  background: "rgba(255,255,255,0.06)",
  boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08)",
  color: "var(--text-secondary)",
  fontSize: 16,
}
