import { useCallback, useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { computeSplitProposalHash, type PaylinkParams } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { parseEscrowAmount } from "@obsidion/front-core"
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

/** Where the pot renders: "app" = centered card inside the sidebar shell (links/pot),
 *  "link" = the shared /link#fragment surface in the onboarding card. Same logic, two hosts. */
type Host = "app" | "link"

function short(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}

/** In-app pot route (links/pot#fragment) — the shell host around SplitLinkScreen. */
export function SplitPotScreen() {
  const fragment = useLocation().hash.replace(/^#/, "")
  return <SplitLinkScreen fragment={fragment} host="app" />
}

/** Shared-pot view, member-only: pot, add funds, payout signing, reclaim. */
export function SplitLinkScreen({ fragment, host = "link" }: { fragment: string; host?: Host }) {
  const navigate = useNavigate()
  const back = useBack(host === "app" ? "/links" : "/")
  const deps = usePaylinkDeps()
  const decimals = tokenDecimalsForNetwork(getConfig().network)

  const params = useMemo<PaylinkParams | null>(() => {
    try {
      return decodeSplitFragment(fragment)
    } catch {
      return null
    }
  }, [fragment])

  // Members only: a pot someone else's link happens to reach is not "yours" to index.
  useEffect(() => {
    if (!params || !deps) return
    if (splitMemberIndex(params, deps.account.getAddress()) < 0) return
    rememberLink(localStorage, {
      fragment,
      flavor: "split",
      role: "opened",
      detail: `${params.members?.length ?? 0} members`,
    })
  }, [fragment, params, deps])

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
      <Shell host={host} title="Shared pot" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          Shared pots aren't enabled in this build.
        </span>
      </Shell>
    )
  }
  if (!params) {
    return (
      <Shell host={host} title="Shared pot" onBack={back}>
        <span style={{ color: "var(--accent-pink)", fontSize: 14, marginTop: 24 }}>
          This link couldn't be read.
        </span>
      </Shell>
    )
  }
  // Pots reach members through their contact chat, so the only pre-auth state is a locked
  // wallet: hand off to /enter and return here through `state.next`. The in-app host sits
  // behind the unlock gate already — there, missing deps just means the asset layer is
  // still connecting.
  if (!deps) {
    if (host === "app") {
      return (
        <Shell host={host} title="Shared pot" onBack={back}>
          <span className="ww-pot-hint" style={{ marginTop: 24 }}>
            Loading the pot…
          </span>
        </Shell>
      )
    }
    return (
      <Shell host={host} title="Shared pot" onBack={back}>
        <div className="ww-pot-hero">
          <span className="ww-pot-hero__label">Open your wallet to see this pot.</span>
        </div>
        <div style={{ marginTop: 24 }}>
          <PrimaryGradientButton
            title="Open wallet"
            onClick={() => navigate("/enter", { state: { next: `/link#${fragment}` } })}
          />
        </div>
      </Shell>
    )
  }
  if (!status) {
    return (
      <Shell host={host} title="Shared pot" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          {loadError ? `Couldn't load this link: ${loadError}` : "Loading the pot…"}
        </span>
      </Shell>
    )
  }

  const members = params.members!
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  // Pots are member-only: they arrive through each member's chat, so a non-member holding the
  // URL gets a closed door, not a view of the pot.
  if (meIdx < 0) {
    return (
      <Shell host={host} title="Shared pot" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This pot isn't shared with your wallet.
        </span>
      </Shell>
    )
  }
  const nowSec = BigInt(Math.floor(Date.now() / 1000))
  const expired = !status.settled && nowSec > status.expiresAt
  const fmt = (v: bigint) => `$${formatUnits(v, decimals)}`

  const contributedBy = (idx: number) =>
    status.contributions.filter((c) => c.memberIndex === idx).reduce((acc, c) => acc + c.amount, 0n)
  const myContrib = contributedBy(meIdx)

  // Payout editor state, seeded contribution-proportional on first render with a pot. Every
  // member gets an editable amount — the contract pays out the full roster in one shot.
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
  const remainder = payoutSum !== undefined ? status.potTotal - payoutSum : undefined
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
      host={host}
      title="Shared pot"
      subtitle={
        status.settled
          ? "paid out"
          : expired
          ? "expired"
          : `${status.threshold} of ${status.memberCount} signatures to pay out`
      }
      onBack={back}
    >
      {status.settled ? (
        <>
          <div className="ww-pot-hero">
            <DoubleCheckIcon size={40} />
            <span className="ww-pot-hero__amount" style={{ fontSize: 24 }}>
              Pot paid out
            </span>
            <span className="ww-pot-hero__sub">A pot pays out once. This one is closed.</span>
          </div>
          {status.pendingPayouts.length > 0 && (
            <Card radius={16} padding={16}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">Unclaimed shares</span>
              </div>
              {status.pendingPayouts.map((p) => (
                <Row
                  key={p.memberIndex}
                  label={
                    p.memberIndex === meIdx ? "You" : short(members[p.memberIndex]!.toString())
                  }
                  value={fmt(p.amount)}
                  tone="green"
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
          <div className="ww-pot-hero">
            <span className="ww-pot-hero__amount" style={{ fontSize: 24 }}>
              Pot expired
            </span>
            <span className="ww-pot-hero__sub">
              No payout happened. Each member takes back what they put in.
            </span>
          </div>
          <Card radius={16} padding={16}>
            {members.map((m, i) => (
              <Row
                key={i}
                label={i === meIdx ? "You" : short(m.toString())}
                value={contributedBy(i) > 0n ? `${fmt(contributedBy(i))} to reclaim` : "nothing in"}
                tone={contributedBy(i) > 0n ? "green" : undefined}
              />
            ))}
          </Card>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            {myContrib > 0n ? (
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
          <div className="ww-pot-hero">
            <span className="ww-pot-hero__label">In the pot</span>
            <span className="ww-pot-hero__amount">{fmt(status.potTotal)}</span>
            <span className="ww-pot-hero__sub">
              {status.contributions.length} contribution
              {status.contributions.length === 1 ? "" : "s"} · pays out with {status.threshold} of{" "}
              {status.memberCount} signatures
            </span>
          </div>

          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Members</span>
            </div>
            {members.map((m, i) => (
              <Row
                key={i}
                label={i === meIdx ? "You" : short(m.toString())}
                value={contributedBy(i) > 0n ? `in ${fmt(contributedBy(i))}` : "nothing yet"}
                tone={contributedBy(i) > 0n ? "green" : undefined}
              />
            ))}
          </Card>

          <Card radius={16} padding={16} style={{ marginTop: 12 }}>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Add funds</span>
            </div>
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

          {status.potTotal > 0n && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">Payout</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {members.map((m, i) => (
                  <div key={i} className="ww-pot-row">
                    <span className="ww-pot-row__who">
                      {i === meIdx ? "You" : short(m.toString())}
                    </span>
                    <div className="ww-pot-row__field">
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
              <div className="ww-pot-row" style={{ marginTop: 12 }}>
                <span className="ww-pot-row__who ww-pot-muted">Total</span>
                <span className="ww-pot-row__status" data-tone={sumsMatch ? "green" : undefined}>
                  {payoutSum !== undefined ? fmt(payoutSum) : "…"} of {fmt(status.potTotal)}
                </span>
              </div>
              {remainder !== undefined && remainder !== 0n && (
                <div className="ww-pot-row">
                  <span className="ww-pot-row__who ww-pot-muted">
                    {remainder > 0n ? "Left to assign" : "Over the pot"}
                  </span>
                  <span
                    className="ww-pot-row__status"
                    data-tone={remainder < 0n ? "pink" : undefined}
                  >
                    {fmt(remainder < 0n ? -remainder : remainder)}
                  </span>
                </div>
              )}
              <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                Amounts must equal the pot. If the pot changes, signatures reset.
              </span>
              {proposalHash && (
                <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                  {signatures.length} of {status.threshold} signatures for these amounts
                  {iSigned ? " · you signed" : ""}
                </span>
              )}
              <div style={{ marginTop: 12 }}>
                <PrimaryGradientButton
                  title={
                    busy === "sign"
                      ? "Signing…"
                      : iSigned
                      ? signatures.length >= status.threshold
                        ? "Execute payout"
                        : "Signed. Waiting for others"
                      : executesPayout
                      ? `Sign & pay out ${fmt(status.potTotal)}`
                      : "Sign these amounts"
                  }
                  isDisabled={
                    !!busy || !sumsMatch || (iSigned && signatures.length < status.threshold)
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
        </>
      )}
    </Shell>
  )
}

function Shell({
  host,
  title,
  subtitle,
  onBack,
  children,
}: {
  host: Host
  title: string
  subtitle?: string
  onBack: () => void
  children: React.ReactNode
}) {
  const inner = (
    <>
      <ScreenNavBar title={title} subtitle={subtitle} leadingIcon="back" onLeading={onBack} />
      {children}
    </>
  )
  if (host === "app") {
    return (
      <div className="ww-pot-page">
        <section className="ww-pot-card">{inner}</section>
      </div>
    )
  }
  return <div className="ww-flow">{inner}</div>
}

function Row({ label, value, tone }: { label: string; value: string; tone?: "green" }) {
  return (
    <div className="ww-pot-row">
      <span className="ww-pot-row__who ww-pot-muted">{label}</span>
      <span className="ww-pot-row__status" data-tone={tone}>
        {value}
      </span>
    </div>
  )
}
