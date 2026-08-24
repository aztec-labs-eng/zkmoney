import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  getActiveNetworkId,
  resolveAssetConstants,
  RequestStorage,
  useBalance,
  useContactsDirectory,
  type RequestStatus,
} from "@obsidion/front-core"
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
import { getRequestBroadcaster, getXmtpSenderAddress } from "../../platform/xmtp/xmtpLifecycle"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { resolveXmtpAddress } from "../contacts/requestActions"
import type { CreateStage, PaymentLink } from "./types"
import { hasPendingDeposits } from "./sponsoredPaylink"
import { rememberLink } from "./linkRecords"
import { createSplitLink } from "./splitLink"
import {
  clearPotDraft,
  loadPotDraft,
  newPotDraftId,
  potInviteRequestId,
  potMemberContactOptions,
  savePotDraft,
  type PotDraft,
  type PotDraftMember,
} from "./potDraft"
import { sendPotInvites, sharePotWithMembers, type PotShareOutcome } from "./splitShare"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { useBack, useCopy } from "../../ui/hooks"
import { usd } from "../../ui/format"
import { StageProgress } from "../../ui/StageProgress"

type Phase = "details" | "waiting" | "confirm" | "proving" | "success"

const STAGES: { key: CreateStage; label: string }[] = [
  { key: "building", label: "Building the pot" },
  { key: "proving", label: "Proving. This can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const MAX_MEMBERS = 10
const EXPIRY_DAYS = 7

/** XMTP deps for the invite/share legs, or null while the wallet identity isn't ready. */
function potXmtpDeps(tokenAddress: string | undefined) {
  const requesterTag = loadWalletIdentity()?.handle
  const networkId = getActiveNetworkId()
  if (!requesterTag || !tokenAddress || !networkId) return null
  const asset = resolveAssetConstants(getConfig().network).DAI
  return {
    broadcaster: getRequestBroadcaster(),
    resolveXmtpAddress,
    requesterTag,
    networkId,
    token: { address: tokenAddress, symbol: asset.symbol, decimals: asset.decimals },
  }
}

/**
 * Create a shared pot. The pot deploys only after everyone joins: pick members from contacts,
 * each gets an XMTP invitation, the draft stays editable while invites are pending, and the
 * deploy unlocks when every member has accepted. Members then receive the pot in their chat.
 */
export function NewSplitLinkScreen() {
  const navigate = useNavigate()
  const back = useBack("/links")
  const deps = usePaylinkDeps()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [draft, setDraft] = useState<PotDraft | null>(() => loadPotDraft(localStorage))
  const [phase, setPhase] = useState<Phase>(draft ? "waiting" : "details")
  const [selected, setSelected] = useState<PotDraftMember[]>(draft?.members ?? [])
  const [threshold, setThreshold] = useState(draft?.threshold ?? 2)
  const [seedAmount, setSeedAmount] = useState(draft?.seedAmount ?? "")
  const [joinStatuses, setJoinStatuses] = useState<Record<string, RequestStatus>>({})
  const [stage, setStage] = useState<CreateStage>()
  const [link, setLink] = useState<PaymentLink>()
  const [shareOutcomes, setShareOutcomes] = useState<PotShareOutcome[]>()
  // tag → delivered, from the last invite announce per member. False renders "Not delivered" +
  // Resend — without it a skipped/failed XMTP send is indistinguishable from a delivered one.
  const [inviteOutcomes, setInviteOutcomes] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const { copied, copy } = useCopy()
  const { contacts } = useContactsDirectory()

  const creator = deps?.account.getAddress()
  const creatorAddress = creator?.toString()
  const contactOptions = useMemo(() => {
    const taken = new Set(selected.map((o) => o.address))
    return potMemberContactOptions(contacts).filter(
      (o) => !taken.has(o.address) && o.address !== creatorAddress,
    )
  }, [contacts, selected, creatorAddress])

  // Per-member join state = the outgoing invite rows, flipped by accept/decline over XMTP.
  const refreshJoins = useCallback(async () => {
    if (!draft) return
    const rows = await RequestStorage.get()
      .list()
      .catch(() => [])
    const statuses: Record<string, RequestStatus> = {}
    for (const m of draft.members) {
      const row = rows.find((r) => r.id === potInviteRequestId(draft.draftId, m.tag))
      if (row) statuses[m.tag] = row.status
    }
    setJoinStatuses(statuses)
  }, [draft])

  useEffect(() => {
    void refreshJoins()
    return RequestStorage.get().subscribe(() => void refreshJoins())
  }, [refreshJoins])

  const memberCount = selected.length + 1
  const clampedThreshold = Math.min(threshold, memberCount)
  const seedParsed = Number.parseFloat(seedAmount)
  const validSeed = seedAmount.trim() === "" || (Number.isFinite(seedParsed) && seedParsed > 0)
  // Parked deposits are claimed lazily by the seed spend itself, so the gate stands down for them.
  const overspent =
    assetsLoaded &&
    seedAmount.trim() !== "" &&
    seedParsed > (walletAsset?.balance ?? 0) &&
    !hasPendingDeposits()
  const allJoined =
    !!draft &&
    draft.members.length > 0 &&
    draft.members.every((m) => joinStatuses[m.tag] === "accepted")
  const ready = !!deps

  const persistDraft = (next: PotDraft) => {
    savePotDraft(localStorage, next)
    setDraft(next)
  }

  const sendInvites = async () => {
    if (!creator || selected.length === 0) return
    const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
    if (!xmtp) {
      showReportableError(new Error("wallet identity not ready"), "paylink:pot-invite")
      return
    }
    // Receivers drop any message whose sender doesn't own the claimed tag's published binding, so
    // a stale client (identity changed since it was built) means every invite silently vanishes.
    // Catch it here instead: same registry read the receiver's gate does, against our live client.
    const senderAddress = getXmtpSenderAddress()
    if (senderAddress) {
      const published = await resolveXmtpAddress(xmtp.requesterTag).catch(() => null)
      if (published && published.toLowerCase() !== senderAddress.toLowerCase()) {
        showReportableError(
          new Error(
            `messaging identity out of sync — sends go out as ${senderAddress} but @${xmtp.requesterTag} is bound to ${published}; reload the wallet`,
          ),
          "paylink:pot-invite",
        )
        return
      }
    }
    setBusy(true)
    const next: PotDraft = {
      draftId: newPotDraftId(),
      members: selected,
      threshold: clampedThreshold,
      seedAmount,
      createdAt: Date.now(),
    }
    persistDraft(next)
    const outcomes = await sendPotInvites(next.draftId, next.members, next.members.length + 1, {
      ...xmtp,
      store: RequestStorage.get(),
    })
    setInviteOutcomes(Object.fromEntries(outcomes.map((o) => [o.tag, o.delivered])))
    setBusy(false)
    setPhase("waiting")
  }

  /** Re-announce one member's invite (the row already exists; delivery is the point). */
  const resendInvite = async (member: PotDraftMember) => {
    if (!draft) return
    const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
    if (!xmtp) return
    const [outcome] = await sendPotInvites(draft.draftId, [member], draft.members.length + 1, {
      ...xmtp,
      store: RequestStorage.get(),
    })
    if (outcome) setInviteOutcomes((prev) => ({ ...prev, [outcome.tag]: outcome.delivered }))
  }

  const inviteMore = async (member: PotDraftMember) => {
    if (!draft) return
    const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
    const next = { ...draft, members: [...draft.members, member] }
    persistDraft(next)
    setSelected(next.members)
    if (xmtp) {
      const [outcome] = await sendPotInvites(next.draftId, [member], next.members.length + 1, {
        ...xmtp,
        store: RequestStorage.get(),
      })
      if (outcome) setInviteOutcomes((prev) => ({ ...prev, [outcome.tag]: outcome.delivered }))
    }
  }

  const removeMember = async (member: PotDraftMember) => {
    if (!draft) return
    const next = { ...draft, members: draft.members.filter((m) => m.tag !== member.tag) }
    persistDraft(next)
    setSelected(next.members)
    // Their pending invite row is dead weight now; a late accept lands "no-matching-request".
    await RequestStorage.get()
      .applyStatus(potInviteRequestId(draft.draftId, member.tag), "cancelled")
      .catch(() => {})
  }

  const discardDraft = async () => {
    if (draft) {
      await Promise.all(
        draft.members.map((m) =>
          RequestStorage.get()
            .applyStatus(potInviteRequestId(draft.draftId, m.tag), "cancelled")
            .catch(() => {}),
        ),
      )
    }
    clearPotDraft(localStorage)
    setDraft(null)
    setSelected([])
    setThreshold(2)
    setSeedAmount("")
    setPhase("details")
  }

  const create = async () => {
    if (!draft || !creator) return
    setPhase("proving")
    try {
      const members = [
        creator,
        ...draft.members.map((m) => AztecAddress.fromStringUnsafe(m.address)),
      ]
      const created = await createSplitLink(
        deps!,
        members,
        Math.min(draft.threshold, members.length),
        EXPIRY_DAYS,
        draft.seedAmount.trim() === "" ? undefined : draft.seedAmount,
        setStage,
      )
      setLink(created)
      rememberLink(localStorage, {
        fragment: created.fragment,
        flavor: "split",
        role: "created",
        detail: `${members.length} members`,
      })
      clearPotDraft(localStorage)
      setPhase("success")
      // Delivery is best-effort and never blocks the success pane; the copyable link is the
      // fallback for any member the announce couldn't reach.
      const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
      if (xmtp) {
        void sharePotWithMembers(draft.members, created.url, members.length, xmtp).then(
          setShareOutcomes,
        )
      } else {
        setShareOutcomes(draft.members.map((m) => ({ ...m, delivered: false })))
      }
    } catch (e) {
      showReportableError(e, "paylink:split-create")
      fireEvent("action_failed", { action: "paylink:split-create", code: failureCode(e) })
      setPhase("waiting")
    }
  }

  if (!getConfig().splitLinksEnabled) {
    return (
      <div className="ww-flow">
        <ScreenNavBar title="Shared pot" leadingIcon="back" onLeading={back} />
        <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 24 }}>
          Shared pots aren't enabled in this build.
        </div>
      </div>
    )
  }

  const joinLabel = (tag: string): string => {
    const status = joinStatuses[tag]
    if (status === "accepted") return "Joined ✓"
    if (status === "declined") return "Declined"
    return "Invited…"
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="New shared pot"
        leadingIcon={phase === "success" ? "close" : "back"}
        onLeading={() => {
          if (phase === "confirm") setPhase("waiting")
          else back()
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
                You plus contacts you pick. Each gets an invite. The pot is created when everyone
                joins.
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={memberRowStyle}>
                  <span style={{ fontSize: 14 }}>You</span>
                </div>
                {selected.map((o) => (
                  <div key={o.address} style={memberRowStyle}>
                    <span style={{ fontSize: 14 }}>
                      {o.name} <span style={{ color: "var(--text-secondary)" }}>@{o.tag}</span>
                    </span>
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-pressable"
                      aria-label={`Remove ${o.name}`}
                      style={{ color: "var(--text-secondary)", fontSize: 14, padding: 4 }}
                      onClick={() =>
                        setSelected((prev) => prev.filter((p) => p.address !== o.address))
                      }
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
              {contactOptions.length > 0 && memberCount < MAX_MEMBERS ? (
                <select
                  aria-label="Add member from contacts"
                  value=""
                  style={contactSelectStyle}
                  onChange={(e) => {
                    const option = contactOptions.find((c) => c.address === e.target.value)
                    if (option) setSelected((prev) => [...prev, option])
                  }}
                >
                  <option value="">Add from contacts…</option>
                  {contactOptions.map((c) => (
                    <option key={c.address} value={c.address}>
                      {c.name} (@{c.tag})
                    </option>
                  ))}
                </select>
              ) : (
                contactOptions.length === 0 &&
                selected.length === 0 && (
                  <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 12 }}>
                    Members come from your contacts. Add them under Contacts first.
                  </div>
                )
              )}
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
                    Members who must sign the payout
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
                  <span
                    style={{ fontSize: 16, fontWeight: 600, minWidth: 56, textAlign: "center" }}
                  >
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
                  ? `Not enough funds. Balance $${walletBalance}`
                  : seedAmount.trim() !== "" && !validSeed
                  ? "Enter a valid amount"
                  : undefined
              }
            />
            <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>
              Invites go out in chat. The pot is created only after everyone joins.
            </div>
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={busy ? "Sending invites…" : "Send invites"}
              isDisabled={selected.length === 0 || !validSeed || overspent || busy || !ready}
              onClick={() => void sendInvites()}
            />
          </div>
        </>
      )}

      {phase === "waiting" && draft && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ fontSize: 22, fontWeight: 700 }}>Waiting for members</div>
            <div style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 8 }}>
              The pot is created when everyone joins. You can still edit it.
            </div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={memberRowStyle}>
                <span style={{ fontSize: 14 }}>You</span>
                <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>Creator</span>
              </div>
              {draft.members.map((m) => (
                <div key={m.tag} style={memberRowStyle}>
                  <span style={{ fontSize: 14 }}>
                    {m.name} <span style={{ color: "var(--text-secondary)" }}>@{m.tag}</span>
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {inviteOutcomes[m.tag] === false && joinStatuses[m.tag] !== "accepted" ? (
                      <>
                        <span style={{ color: "var(--accent-red, #ff6b6b)", fontSize: 13 }}>
                          Not delivered
                        </span>
                        <button
                          type="button"
                          className="zkm-btn-reset zkm-pressable"
                          style={{ color: "var(--text-primary)", fontSize: 13, padding: 4 }}
                          onClick={() => void resendInvite(m)}
                        >
                          Resend
                        </button>
                      </>
                    ) : (
                      <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>
                        {joinLabel(m.tag)}
                      </span>
                    )}
                    <button
                      type="button"
                      className="zkm-btn-reset zkm-pressable"
                      aria-label={`Remove ${m.name}`}
                      style={{ color: "var(--text-secondary)", fontSize: 14, padding: 4 }}
                      onClick={() => void removeMember(m)}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              ))}
            </div>
            {contactOptions.length > 0 && draft.members.length + 1 < MAX_MEMBERS && (
              <select
                aria-label="Invite another contact"
                value=""
                style={contactSelectStyle}
                onChange={(e) => {
                  const option = contactOptions.find((c) => c.address === e.target.value)
                  if (option) void inviteMore(option)
                }}
              >
                <option value="">Invite another contact…</option>
                {contactOptions.map((c) => (
                  <option key={c.address} value={c.address}>
                    {c.name} (@{c.tag})
                  </option>
                ))}
              </select>
            )}
          </Card>
          <Card radius={16} padding={16} style={{ marginTop: 12 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 600 }}>Signatures to pay out</div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button
                  type="button"
                  className="zkm-btn-reset"
                  style={stepBtnStyle}
                  onClick={() => {
                    const t = Math.max(1, draft.threshold - 1)
                    persistDraft({ ...draft, threshold: t })
                    setThreshold(t)
                  }}
                >
                  −
                </button>
                <span style={{ fontSize: 16, fontWeight: 600, minWidth: 56, textAlign: "center" }}>
                  {Math.min(draft.threshold, draft.members.length + 1)} of{" "}
                  {draft.members.length + 1}
                </span>
                <button
                  type="button"
                  className="zkm-btn-reset"
                  style={stepBtnStyle}
                  onClick={() => {
                    const t = Math.min(draft.members.length + 1, draft.threshold + 1)
                    persistDraft({ ...draft, threshold: t })
                    setThreshold(t)
                  }}
                >
                  +
                </button>
              </div>
            </div>
          </Card>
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
              title={allJoined ? "Create the pot" : "Waiting for everyone to join…"}
              isDisabled={!allJoined || !ready}
              onClick={() => setPhase("confirm")}
            />
            <PrimaryGradientButton
              title="Discard draft"
              buttonStyle="dark"
              onClick={() => void discardDraft()}
            />
          </div>
        </>
      )}

      {phase === "confirm" && draft && (
        <>
          <div style={{ textAlign: "center", padding: "28px 0 8px" }}>
            <div style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 6 }}>
              {draft.seedAmount.trim() !== "" ? "Your first contribution" : "Starting an empty pot"}
            </div>
            <div style={{ fontSize: 40, fontWeight: 700 }}>
              {draft.seedAmount.trim() !== "" ? usd(Number.parseFloat(draft.seedAmount)) : "$0.00"}
            </div>
          </div>
          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow
              label="Members"
              value={`You + ${draft.members.map((o) => o.name).join(", ")}`}
            />
            <ConfirmationSheetDetailRow
              label="Signatures to pay out"
              value={`${Math.min(draft.threshold, draft.members.length + 1)} of ${
                draft.members.length + 1
              }`}
            />
            <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
            <ConfirmationSheetDetailRow label="Expires" value={`${EXPIRY_DAYS} days`} />
            <ConfirmationSheetDetailRow label="Network fee" value="Paid from your balance" />
          </Card>
          <Card radius={16} padding={16} style={{ marginTop: 12 }}>
            <div style={{ fontSize: 13, lineHeight: 1.45 }}>
              Everyone joined. Creating sends the pot to each member's chat. Members add funds any
              time. One payout, when enough members sign the same amounts.
            </div>
          </Card>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={
                ready
                  ? draft.seedAmount.trim() !== ""
                    ? `Create & add ${usd(Number.parseFloat(draft.seedAmount))}`
                    : "Create shared pot"
                  : "Connecting…"
              }
              isDisabled={!ready}
              onClick={() => void create()}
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
              Shared pot created
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              {Number(link.amount) > 0
                ? `Your $${link.amount} started the pot. `
                : "The pot is ready. "}
              It's on its way to each member's chat.
            </div>
          </div>
          <Card radius={16} padding={16}>
            {(shareOutcomes ?? selected.map((o) => ({ ...o, delivered: undefined }))).map((o) => (
              <div
                key={o.tag}
                style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}
              >
                <span style={{ fontSize: 14 }}>
                  {o.name} <span style={{ color: "var(--text-secondary)" }}>@{o.tag}</span>
                </span>
                <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>
                  {o.delivered === undefined
                    ? "Sending…"
                    : o.delivered
                    ? "Sent ✓"
                    : "Not delivered"}
                </span>
              </div>
            ))}
          </Card>
          {shareOutcomes?.some((o) => !o.delivered) && (
            <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 8 }}>
              Some members couldn't be reached. Send them the link below.
            </div>
          )}
          <div style={{ marginTop: 12 }}>
            <CopyableLinkRow url={link.url} copied={copied} onCopy={() => copy(link.url)} />
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title="View pot"
              onClick={() => navigate(`/link#${link.fragment}`, { replace: true })}
            />
          </div>
        </>
      )}
    </div>
  )
}

const memberRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "10px 12px",
  borderRadius: 12,
  background: "rgba(255,255,255,0.06)",
  boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08)",
}

const contactSelectStyle: React.CSSProperties = {
  marginTop: 12,
  width: "100%",
  padding: "10px 12px",
  borderRadius: 12,
  background: "rgba(255,255,255,0.06)",
  boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.08)",
  color: "var(--text-secondary)",
  fontSize: 13,
  border: "none",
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
