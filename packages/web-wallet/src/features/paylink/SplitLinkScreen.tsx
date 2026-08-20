import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { computeSplitProposalHash, type PaylinkParams } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { parseEscrowAmount, useAccountContext } from "@obsidion/front-core"
import {
  Card,
  DoubleCheckIcon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { useBack } from "../../ui/hooks"
import {
  claimSplitPayoutWeb,
  decodeSplitFragment,
  fundSplitLinkWeb,
  reclaimSplitWeb,
  signSplitPayout,
  splitLinkStatus,
  splitMemberIndex,
} from "./splitLink"
import { rememberLink } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"

type Busy = "fund" | "sign" | "claim" | "reclaim" | undefined

function short(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

/** Split link view (/link#fragment, split flavor): pot, members, payout signing, reclaim. */
export function SplitLinkScreen({ fragment }: { fragment: string }) {
  const navigate = useNavigate()
  const back = useBack("/")
  const deps = usePaylinkDeps()
  const { accountExists } = useAccountContext()
  const decimals = tokenDecimalsForNetwork(getConfig().network)

  const params = useMemo<PaylinkParams | null>(() => {
    try {
      return decodeSplitFragment(fragment)
    } catch {
      return null
    }
  }, [fragment])

  useEffect(() => {
    if (!params) return
    rememberLink(localStorage, {
      fragment,
      flavor: "split",
      role: "opened",
      detail: `${params.members?.length ?? 0} members`,
    })
  }, [fragment, params])

  const [status, setStatus] = useState<SplitLinkStatus>()
  const [loadError, setLoadError] = useState<string>()
  const [busy, setBusy] = useState<Busy>()
  const [fundAmount, setFundAmount] = useState("")
  const [payoutInputs, setPayoutInputs] = useState<string[]>()

  const refresh = useCallback(async () => {
    if (!deps || !params) return
    try {
      const { status } = await splitLinkStatus(deps, fragment)
      setStatus(status)
      setLoadError(undefined)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [deps, params, fragment])

  useEffect(() => {
    void refresh()
  }, [refresh])

  if (!getConfig().splitLinksEnabled) {
    return (
      <Shell title="Split link" onBack={back}>
        <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 24 }}>
          This is a split payment link, which isn't enabled in this build.
        </div>
      </Shell>
    )
  }
  if (!params) {
    return (
      <Shell title="Split link" onBack={back}>
        <div style={{ color: "var(--accent-pink)", fontSize: 14, marginTop: 24 }}>
          This link couldn't be read.
        </div>
      </Shell>
    )
  }
  // Pre-auth pane: the roster is fragment-carried, so the pot renders before any wallet exists.
  // Membership is fixed at creation, so the CTA only ever promises a way back IN — open (or
  // recover) the wallet you were added with via /enter, returning here through `state.next`.
  // It never suggests creating a wallet: a fresh address cannot be in the roster.
  if (!deps) {
    const memberCount = params.members?.length ?? 0
    const noAccount = accountExists === false
    return (
      <Shell title="Split link" onBack={back}>
        <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
          <div style={{ fontSize: 22, fontWeight: 700 }}>Shared pot</div>
          <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 8 }}>
            {memberCount} members share this pot.{" "}
            {noAccount
              ? "If you're one of them, open the wallet you were added with — this link brings " +
                "you right back. A newly created wallet won't be a member of this pot."
              : "Open your wallet to see the pot and take part."}
          </div>
        </div>
        <div style={{ marginTop: 24 }}>
          <PrimaryGradientButton
            title={noAccount ? "Open your wallet" : "Open wallet"}
            onClick={() => navigate("/enter", { state: { next: `/link#${fragment}` } })}
          />
        </div>
      </Shell>
    )
  }
  if (!status) {
    return (
      <Shell title="Split link" onBack={back}>
        <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 24 }}>
          {loadError ? `Couldn't load this link: ${loadError}` : "Loading the pot…"}
        </div>
      </Shell>
    )
  }

  const members = params.members!
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  const isMember = meIdx >= 0
  const nowSec = BigInt(Math.floor(Date.now() / 1000))
  const expired = !status.settled && nowSec > status.expiresAt
  const fmt = (v: bigint) => `$${formatUnits(v, decimals)}`

  const contributedBy = (idx: number) =>
    status.contributions
      .filter((c) => c.memberIndex === idx)
      .reduce((acc, c) => acc + c.amount, 0n)
  const myContrib = isMember ? contributedBy(meIdx) : 0n

  // Payout editor state, seeded contribution-proportional on first render with a pot.
  const inputs =
    payoutInputs ??
    members.map((_, i) => (status.potTotal > 0n ? formatUnits(contributedBy(i), decimals) : "0"))
  const parsedAmounts = inputs.map((v) => {
    try {
      return parseEscrowAmount(v || "0", decimals).atomic
    } catch {
      return undefined
    }
  })
  const amountsValid = parsedAmounts.every((a) => a !== undefined)
  const payoutSum = amountsValid ? parsedAmounts.reduce((a, b) => a! + b!, 0n)! : undefined
  const sumsMatch = payoutSum !== undefined && payoutSum === status.potTotal
  const proposalHash =
    amountsValid && sumsMatch ? computeSplitProposalHash(parsedAmounts as bigint[]) : undefined
  const signatures = proposalHash
    ? status.approvals.filter((a) => a.proposalHash === proposalHash)
    : []
  const iSigned = signatures.some((s) => s.memberIndex === meIdx)
  const executesPayout = !iSigned && signatures.length + 1 >= status.threshold

  const run = async (kind: Busy, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      await refresh()
    } catch (e) {
      showReportableError(e, `paylink:split-${kind}`)
    } finally {
      setBusy(undefined)
    }
  }

  const myPending = status.pendingPayouts.find((p) => p.memberIndex === meIdx)

  return (
    <Shell
      title="Split link"
      subtitle={
        status.settled
          ? "paid out"
          : expired
            ? "expired"
            : `${fmt(status.potTotal)} pot · ${status.threshold} of ${status.memberCount} signatures to pay out`
      }
      onBack={back}
    >
      {status.settled ? (
        <>
          <div style={{ textAlign: "center", padding: "32px 0 16px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 24, fontWeight: 700, margin: "14px 0 4px" }}>Pot paid out</h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              A split link pays out once — this one is closed.
            </div>
          </div>
          {status.pendingPayouts.length > 0 && (
            <Card radius={16} padding={16}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>
                Unclaimed shares
              </div>
              {status.pendingPayouts.map((p) => (
                <Row
                  key={p.memberIndex}
                  label={p.memberIndex === meIdx ? "You" : short(members[p.memberIndex]!.toString())}
                  value={fmt(p.amount)}
                  accent="green"
                />
              ))}
            </Card>
          )}
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            {myPending ? (
              <PrimaryGradientButton
                title={busy === "claim" ? "Claiming…" : `Claim your ${fmt(myPending.amount)}`}
                isDisabled={!!busy}
                onClick={() =>
                  run("claim", () =>
                    claimSplitPayoutWeb(
                      deps,
                      fragment,
                      Number(formatUnits(myPending.amount, decimals)),
                    ),
                  )
                }
              />
            ) : (
              <PrimaryGradientButton title="Done" buttonStyle="dark" onClick={back} />
            )}
          </div>
        </>
      ) : expired ? (
        <>
          <div style={{ textAlign: "center", padding: "32px 0 16px" }}>
            <h1 style={{ fontSize: 24, fontWeight: 700, margin: "14px 0 4px" }}>Link expired</h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              The pot never paid out — members reclaim what they put in.
            </div>
          </div>
          <Card radius={16} padding={16}>
            {members.map((m, i) => (
              <Row
                key={i}
                label={i === meIdx ? "You" : short(m.toString())}
                value={contributedBy(i) > 0n ? `${fmt(contributedBy(i))} to reclaim` : "nothing in"}
                accent={contributedBy(i) > 0n ? "green" : undefined}
              />
            ))}
          </Card>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            {isMember && myContrib > 0n ? (
              <PrimaryGradientButton
                title={busy === "reclaim" ? "Reclaiming…" : `Reclaim your ${fmt(myContrib)}`}
                isDisabled={!!busy}
                onClick={() =>
                  run("reclaim", () =>
                    reclaimSplitWeb(deps, fragment, Number(formatUnits(myContrib, decimals))),
                  )
                }
              />
            ) : (
              <PrimaryGradientButton title="Done" buttonStyle="dark" onClick={back} />
            )}
          </div>
        </>
      ) : (
        <>
          <Card radius={16} padding={16} style={{ marginTop: 24 }}>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{fmt(status.potTotal)}</div>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 4 }}>
              {status.contributions.length} contribution
              {status.contributions.length === 1 ? "" : "s"} · pays out with {status.threshold} of{" "}
              {status.memberCount} signatures
            </div>
          </Card>

          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Members</div>
            {members.map((m, i) => (
              <Row
                key={i}
                label={i === meIdx ? "You" : short(m.toString())}
                value={contributedBy(i) > 0n ? `in ${fmt(contributedBy(i))}` : "nothing yet"}
                accent={contributedBy(i) > 0n ? "green" : undefined}
              />
            ))}
          </Card>

          {isMember && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Add funds</div>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <div style={{ flex: 1 }}>
                  <TextField
                    placeholder="0.00"
                    inputMode="decimal"
                    value={fundAmount}
                    onChange={setFundAmount}
                  />
                </div>
                <div style={{ width: 120 }}>
                  <PrimaryGradientButton
                    title={busy === "fund" ? "Adding…" : "Add"}
                    isDisabled={!!busy || !(Number.parseFloat(fundAmount) > 0)}
                    onClick={() =>
                      run("fund", async () => {
                        await fundSplitLinkWeb(deps, params, fundAmount)
                        setFundAmount("")
                      })
                    }
                  />
                </div>
              </div>
            </Card>
          )}

          {isMember && status.potTotal > 0n && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Payout</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {members.map((m, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ flex: 1, fontSize: 14 }}>
                      {i === meIdx ? "You" : short(m.toString())}
                    </span>
                    <div style={{ width: 120 }}>
                      <TextField
                        placeholder="0.00"
                        inputMode="decimal"
                        value={inputs[i]!}
                        onChange={(v: string) =>
                          setPayoutInputs(inputs.map((p, j) => (j === i ? v : p)))
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginTop: 12,
                  fontSize: 13,
                  color: sumsMatch ? "var(--accent-green)" : "var(--text-secondary)",
                }}
              >
                <span>Total</span>
                <span>
                  {payoutSum !== undefined ? fmt(payoutSum) : "—"} of {fmt(status.potTotal)}
                </span>
              </div>
              <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 8 }}>
                Amounts must add up to the full pot. If the pot changes before enough members
                sign, signatures reset against the new total.
              </div>
              {proposalHash && (
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 6 }}>
                    {signatures.length} of {status.threshold} signatures for these amounts
                    {iSigned ? " · you signed" : ""}
                  </div>
                </div>
              )}
              <div style={{ marginTop: 12 }}>
                <PrimaryGradientButton
                  title={
                    busy === "sign"
                      ? "Signing…"
                      : iSigned
                        ? signatures.length >= status.threshold
                          ? "Execute payout"
                          : "Signed — waiting for others"
                        : executesPayout
                          ? `Sign & pay out ${fmt(status.potTotal)}`
                          : "Sign these amounts"
                  }
                  isDisabled={
                    !!busy ||
                    !sumsMatch ||
                    (iSigned && signatures.length < status.threshold)
                  }
                  onClick={() =>
                    run("sign", () =>
                      signSplitPayout(
                        deps,
                        fragment,
                        parsedAmounts as bigint[],
                        iSigned && signatures.length >= status.threshold
                          ? "execute"
                          : executesPayout
                            ? "sign-and-execute"
                            : "sign",
                      ),
                    )
                  }
                />
              </div>
            </Card>
          )}

          {!isMember && (
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 16 }}>
              You're not a member of this split link, so you can watch the pot but not take part.
            </div>
          )}
        </>
      )}
    </Shell>
  )
}

function Shell({
  title,
  subtitle,
  onBack,
  children,
}: {
  title: string
  subtitle?: string
  onBack: () => void
  children: React.ReactNode
}) {
  return (
    <div className="ww-flow">
      <ScreenNavBar title={title} subtitle={subtitle} leadingIcon="back" onLeading={onBack} />
      {children}
    </div>
  )
}

function Row({
  label,
  value,
  accent,
}: {
  label: string
  value: string
  accent?: "green"
}) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, padding: "4px 0" }}>
      <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>{label}</span>
      <span
        style={{
          marginLeft: "auto",
          fontSize: 14,
          color: accent === "green" ? "var(--accent-green)" : "var(--text-primary)",
        }}
      >
        {value}
      </span>
    </div>
  )
}
