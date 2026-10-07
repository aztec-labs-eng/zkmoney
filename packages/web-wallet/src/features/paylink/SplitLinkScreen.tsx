import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import {
  computeSplitProposalHash,
  type PaylinkParams,
  type PotMemberSignature,
} from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  parseEscrowAmount,
  PotSignatureStore,
  sanitizePotName,
  useContactsDirectory,
  type PotSignatureRow,
  useBalance,
  PotStatusStore,
  potStatusSnapshot,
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
import { useBack, useCopy } from "../../ui/hooks"
import { createLiveRefresher } from "./liveRefresh"
import { resolveMemberLabels } from "./memberLabels"
import {
  claimSplitPayoutWeb,
  decodeSplitFragment,
  executeSplitPayout,
  fundSplitLinkWeb,
  knownSplitSignatures,
  reclaimSplitWeb,
  signSplitPayout,
  splitLinkStatus,
  splitMemberIndex,
  type PotSignatureDelivery,
} from "./splitLink"
import { rememberLink } from "./linkRecords"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { paylinkEscrowAddress } from "./potRoster"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { potDepositTally, potMemberStealthSecret } from "./potDeposits"
import { currentPotAddress, potAddressKey, rememberPotAddress } from "./potAddress"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { AddressText } from "../deposit/DepositAddressSheet"
import { BroadcastStatusRow } from "../broadcasts/BroadcastStatusRow"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

type Busy = "fund" | "sign" | "execute" | "claim" | "reclaim" | undefined

// Report contexts stay literal here: zkmoney-api exports only a static vocabulary.
const REPORT_CONTEXT: Record<Exclude<Busy, undefined>, string> = {
  fund: "paylink:split-fund",
  sign: "paylink:split-sign",
  execute: "paylink:split-execute",
  claim: "paylink:split-claim",
  reclaim: "paylink:split-reclaim",
}

/** Where the link renders: "app" = centered card inside the sidebar shell (/pots/pot),
 *  "link" = the shared /link#fragment surface in the onboarding card. Same logic, two hosts. */
type Host = "app" | "link"

/** Polling cadence while the tab is visible; store pushes and visibility changes refresh sooner. */
const LIVE_REFRESH_MS = 20_000

/** In-app pot route (/pots/pot#fragment) — the shell host around SplitLinkScreen. */
export function SplitPotScreen() {
  const fragment = useLocation().hash.replace(/^#/, "")
  return <SplitLinkScreen fragment={fragment} host="app" />
}

/** Split-link view, member-only: pot, add funds, payout signing/execution, reclaim. */
export function SplitLinkScreen({ fragment, host = "link" }: { fragment: string; host?: Host }) {
  const navigate = useNavigate()
  const back = useBack(host === "app" ? "/pots" : "/")
  const deps = usePaylinkDeps()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const { contacts } = useContactsDirectory()

  const params = useMemo<PaylinkParams | null>(() => {
    try {
      return decodeSplitFragment(fragment)
    } catch {
      return null
    }
  }, [fragment])
  // Peer-supplied and unauthenticated, so it names the screen but proves nothing.
  const title = sanitizePotName(params?.name) ?? "Pot"

  // Members only: a link someone else's URL happens to reach is not "yours" to index.
  useEffect(() => {
    if (!params || !deps) return
    if (splitMemberIndex(params, deps.account.getAddress()) < 0) return
    rememberLink(accountLocalStorage, {
      fragment,
      flavor: "split",
      role: "opened",
      detail: `${params.members?.length ?? 0} members`,
      name: sanitizePotName(params.name),
    })
  }, [fragment, params, deps])

  const [status, setStatus] = useState<SplitLinkStatus>()
  const [signatureRows, setSignatureRows] = useState<PotSignatureRow[]>([])
  const [loadError, setLoadError] = useState<string>()
  const [busy, setBusy] = useState<Busy>()
  const [fundAmount, setFundAmount] = useState("")
  const { walletBalance } = useBalance()
  // The member's deposit address for this pot: always one, renewed once funds reach it.
  const [depositAddress, setDepositAddress] = useState<{ address: string; ready: boolean }>()
  const deriving = useRef(false)
  const { copied, copy } = useCopy()
  const [payoutInputs, setPayoutInputs] = useState<string[]>()
  const [deliveries, setDeliveries] = useState<PotSignatureDelivery[]>()
  // This wallet's deposit records: the pot's deposits by address, attributed to members.
  const [depositRecords, setDepositRecords] = useState(() => getSipaDepositGateway().records())
  useEffect(() => getSipaDepositGateway().subscribe(setDepositRecords), [])

  // An open pot always shows an address of the member's: the stored one while nothing reached it,
  // else a fresh derivation, announced in the background.
  const memberIndex = deps && params ? splitMemberIndex(params, deps.account.getAddress()) : -1
  const open =
    !!status && !status.settled && BigInt(Math.floor(Date.now() / 1000)) <= status.expiresAt
  useEffect(() => {
    if (!deps || !params || memberIndex < 0 || !open || deriving.current) return
    let stale = false
    deriving.current = true
    void (async () => {
      try {
        const escrow = await paylinkEscrowAddress(fragment, params)
        const key = potAddressKey(getConfig().network, escrow.toString(), memberIndex)
        const stored = currentPotAddress(key, depositRecords)
        if (stored) {
          if (!stale)
            setDepositAddress((d) =>
              d?.address === stored ? d : { address: stored, ready: false },
            )
          return
        }
        const stealthSecret = potMemberStealthSecret(params.secret, deps.account.getAddress())
        const { address, published } = await getSipaDepositGateway().potDepositAddress(
          deps.wallet,
          deps.contractService,
          { escrow, stealthSecret, fragment, memberIndex },
        )
        await rememberPotAddress(key, address)
        if (!stale) setDepositAddress({ address, ready: false })
        void published
          .then(() =>
            setDepositAddress((d) => (d?.address === address ? { address, ready: true } : d)),
          )
          .catch((e) => showReportableError(e, "paylink:split-address"))
      } catch (e) {
        showReportableError(e, "paylink:split-address")
      } finally {
        deriving.current = false
      }
    })()
    return () => {
      stale = true
    }
  }, [deps, params, fragment, memberIndex, open, depositRecords])

  const refresh = useCallback(async () => {
    if (!deps || !params) return
    try {
      const [{ status }, known] = await Promise.all([
        splitLinkStatus(deps, fragment),
        knownSplitSignatures(fragment),
      ])
      setStatus(status)
      setSignatureRows(known.rows)
      setLoadError(undefined)
      // The bell diffs these reads; the screen's are the freshest.
      void paylinkEscrowAddress(fragment, params).then((escrow) =>
        PotStatusStore.get(webStorage).put(
          escrow.toString(),
          potStatusSnapshot({ fragment, name: sanitizePotName(params.name) }, status),
        ),
      )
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
          Pots aren't enabled in this build.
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
  // A pot reaches its members through their contact chat, so the only pre-auth state is a locked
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
      <Shell host={host} title={title} onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          {loadError ? `Couldn't load this link: ${loadError}` : "Loading…"}
        </span>
      </Shell>
    )
  }

  const members = params.members!
  const me = deps.account.getAddress().toString()
  const meIdx = splitMemberIndex(params, deps.account.getAddress())
  // Member-only: the link arrives through each member's chat, so a non-member holding the URL
  // gets a closed door, not a view of the pot.
  if (meIdx < 0) {
    return (
      <Shell host={host} title={title} onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This pot isn't shared with your wallet.
        </span>
      </Shell>
    )
  }
  const labels = resolveMemberLabels(params, contacts, me)
  const who = (idx: number) => labels[idx]?.label ?? `#${idx}`
  const nowSec = BigInt(Math.floor(Date.now() / 1000))
  const expired = !status.settled && nowSec > status.expiresAt
  const fmt = (v: bigint) => `$${formatUnits(v, decimals)}`
  const creatorOnly = status.mode === "creator-only"
  const isCreator = meIdx === 0

  const contributedBy = (idx: number) =>
    status.contributions.filter((c) => c.memberIndex === idx).reduce((acc, c) => acc + c.amount, 0n)
  const myContrib = contributedBy(meIdx)
  // Money the escrow holds beyond its slots: deposits by address, attributed per member by this
  // wallet, plus anything it cannot match (a plain transfer, an address it has not synced yet).
  const outside = status.held > status.potTotal ? status.held - status.potTotal : 0n
  const tally = potDepositTally(depositRecords, fragment, members.length, decimals)
  const byAddress = (idx: number) => tally.byMember[idx] ?? 0n
  const matched = tally.byMember.reduce((a, b) => a + b, 0n)
  const unmatched = outside > matched ? outside - matched : 0n
  // A payout before expiry takes the whole escrow; after the slot payout, or after expiry, only
  // the outside money is payable, and slotless.
  const slotless = status.settled || expired
  const payable = slotless ? outside : status.held
  const defaultShare = (i: number) =>
    (slotless ? 0n : contributedBy(i)) + byAddress(i) + (i === 0 ? unmatched : 0n)

  // Signatures are what this device knows (its own + those gossiped to it). Group by proposal;
  // the most-signed proposal seeds the editor unless the user has typed.
  const byProposal = new Map<string, PotSignatureRow[]>()
  for (const row of signatureRows) {
    const list = byProposal.get(row.proposalHash) ?? []
    list.push(row)
    byProposal.set(row.proposalHash, list)
  }
  const leading = [...byProposal.values()].sort((a, b) => b.length - a.length)[0]
  const inputs =
    payoutInputs ??
    (leading && leading[0]!.amountsAtomic.length === members.length
      ? leading[0]!.amountsAtomic.map((a) => formatUnits(BigInt(a), decimals))
      : members.map((_, i) => (payable > 0n ? formatUnits(defaultShare(i), decimals) : "0")))
  const parsedAmounts = inputs.map((v) => {
    try {
      return parseEscrowAmount(v || "0", decimals).atomic
    } catch {
      return undefined
    }
  })
  const amountsValid = parsedAmounts.every((a) => a !== undefined)
  const payoutSum = amountsValid ? parsedAmounts.reduce((a, b) => a! + b!, 0n)! : undefined
  const remainder = payoutSum !== undefined ? payable - payoutSum : undefined
  const sumsMatch = payoutSum !== undefined && payoutSum === payable
  const proposalHash =
    amountsValid && sumsMatch ? computeSplitProposalHash(parsedAmounts as bigint[]) : undefined
  const signatures = proposalHash ? byProposal.get(proposalHash) ?? [] : []
  const iSigned = signatures.some((s) => s.memberIndex === meIdx)
  const enough = creatorOnly
    ? signatures.some((s) => s.memberIndex === 0)
    : signatures.length >= status.threshold
  const toDistribute = (): PotMemberSignature[] =>
    signatures.map((s) => ({ memberIndex: s.memberIndex, signature: s.signature }))

  const run = async (kind: Exclude<Busy, undefined>, fn: () => Promise<unknown>) => {
    setBusy(kind)
    try {
      await fn()
      await refresh()
    } catch (e) {
      showReportableError(e, REPORT_CONTEXT[kind])
    } finally {
      setBusy(undefined)
    }
  }

  // Signing that completes the threshold pays out in the same step: the escrow is the sender of
  // every share, so the executor's one authorization is all a payout needs.
  const sign = () =>
    run("sign", async () => {
      const result = await signSplitPayout(deps, fragment, parsedAmounts as bigint[])
      setDeliveries(result.deliveries)
      const withMine: PotMemberSignature[] = [
        ...toDistribute().filter((s) => s.memberIndex !== meIdx),
        { memberIndex: meIdx, signature: result.signature },
      ]
      if (withMine.length >= status.threshold) {
        setBusy("execute")
        await executeSplitPayout(deps, fragment, parsedAmounts as bigint[], withMine, { slotless })
      }
    })
  const execute = (sigs: PotMemberSignature[]) =>
    run("execute", () =>
      executeSplitPayout(deps, fragment, parsedAmounts as bigint[], sigs, { slotless }),
    )
  // Creator-only: one step. The creator's own signature is enough, so sign locally and execute.
  const signAndExecute = () =>
    run("execute", async () => {
      const { signature } = await signSplitPayout(deps, fragment, parsedAmounts as bigint[])
      await executeSplitPayout(
        deps,
        fragment,
        parsedAmounts as bigint[],
        [{ memberIndex: 0, signature }],
        { slotless },
      )
    })

  const myPending = status.pendingPayouts.find((p) => p.memberIndex === meIdx)

  const byAddressCard = outside > 0n && (
    <Card radius={16} padding={16} style={{ marginTop: 12 }}>
      <div className="ww-pot-label">
        <span className="zkm-field__label">Received by address</span>
      </div>
      {members.map((_, i) =>
        byAddress(i) > 0n ? (
          <Row key={i} label={who(i)} value={fmt(byAddress(i))} tone="green" />
        ) : null,
      )}
      {unmatched > 0n && <Row label="Not matched to a member" value={fmt(unmatched)} />}
      {slotless && (
        <span className="ww-pot-hint" style={{ display: "block", marginTop: 4 }}>
          {creatorOnly && !isCreator
            ? `${who(0)} pays it out.`
            : "Pays out through the editor below, on its own."}
        </span>
      )}
    </Card>
  )

  const payoutEditor = (
    <Card radius={16} padding={16} style={{ marginTop: 12 }}>
      <div className="ww-pot-label">
        <span className="zkm-field__label">Payout</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {members.map((_, i) => (
          <div key={i} className="ww-pot-row">
            <span className="ww-pot-row__who">{who(i)}</span>
            <div className="ww-pot-row__field">
              <TextField
                placeholder="0.00"
                inputMode="decimal"
                value={inputs[i]!}
                onChange={(v: string) => setPayoutInputs(inputs.map((p, j) => (j === i ? v : p)))}
              />
            </div>
            {remainder !== undefined && remainder > 0n && parsedAmounts[i] !== undefined && (
              <button
                type="button"
                className="zkm-btn-reset ww-pot-row__action"
                title="Give this member what is left to assign"
                onClick={() =>
                  setPayoutInputs(
                    inputs.map((p, j) =>
                      j === i ? formatUnits(parsedAmounts[i]! + remainder, decimals) : p,
                    ),
                  )
                }
              >
                Rest
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="ww-pot-row" style={{ marginTop: 12 }}>
        <span className="ww-pot-row__who ww-pot-muted">Total</span>
        <span className="ww-pot-row__status" data-tone={sumsMatch ? "green" : undefined}>
          {payoutSum !== undefined ? fmt(payoutSum) : "…"} of {fmt(payable)}
        </span>
      </div>
      {remainder !== undefined && remainder !== 0n && (
        <div className="ww-pot-row">
          <span className="ww-pot-row__who ww-pot-muted">
            {remainder > 0n ? "Left to assign" : "Over the pot"}
          </span>
          <span className="ww-pot-row__status" data-tone={remainder < 0n ? "pink" : undefined}>
            {fmt(remainder < 0n ? -remainder : remainder)}
          </span>
        </div>
      )}
      <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
        Amounts must equal what the pot holds. If that changes, everyone signs again.
      </span>

      {creatorOnly ? (
        <div style={{ marginTop: 12 }}>
          <PrimaryGradientButton
            title={busy === "execute" ? "Paying out…" : `Pay out ${fmt(payable)}`}
            isDisabled={!!busy || !sumsMatch}
            onClick={() => void signAndExecute()}
          />
        </div>
      ) : (
        <>
          {proposalHash && (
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
                isDisabled={!!busy || !sumsMatch}
                onClick={() => void sign()}
              />
            )}
            {iSigned && !enough && (
              <PrimaryGradientButton
                title="Signed. Waiting for others"
                buttonStyle="dark"
                isDisabled
              />
            )}
            {enough && (
              <PrimaryGradientButton
                title={busy === "execute" ? "Paying out…" : `Pay out ${fmt(payable)}`}
                isDisabled={!!busy}
                onClick={() => void execute(toDistribute())}
              />
            )}
          </div>
        </>
      )}
    </Card>
  )
  const payoutRule = creatorOnly
    ? `${isCreator ? "You decide" : `${who(0)} decides`} the payout`
    : `${status.threshold} of ${status.memberCount} signatures to pay out`

  return (
    <Shell
      host={host}
      title={title}
      subtitle={status.settled ? "paid out" : expired ? "expired" : payoutRule}
      onBack={back}
    >
      {status.settled ? (
        <>
          <div className="ww-pot-hero">
            <DoubleCheckIcon size={40} />
            <span className="ww-pot-hero__amount" style={{ fontSize: 24 }}>
              Paid out
            </span>
            <span className="ww-pot-hero__sub">A pot pays out once. This one is closed.</span>
          </div>
          {byAddressCard}
          {payable > 0n && (!creatorOnly || isCreator) && payoutEditor}
          {status.pendingPayouts.length > 0 && (
            <Card radius={16} padding={16}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">Unclaimed shares</span>
              </div>
              {status.pendingPayouts.map((p) => (
                <Row
                  key={p.memberIndex}
                  label={who(p.memberIndex)}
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
              Expired
            </span>
            <span className="ww-pot-hero__sub">
              No payout happened. Each member takes back what they put in.
            </span>
          </div>
          <Card radius={16} padding={16}>
            {members.map((_, i) => (
              <Row
                key={i}
                label={who(i)}
                value={contributedBy(i) > 0n ? `${fmt(contributedBy(i))} to reclaim` : "nothing in"}
                tone={contributedBy(i) > 0n ? "green" : undefined}
              />
            ))}
          </Card>
          {byAddressCard}
          {payable > 0n && (!creatorOnly || isCreator) && payoutEditor}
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
            <span className="ww-pot-hero__amount">{fmt(status.held)}</span>
            <span className="ww-pot-hero__sub">
              {status.contributions.length} contribution
              {status.contributions.length === 1 ? "" : "s"} · {payoutRule}
            </span>
          </div>

          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Members</span>
            </div>
            {members.map((_, i) => (
              <Row
                key={i}
                label={i === 0 ? `${who(i)} · Creator` : who(i)}
                value={
                  contributedBy(i) + byAddress(i) > 0n
                    ? `in ${fmt(contributedBy(i) + byAddress(i))}` +
                      (tally.inFlight[i] ? ` · ${fmt(tally.inFlight[i]!)} on the way` : "")
                    : tally.inFlight[i]
                    ? `${fmt(tally.inFlight[i]!)} on the way`
                    : "nothing yet"
                }
                tone={contributedBy(i) + byAddress(i) > 0n ? "green" : undefined}
              />
            ))}
          </Card>

          {byAddressCard}

          <Card radius={16} padding={16} style={{ marginTop: 12 }}>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Add from your balance</span>
            </div>
            <span className="ww-pay__available">
              Available: <b>${walletBalance}</b>
            </span>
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

          <Card radius={16} padding={16} style={{ marginTop: 12 }}>
            <div className="ww-pot-label">
              <span className="zkm-field__label">Add from an Ethereum wallet</span>
            </div>
            {depositAddress ? (
              <button
                type="button"
                className="zkm-btn-reset ww-pot-address"
                title={depositAddress.address}
                aria-label={copied ? "Address copied" : "Copy address"}
                onClick={() => void copy(depositAddress.address)}
              >
                <AddressText address={depositAddress.address} />
              </button>
            ) : (
              <span className="ww-pot-hint">Deriving your address…</span>
            )}
            {depositAddress && !depositAddress.ready && (
              <BroadcastStatusRow address={depositAddress.address} />
            )}
            <span className="ww-pot-hint">
              {copied
                ? "Copied."
                : "Send to this address from any Ethereum wallet. It counts as yours, and a new one appears once it arrives."}
            </span>
          </Card>

          {payable > 0n && creatorOnly && !isCreator && (
            <Card radius={16} padding={16} style={{ marginTop: 12 }}>
              <div className="ww-pot-label">
                <span className="zkm-field__label">Payout</span>
              </div>
              <span className="ww-pot-hint">
                {who(0)} decides the payout. Your share lands here when it happens.
              </span>
            </Card>
          )}

          {payable > 0n && (!creatorOnly || isCreator) && payoutEditor}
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
