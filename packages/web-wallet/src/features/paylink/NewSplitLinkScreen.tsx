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
  ConfirmationSheetDetailRow,
  CopyableLinkRow,
  DoubleCheckIcon,
  Icon,
  PrimaryGradientButton,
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
import { LinksScreen } from "../../ui/screens/LinksScreen"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { StageProgress } from "../../ui/StageProgress"
import { useBack, useCopy } from "../../ui/hooks"
import { usd } from "../../ui/format"

type Phase = "details" | "waiting" | "confirm" | "proving" | "success"

const STAGES: { key: CreateStage; label: string }[] = [
  { key: "building", label: "Building the pot" },
  { key: "proving", label: "Proving. This can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const PHASE_SUBTITLES: Record<Exclude<Phase, "success">, string> = {
  details: "Pick members from your contacts",
  waiting: "The pot is created when everyone joins",
  confirm: "Review and create",
  proving: "Creating the pot",
}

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
 * Create a shared pot as a modal over the Links page. The pot deploys only after everyone joins:
 * pick members from contacts, each gets an XMTP invitation, the draft stays editable while
 * invites are pending, and the deploy unlocks when every member has accepted. Members then
 * receive the pot in their chat.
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

  const joinLabel = (tag: string): string => {
    const status = joinStatuses[tag]
    if (status === "accepted") return "Joined ✓"
    if (status === "declined") return "Declined"
    return "Invited…"
  }

  const potAvatar = (
    <span className="ww-send-option__icon">
      <Icon name="person" size={24} color="#fff" />
    </span>
  )

  const contactSelect = (
    label: string,
    placeholder: string,
    onPick: (option: PotDraftMember) => void,
  ) => (
    <span className="zkm-field__box ww-select">
      <select
        aria-label={label}
        value=""
        onChange={(e) => {
          const option = contactOptions.find((c) => c.address === e.target.value)
          if (option) onPick(option)
        }}
      >
        <option value="">{placeholder}</option>
        {contactOptions.map((c) => (
          <option key={c.address} value={c.address}>
            {c.name} (@{c.tag})
          </option>
        ))}
      </select>
      <Icon name="chevron-down" size={16} color="var(--text-primary)" />
    </span>
  )

  const thresholdStepper = (value: number, of: number, onDec: () => void, onInc: () => void) => (
    <div className="ww-pay__summary">
      <div className="ww-pot-row">
        <span className="ww-pot-row__who">Signatures to pay out</span>
        <span className="ww-pot-step">
          <button
            type="button"
            className="zkm-btn-reset ww-pot-step__btn"
            aria-label="Fewer signatures"
            onClick={onDec}
          >
            <Icon name="minus" size={14} color="var(--text-primary)" />
          </button>
          <b>
            {value} of {of}
          </b>
          <button
            type="button"
            className="zkm-btn-reset ww-pot-step__btn"
            aria-label="More signatures"
            onClick={onInc}
          >
            <Icon name="plus" size={14} color="var(--text-primary)" />
          </button>
        </span>
      </div>
      <span className="ww-pot-hint">Members who must sign the payout</span>
    </div>
  )

  const removeButton = (name: string, onClick: () => void) => (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-pot-row__action"
      aria-label={`Remove ${name}`}
      onClick={onClick}
    >
      <Icon name="x" size={12} color="var(--text-secondary)" />
    </button>
  )

  return (
    <>
      <LinksScreen />
      <div className="ww-modal-overlay">
        <div className="ww-modal ww-pay" onClick={(e) => e.stopPropagation()}>
          {!getConfig().splitLinksEnabled ? (
            <>
              <PayModalChrome title="Shared pot" subtitle="" onClose={back} avatar={potAvatar} />
              <span className="ww-pot-hint">Shared pots aren't enabled in this build.</span>
            </>
          ) : phase === "success" && link ? (
            <>
              <PayModalChrome
                title="Shared pot created"
                subtitle={
                  Number(link.amount) > 0
                    ? `Your $${link.amount} started the pot. It's on its way to each member's chat.`
                    : "The pot is on its way to each member's chat."
                }
                onClose={back}
                avatar={<DoubleCheckIcon size={40} />}
              />
              <div className="ww-pay__form">
                <div className="ww-pay__summary">
                  {(shareOutcomes ?? selected.map((o) => ({ ...o, delivered: undefined }))).map(
                    (o) => (
                      <div key={o.tag} className="ww-pot-row">
                        <span className="ww-pot-row__who">
                          {o.name} <span className="ww-pot-muted">@{o.tag}</span>
                        </span>
                        <span className="ww-pot-row__status">
                          {o.delivered === undefined
                            ? "Sending…"
                            : o.delivered
                            ? "Sent ✓"
                            : "Not delivered"}
                        </span>
                      </div>
                    ),
                  )}
                </div>
                {shareOutcomes?.some((o) => !o.delivered) && (
                  <span className="ww-pot-hint">
                    Some members couldn't be reached. Send them the link below.
                  </span>
                )}
                <CopyableLinkRow url={link.url} copied={copied} onCopy={() => copy(link.url)} />
                <PrimaryGradientButton
                  title="View pot"
                  onClick={() => navigate(`/links/pot#${link.fragment}`, { replace: true })}
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title="New shared pot"
                subtitle={PHASE_SUBTITLES[phase as Exclude<Phase, "success">]}
                onClose={back}
                avatar={potAvatar}
              />

              {phase === "details" && (
                <div className="ww-pay__form">
                  <div>
                    <div className="ww-pot-label">
                      <span className="zkm-field__label">Members</span>
                      <span className="ww-pot-label__count">
                        {memberCount} of {MAX_MEMBERS}
                      </span>
                    </div>
                    <div className="ww-pay__summary">
                      <span className="ww-pot-hint">
                        You plus contacts you pick. Each gets an invite.
                      </span>
                      <div className="ww-pot-row">
                        <span className="ww-pot-row__who">You</span>
                        <span className="ww-pot-row__status">Creator</span>
                      </div>
                      {selected.map((o) => (
                        <div key={o.address} className="ww-pot-row">
                          <span className="ww-pot-row__who">
                            {o.name} <span className="ww-pot-muted">@{o.tag}</span>
                          </span>
                          {removeButton(o.name, () =>
                            setSelected((prev) => prev.filter((p) => p.address !== o.address)),
                          )}
                        </div>
                      ))}
                      {contactOptions.length > 0 && memberCount < MAX_MEMBERS
                        ? contactSelect("Add member from contacts", "Add from contacts…", (o) =>
                            setSelected((prev) => [...prev, o]),
                          )
                        : contactOptions.length === 0 &&
                          selected.length === 0 && (
                            <span className="ww-pot-hint">
                              Members come from your contacts. Add them under Contacts first.
                            </span>
                          )}
                    </div>
                  </div>
                  {thresholdStepper(
                    clampedThreshold,
                    memberCount,
                    () => setThreshold((t) => Math.max(1, t - 1)),
                    () => setThreshold((t) => Math.min(memberCount, t + 1)),
                  )}
                  <div className="ww-pay__field">
                    <span className="ww-pay__available">
                      Available: <b>${walletBalance}</b>
                    </span>
                    <TextField
                      label="Start the pot with (optional)"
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
                  </div>
                  <span className="ww-pot-hint">
                    Invites go out in chat. The pot is created only after everyone joins.
                  </span>
                  <PrimaryGradientButton
                    title={busy ? "Sending invites…" : "Send invites"}
                    isDisabled={selected.length === 0 || !validSeed || overspent || busy || !ready}
                    onClick={() => void sendInvites()}
                  />
                </div>
              )}

              {phase === "waiting" && draft && (
                <div className="ww-pay__form">
                  <div className="ww-pay__summary">
                    <div className="ww-pot-row">
                      <span className="ww-pot-row__who">You</span>
                      <span className="ww-pot-row__status">Creator</span>
                    </div>
                    {draft.members.map((m) => (
                      <div key={m.tag} className="ww-pot-row">
                        <span className="ww-pot-row__who">
                          {m.name} <span className="ww-pot-muted">@{m.tag}</span>
                        </span>
                        <span className="ww-pot-row__status">
                          {inviteOutcomes[m.tag] === false && joinStatuses[m.tag] !== "accepted" ? (
                            <>
                              <span data-tone="pink">Not delivered</span>
                              <button
                                type="button"
                                className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                                onClick={() => void resendInvite(m)}
                              >
                                Resend
                              </button>
                            </>
                          ) : (
                            <span
                              data-tone={joinStatuses[m.tag] === "accepted" ? "green" : undefined}
                            >
                              {joinLabel(m.tag)}
                            </span>
                          )}
                          {removeButton(m.name, () => void removeMember(m))}
                        </span>
                      </div>
                    ))}
                    {contactOptions.length > 0 &&
                      draft.members.length + 1 < MAX_MEMBERS &&
                      contactSelect(
                        "Invite another contact",
                        "Invite another contact…",
                        (o) => void inviteMore(o),
                      )}
                  </div>
                  {thresholdStepper(
                    Math.min(draft.threshold, draft.members.length + 1),
                    draft.members.length + 1,
                    () => {
                      const t = Math.max(1, draft.threshold - 1)
                      persistDraft({ ...draft, threshold: t })
                      setThreshold(t)
                    },
                    () => {
                      const t = Math.min(draft.members.length + 1, draft.threshold + 1)
                      persistDraft({ ...draft, threshold: t })
                      setThreshold(t)
                    },
                  )}
                  <span className="ww-pot-hint">
                    You can still edit the pot while invites are out.
                  </span>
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
              )}

              {phase === "confirm" && draft && (
                <div className="ww-pay__form">
                  <button
                    type="button"
                    className="zkm-btn-reset ww-pay__back"
                    aria-label="Back"
                    onClick={() => setPhase("waiting")}
                  >
                    <Icon name="chevron-left" size={14} color="var(--text-primary)" />
                  </button>
                  <div className="ww-pot-hero" style={{ padding: 0 }}>
                    <span className="ww-pot-hero__label">
                      {draft.seedAmount.trim() !== ""
                        ? "Your first contribution"
                        : "Starting an empty pot"}
                    </span>
                    <span className="ww-pot-hero__amount">
                      {draft.seedAmount.trim() !== ""
                        ? usd(Number.parseFloat(draft.seedAmount))
                        : "$0.00"}
                    </span>
                  </div>
                  <div className="ww-pay__summary">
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
                    <hr className="ww-divider" />
                    <ConfirmationSheetDetailRow
                      label="Network fee"
                      value="Paid from your balance"
                    />
                  </div>
                  <span className="ww-pot-hint">
                    Everyone joined. Creating sends the pot to each member's chat. Members add funds
                    any time. One payout, when enough members sign the same amounts.
                  </span>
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
              )}

              {phase === "proving" && (
                <div className="ww-pay__form">
                  <StageProgress stages={STAGES} activeKey={stage} />
                  <span className="ww-pay__warn" style={{ textAlign: "center" }}>
                    Don't close this page until the pot is created
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}
