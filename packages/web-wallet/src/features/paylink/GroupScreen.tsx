import { useCallback, useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { computeGroupProposalHash, type PaylinkParams } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { GroupPayout, GroupSignature, GroupStatus } from "@obsidion/core/types"
import {
  groupTotals,
  PotSignatureStore,
  sanitizePotName,
  proRataCloseProposal,
  randomSalt,
  useContactsDirectory,
  type PotSignatureRow,
} from "@obsidion/front-core"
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
import { createLiveRefresher } from "./liveRefresh"
import { resolveMemberLabels } from "./memberLabels"
import {
  composeGroupPayout,
  groupPayoutOf,
  LEG_CAP_HINT,
  validateAgainstBalance,
} from "./groupPayout"
import {
  contributeGroupWeb,
  decodeGroupFragment,
  executeGroupPayoutWeb,
  groupLinkStatus,
  groupMemberIndex,
  knownGroupSignatures,
  signGroupPayoutWeb,
} from "./groupLink"
import type { PotSignatureDelivery } from "./splitLink"
import { listLinkRecords, rememberLink } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"

type Busy = "fund" | "sign" | "execute" | undefined

/** Where the link renders: "app" = centered card inside the sidebar shell (/pots/group),
 *  "link" = the shared /link#fragment surface in the onboarding card. Same logic, two hosts. */
type Host = "app" | "link"

/** Polling cadence while the tab is visible; store pushes and visibility changes refresh sooner. */
const LIVE_REFRESH_MS = 20_000

/** Reads of a never-before-opened group that prove the escrow's tag secrets took effect. */
const READS_TO_TRUST_BALANCE = 2

/** In-app group route (/pots/group#fragment) — the shell host around GroupScreen. */
export function GroupHostScreen() {
  const fragment = useLocation().hash.replace(/^#/, "")
  return <GroupScreen fragment={fragment} host="app" />
}

/** Group view, member-only: balance, per-member totals, contribute, payout signing, close. */
export function GroupScreen({ fragment, host = "link" }: { fragment: string; host?: Host }) {
  const navigate = useNavigate()
  const back = useBack(host === "app" ? "/pots" : "/")
  const deps = usePaylinkDeps()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const { contacts } = useContactsDirectory()

  const params = useMemo<PaylinkParams | null>(() => {
    try {
      return decodeGroupFragment(fragment)
    } catch {
      return null
    }
  }, [fragment])
  // Peer-supplied and unauthenticated, so it names the screen but proves nothing.
  const title = sanitizePotName(params?.name) ?? "Group"

  // The escrow's token notes are tagged per member and the tag secrets are registered by opening
  // the group, so a device's first read can come back short. Captured before this visit's own
  // record is written, it says whether the balance on screen can be trusted to be the whole of it.
  const [openedBefore] = useState(() =>
    listLinkRecords(localStorage).some((r) => r.fragment === fragment && r.flavor === "group"),
  )

  // Members only: a link someone else's URL happens to reach is not "yours" to index.
  useEffect(() => {
    if (!params || !deps) return
    if (groupMemberIndex(params, deps.account.getAddress()) < 0) return
    rememberLink(localStorage, {
      fragment,
      flavor: "group",
      role: "opened",
      detail: `${params.members?.length ?? 0} members`,
      name: sanitizePotName(params.name),
    })
  }, [fragment, params, deps])

  const [status, setStatus] = useState<GroupStatus>()
  const [reads, setReads] = useState(0)
  const [signatureRows, setSignatureRows] = useState<PotSignatureRow[]>([])
  const [loadError, setLoadError] = useState<string>()
  const [busy, setBusy] = useState<Busy>()
  const [fundAmount, setFundAmount] = useState("")
  const [inputs, setInputs] = useState<string[]>()
  // Undefined follows whatever the gossiped proposal is; the tabs set it outright.
  const [closing, setClosing] = useState<boolean>()
  const [deliveries, setDeliveries] = useState<PotSignatureDelivery[]>()
  // A composition nobody has signed yet needs a salt of its own; stable for this screen so editing
  // an amount does not orphan the signature just collected for it.
  const [draftSalt] = useState(randomSalt)

  const refresh = useCallback(async () => {
    if (!deps || !params) return
    try {
      // Reading the status reconstructs the escrow, which is what registers each member's tag
      // secret — the group has to be opened on this device before its money is fully visible.
      const [{ status }, known] = await Promise.all([
        groupLinkStatus(deps, fragment),
        knownGroupSignatures(fragment),
      ])
      setStatus(status)
      setReads((n) => n + 1)
      setSignatureRows(known.rows)
      setLoadError(undefined)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [deps, params, fragment])

  // Live: poll while visible, refresh on return to the tab and on every signature landing.
  useEffect(() => {
    if (!deps || !params) return
    const live = createLiveRefresher({
      refresh,
      intervalMs: LIVE_REFRESH_MS,
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
      subscribe: [(listener) => PotSignatureStore.get().subscribe(listener)],
    })
    live.start()
    live.trigger()
    return () => live.stop()
  }, [refresh, deps, params])

  if (!getConfig().splitLinksEnabled) {
    return (
      <Shell host={host} title={title} onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          Groups aren't enabled in this build.
        </span>
      </Shell>
    )
  }
  if (!params) {
    return (
      <Shell host={host} title={title} onBack={back}>
        <span style={{ color: "var(--accent-pink)", fontSize: 14, marginTop: 24 }}>
          This link couldn't be read.
        </span>
      </Shell>
    )
  }
  // Groups reach members through their contact chat, so the only pre-auth state is a locked
  // wallet: hand off to /enter and return here through `state.next`. The in-app host sits behind
  // the unlock gate already — there, missing deps just means the asset layer is still connecting.
  if (!deps) {
    if (host === "app") {
      return (
        <Shell host={host} title={title} onBack={back}>
          <span className="ww-pot-hint" style={{ marginTop: 24 }}>
            Loading…
          </span>
        </Shell>
      )
    }
    return (
      <Shell host={host} title={title} onBack={back}>
        <div className="ww-pot-hero">
          <span className="ww-pot-hero__label">Open your wallet to see this group.</span>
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
      <Shell host={host} title={title} onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          {loadError ? `Couldn't load this group: ${loadError}` : "Loading…"}
        </span>
      </Shell>
    )
  }

  const members = params.members!
  const me = deps.account.getAddress().toString()
  const meIdx = groupMemberIndex(params, deps.account.getAddress())
  // Member-only: the link arrives through each member's chat, so a non-member holding the URL
  // gets a closed door, not a view of the group.
  if (meIdx < 0) {
    return (
      <Shell host={host} title={title} onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't shared with your wallet.
        </span>
      </Shell>
    )
  }

  const labels = resolveMemberLabels(params, contacts, me)
  const who = (idx: number) => labels[idx]?.label ?? `#${idx}`
  const fmt = (v: bigint) =>
    v < 0n ? `-$${formatUnits(-v, decimals)}` : `$${formatUnits(v, decimals)}`
  const creatorOnly = status.mode === "creator-only"
  const isCreator = meIdx === 0
  const { perMember, balance } = groupTotals(status)
  const synced = openedBefore || reads >= READS_TO_TRUST_BALANCE

  // Signatures are what this device knows (its own + those gossiped to it), grouped by proposal.
  const byProposal = new Map<string, PotSignatureRow[]>()
  for (const row of signatureRows) {
    const list = byProposal.get(row.proposalHash) ?? []
    list.push(row)
    byProposal.set(row.proposalHash, list)
  }
  const leading = [...byProposal.values()].sort((a, b) => b.length - a.length)[0]
  const seeded =
    leading && leading[0]!.amountsAtomic.length === members.length
      ? leading[0]!.amountsAtomic.map((a) =>
          BigInt(a) === 0n ? "" : formatUnits(BigInt(a), decimals),
        )
      : members.map(() => "")
  const values = inputs ?? seeded
  // A gossiped close carries its flag, so the editor opens on the proposal the others are signing.
  const isClosing = closing ?? leading?.[0]?.closesGroup ?? false
  const composed = composeGroupPayout(values, decimals, balance, { close: isClosing })

  // The salt binds a proposal, so co-signers must reuse the one the first signer minted. Any salt
  // this device has seen that reproduces the composed proposal wins; otherwise this is a new one.
  const payoutFor = (salt: string): GroupPayout => groupPayoutOf(composed, salt, isClosing)
  const knownSalts = [...new Set(signatureRows.map((r) => r.salt).filter(Boolean))] as string[]
  let payout: GroupPayout | undefined
  let proposalHash: string | undefined
  if (!composed.error) {
    for (const candidate of [...knownSalts, draftSalt]) {
      const hash = computeGroupProposalHash(payoutFor(candidate))
      if (candidate === draftSalt || byProposal.has(hash)) {
        payout = payoutFor(candidate)
        proposalHash = hash
        break
      }
    }
  }
  const signatures = proposalHash ? byProposal.get(proposalHash) ?? [] : []
  const iSigned = signatures.some((s) => s.memberIndex === meIdx)
  const enough = creatorOnly
    ? signatures.some((s) => s.memberIndex === 0)
    : signatures.length >= status.threshold
  const toDistribute = (): GroupSignature[] =>
    signatures.map((s) => ({ memberIndex: s.memberIndex, signature: s.signature }))

  /** The pro-rata wind-down: a close when it drains the group, a plain payout when the leg cap
   *  leaves a residual that a later round has to clear. */
  const wind = (() => {
    if (!synced || balance <= 0n) return undefined
    try {
      const proposal = proRataCloseProposal(status, draftSalt)
      return proposal.payout.recipients.length > 0 ? proposal : undefined
    } catch {
      return undefined
    }
  })()
  const rowsFrom = (proposal: GroupPayout): string[] =>
    members.map((_, i) => {
      const leg = proposal.recipients.indexOf(i)
      return leg >= 0 ? formatUnits(proposal.amounts[leg]!, decimals) : ""
    })

  const run = async (kind: Busy, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      await refresh()
    } catch (e) {
      showReportableError(e, `paylink:group-${kind}`)
    } finally {
      setBusy(undefined)
    }
  }

  /** The balance moves whenever a member contributes, so every signature and every submission is
   *  checked against a freshly read one — a close that no longer drains the group is refused. */
  const withFreshBalance = async (proposal: GroupPayout) => {
    const { status: fresh } = await groupLinkStatus(deps, fragment)
    setStatus(fresh)
    const refusal = validateAgainstBalance(proposal, fresh.balance, decimals)
    if (refusal) throw new Error(refusal)
  }

  const sign = (proposal: GroupPayout) =>
    run("sign", async () => {
      await withFreshBalance(proposal)
      const result = await signGroupPayoutWeb(deps, fragment, proposal)
      setDeliveries(result.deliveries)
    })
  const execute = (proposal: GroupPayout, sigs: GroupSignature[]) =>
    run("execute", async () => {
      await withFreshBalance(proposal)
      await executeGroupPayoutWeb(deps, fragment, proposal, sigs)
      setInputs(undefined)
      setClosing(undefined)
    })
  // Creator-only: one step. The creator's own signature is enough, so sign locally and execute.
  const signAndExecute = (proposal: GroupPayout) =>
    run("execute", async () => {
      await withFreshBalance(proposal)
      const { signature } = await signGroupPayoutWeb(deps, fragment, proposal)
      await executeGroupPayoutWeb(deps, fragment, proposal, [{ memberIndex: 0, signature }])
      setInputs(undefined)
      setClosing(undefined)
    })

  const payoutRule = creatorOnly
    ? `${isCreator ? "You decide" : `${who(0)} decides`} the payouts`
    : `${status.threshold} of ${status.memberCount} signatures to pay out`
  const canPropose = !creatorOnly || isCreator
  const actionWord = isClosing ? "Close with" : "Pay out"

  return (
    <Shell host={host} title={title} subtitle={status.closed ? "closed" : payoutRule} onBack={back}>
      {status.closed ? (
        <>
          <div className="ww-pot-hero">
            <DoubleCheckIcon size={40} />
            <span className="ww-pot-hero__amount" style={{ fontSize: 24 }}>
              Closed
            </span>
            <span className="ww-pot-hero__sub">
              This group is closed. Nothing can be added or paid out.
            </span>
          </div>
          <Ledger status={status} who={who} fmt={fmt} />
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton title="Done" buttonStyle="dark" onClick={back} />
          </div>
        </>
      ) : (
        <>
          <div className="ww-pot-hero">
            <span className="ww-pot-hero__label">In the group</span>
            <span className="ww-pot-hero__amount">{fmt(balance)}</span>
            <span className="ww-pot-hero__sub">
              {status.memberCount} members · {payoutRule}
            </span>
          </div>

          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Members</span>
            </div>
            {perMember.map((m) => (
              <Row
                key={m.memberIndex}
                label={m.memberIndex === 0 ? `${who(m.memberIndex)} · Creator` : who(m.memberIndex)}
                value={
                  m.in === 0n && m.out === 0n
                    ? "nothing yet"
                    : m.out === 0n
                    ? `in ${fmt(m.in)}`
                    : `in ${fmt(m.in)} · out ${fmt(m.out)} · net ${fmt(m.net)}`
                }
                tone={m.net > 0n ? "green" : undefined}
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
                      await contributeGroupWeb(deps, params, fundAmount)
                      setFundAmount("")
                    })
                  }
                />
              </div>
            </div>
          </Card>

          {status.payouts.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <Ledger status={status} who={who} fmt={fmt} />
            </div>
          )}

          {balance > 0n && !canPropose && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">Payout</span>
              </div>
              <span className="ww-pot-hint">
                {who(0)} decides the payouts. Whatever you're paid lands in your balance.
              </span>
            </Card>
          )}

          {balance > 0n && canPropose && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">{isClosing ? "Close the group" : "Payout"}</span>
              </div>
              <div className="ww-pot-modes">
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-pot-mode"
                  data-selected={!isClosing}
                  onClick={() => {
                    setClosing(false)
                    setInputs(undefined)
                  }}
                >
                  <span className="ww-pot-mode__title">Pay out</span>
                  <span className="ww-pot-mode__sub">The group keeps running</span>
                </button>
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-pot-mode"
                  data-selected={isClosing}
                  disabled={!wind}
                  onClick={() => {
                    if (!wind) return
                    // A residual means the leg cap cut the wind-down short. Closing there would
                    // strand it, so it goes out as a payout and the next round finishes the job.
                    setClosing(wind.residual === 0n && !!wind.payout.close)
                    setInputs(rowsFrom(wind.payout))
                  }}
                >
                  <span className="ww-pot-mode__title">Split it back</span>
                  <span className="ww-pot-mode__sub">
                    {!synced ? "Still syncing" : wind ? "Pro rata, then close" : "Nothing to split"}
                  </span>
                </button>
              </div>
              {!synced && (
                <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                  This device is still catching up on the group. Closing waits until it has the
                  whole balance.
                </span>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                {members.map((_, i) => (
                  <div key={i} className="ww-pot-row">
                    <span className="ww-pot-row__who">{who(i)}</span>
                    <div className="ww-pot-row__field">
                      <TextField
                        placeholder="0.00"
                        inputMode="decimal"
                        value={values[i] ?? ""}
                        onChange={(v: string) => setInputs(values.map((p, j) => (j === i ? v : p)))}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div className="ww-pot-row" style={{ marginTop: 12 }}>
                <span className="ww-pot-row__who ww-pot-muted">Total</span>
                <span className="ww-pot-row__status" data-tone={payout ? "green" : undefined}>
                  {fmt(composed.total)} of {fmt(balance)}
                </span>
              </div>
              {composed.remainder !== 0n && (
                <div className="ww-pot-row">
                  <span className="ww-pot-row__who ww-pot-muted">
                    {composed.remainder > 0n
                      ? isClosing
                        ? "Still unassigned"
                        : "Stays in the group"
                      : "Over the balance"}
                  </span>
                  <span
                    className="ww-pot-row__status"
                    data-tone={composed.remainder < 0n || isClosing ? "pink" : undefined}
                  >
                    {fmt(composed.remainder < 0n ? -composed.remainder : composed.remainder)}
                  </span>
                </div>
              )}
              <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                {composed.error ??
                  (isClosing
                    ? "Closing pays these amounts and ends the group. Nothing can be added after."
                    : "Members you leave blank get nothing this time.")}
              </span>
              {composed.errorCode === "leg-cap" && !isClosing && (
                <span className="ww-pot-hint" style={{ display: "block", marginTop: 4 }}>
                  {LEG_CAP_HINT}
                </span>
              )}

              {creatorOnly ? (
                <div style={{ marginTop: 12 }}>
                  <PrimaryGradientButton
                    title={
                      busy === "execute" ? "Paying out…" : `${actionWord} ${fmt(composed.total)}`
                    }
                    isDisabled={!!busy || !payout}
                    onClick={() => payout && void signAndExecute(payout)}
                  />
                </div>
              ) : (
                <>
                  {payout && (
                    <div style={{ marginTop: 8 }}>
                      <Row
                        label="Signed"
                        value={`${signatures.length} of ${status.threshold}`}
                        tone={enough ? "green" : undefined}
                      />
                      {signatures.length > 0 && (
                        <span className="ww-pot-hint" style={{ display: "block" }}>
                          {signatures
                            .map((s) => s.memberIndex)
                            .sort((a, b) => a - b)
                            .map(who)
                            .join(", ")}
                        </span>
                      )}
                      <span className="ww-pot-hint" style={{ display: "block", marginTop: 4 }}>
                        Signatures travel in chat. This count is what your wallet has seen.
                      </span>
                    </div>
                  )}
                  {deliveries && deliveries.some((d) => !d.delivered) && (
                    <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                      Not delivered to{" "}
                      {deliveries
                        .filter((d) => !d.delivered)
                        .map((d) => who(d.memberIndex))
                        .join(", ")}
                      . They see your signature once messaging catches up.
                    </span>
                  )}
                  <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                    {!iSigned && (
                      <PrimaryGradientButton
                        title={busy === "sign" ? "Signing…" : "Sign these amounts"}
                        isDisabled={!!busy || !payout}
                        onClick={() => payout && void sign(payout)}
                      />
                    )}
                    {iSigned && !enough && (
                      <PrimaryGradientButton
                        title="Signed. Waiting for others"
                        buttonStyle="dark"
                        isDisabled
                      />
                    )}
                    {enough && payout && (
                      <PrimaryGradientButton
                        title={
                          busy === "execute"
                            ? "Paying out…"
                            : `${actionWord} ${fmt(composed.total)}`
                        }
                        isDisabled={!!busy}
                        onClick={() => void execute(payout, toDistribute())}
                      />
                    )}
                  </div>
                </>
              )}
            </Card>
          )}

          {balance === 0n && canPropose && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">Close the group</span>
              </div>
              <span className="ww-pot-hint">
                A close pays out the balance, so an empty group stays open.
              </span>
            </Card>
          )}
        </>
      )}
    </Shell>
  )
}

/** Every leg the group has paid, with the running total it adds up to. */
function Ledger({
  status,
  who,
  fmt,
}: {
  status: GroupStatus
  who: (idx: number) => string
  fmt: (v: bigint) => string
}) {
  if (status.payouts.length === 0) return null
  const total = status.payouts.reduce((sum, p) => sum + p.amount, 0n)
  return (
    <Card radius={16} padding={16}>
      <div className="ww-pot-label">
        <span className="zkm-field__label">Paid out</span>
        <span className="ww-pot-label__count">{fmt(total)}</span>
      </div>
      {status.payouts.map((p, i) => (
        <Row
          key={`${p.proposalHash}-${p.memberIndex}-${i}`}
          label={who(p.memberIndex)}
          value={fmt(p.amount)}
        />
      ))}
    </Card>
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
