import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import type { SplitPayoutMode } from "@obsidion/core/types"
import {
  getActiveNetworkId,
  resolveAssetConstants,
  RequestStorage,
  useBalance,
  useContactsDirectory,
  type ContactRow,
  type PaymentRequest,
} from "@obsidion/front-core"
import { decodePotPubkey } from "@obsidion/sdk"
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
import { ContactPicker } from "../contacts/ContactPicker"
import { verifyTag } from "../contacts/registryResolution"
import { ownPotSigningPubkey, resolveXmtpAddress } from "../contacts/requestActions"
import type { CreateStage, PaymentLink } from "./types"
import { hasPendingDeposits } from "./sponsoredPaylink"
import { rememberLink } from "./linkRecords"
import { createSplitLink } from "./splitLink"
import {
  clearPotDraft,
  linkJoinerRows,
  loadPotDraft,
  newPotDraftId,
  potInviteLink,
  potInviteRequestId,
  savePotDraft,
  SPLIT_MODE_LABEL,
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
  { key: "building", label: "Building the split link" },
  { key: "proving", label: "Proving. This can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const PHASE_SUBTITLES: Record<Exclude<Phase, "success">, string> = {
  details: "Split the bill, shared gifts, poker games",
  waiting: "The link is created when everyone joins",
  confirm: "Review and create",
  proving: "Creating the split link",
}

const MAX_MEMBERS = 10
const EXPIRY_DAYS = 7

const MODE_SUB: Record<SplitPayoutMode, string> = {
  "multisig": "Enough members sign the same amounts",
  "creator-only": "You alone pick the amounts",
}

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

/** A member's join state, read off their invite row. */
type JoinState = { status: PaymentRequest["status"]; signingPubkey?: string }

/**
 * Create a split link as a modal over the Links page. The link deploys only after everyone joins:
 * pick a payout mode, invite contacts (each gets an XMTP invitation) or share an invite link, the
 * draft stays editable while invites are pending, and the deploy unlocks when every invited member
 * has joined with their pot-signing key. Members then receive the link in their chat.
 */
export function NewSplitLinkScreen() {
  const navigate = useNavigate()
  const back = useBack("/links")
  const deps = usePaylinkDeps()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [draft, setDraft] = useState<PotDraft | null>(() => loadPotDraft(localStorage))
  const [phase, setPhase] = useState<Phase>(draft ? "waiting" : "details")
  const [selected, setSelected] = useState<PotDraftMember[]>(draft?.members ?? [])
  const [mode, setMode] = useState<SplitPayoutMode>(draft?.mode ?? "multisig")
  const [threshold, setThreshold] = useState(draft?.threshold ?? 2)
  const [seedAmount, setSeedAmount] = useState(draft?.seedAmount ?? "")
  const [joins, setJoins] = useState<Record<string, JoinState>>({})
  const [linkJoiners, setLinkJoiners] = useState<PaymentRequest[]>([])
  const [stage, setStage] = useState<CreateStage>()
  const [link, setLink] = useState<PaymentLink>()
  const [shareOutcomes, setShareOutcomes] = useState<PotShareOutcome[]>()
  // tag → delivered, from the last invite announce per member. False renders "Not delivered" +
  // Resend — without it a skipped/failed XMTP send is indistinguishable from a delivered one.
  const [inviteOutcomes, setInviteOutcomes] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const { copied, copy } = useCopy()
  const { copied: inviteCopied, copy: copyInvite } = useCopy()
  const { contacts, refresh: refreshContacts } = useContactsDirectory()

  const creator = deps?.account.getAddress()
  const creatorAddress = creator?.toString()
  const creatorTag = loadWalletIdentity()?.handle
  const excluded = useMemo(
    () =>
      new Set(
        [...selected.map((o) => o.address), creatorAddress ?? ""]
          .filter(Boolean)
          .map((a) => a.toLowerCase()),
      ),
    [selected, creatorAddress],
  )

  // Per-member join state = the outgoing invite rows, flipped by accept/decline over XMTP; link
  // joiners are accepted rows for this draft that no contact invite created.
  const refreshJoins = useCallback(async () => {
    if (!draft) return
    const rows = await RequestStorage.get()
      .list()
      .catch(() => [])
    const next: Record<string, JoinState> = {}
    for (const m of draft.members) {
      const row = rows.find((r) => r.id === potInviteRequestId(draft.draftId, m.tag))
      if (row) next[m.tag] = { status: row.status, signingPubkey: row.signingPubkey }
    }
    setJoins(next)
    setLinkJoiners(
      linkJoinerRows(
        rows,
        draft.draftId,
        draft.members.map((m) => m.tag),
      ).filter((r) => r.contactTag.toLowerCase() !== creatorTag?.toLowerCase()),
    )
  }, [draft, creatorTag])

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
  const joined = (tag: string) => joins[tag]?.status === "accepted" && !!joins[tag]?.signingPubkey
  const rosterSize = (draft?.members.length ?? 0) + linkJoiners.length + 1
  const allJoined =
    !!draft &&
    rosterSize >= 2 &&
    rosterSize <= MAX_MEMBERS &&
    draft.members.every((m) => joined(m.tag)) &&
    linkJoiners.every((r) => !!r.signingPubkey)
  const ready = !!deps
  const inviteUrl =
    draft && creatorTag
      ? potInviteLink(location.origin, { draftId: draft.draftId, creatorTag, mode: draft.mode })
      : undefined

  const persistDraft = (next: PotDraft) => {
    savePotDraft(localStorage, next)
    setDraft(next)
  }

  const guardMessagingIdentity = async (requesterTag: string): Promise<boolean> => {
    // Receivers drop any message whose sender doesn't own the claimed tag's published binding, so
    // a stale client (identity changed since it was built) means every invite silently vanishes.
    // Catch it here instead: same registry read the receiver's gate does, against our live client.
    const senderAddress = getXmtpSenderAddress()
    if (!senderAddress) return true
    const published = await resolveXmtpAddress(requesterTag).catch(() => null)
    if (published && published.toLowerCase() !== senderAddress.toLowerCase()) {
      showReportableError(
        new Error(
          `messaging identity out of sync — sends go out as ${senderAddress} but @${requesterTag} is bound to ${published}; reload the wallet`,
        ),
        "paylink:pot-invite",
      )
      return false
    }
    return true
  }

  /** Start the draft: persist it, invite the picked contacts (if any), move to waiting. */
  const startDraft = async () => {
    if (!creator) return
    const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
    if (!xmtp) {
      showReportableError(new Error("wallet identity not ready"), "paylink:pot-invite")
      return
    }
    if (!(await guardMessagingIdentity(xmtp.requesterTag))) return
    setBusy(true)
    const next: PotDraft = {
      draftId: newPotDraftId(),
      members: selected,
      mode,
      threshold: mode === "creator-only" ? 1 : clampedThreshold,
      seedAmount,
      createdAt: Date.now(),
    }
    persistDraft(next)
    if (next.members.length > 0) {
      const outcomes = await sendPotInvites(
        next.draftId,
        next.members,
        next.members.length + 1,
        { ...xmtp, store: RequestStorage.get() },
        next.mode,
      )
      setInviteOutcomes(Object.fromEntries(outcomes.map((o) => [o.tag, o.delivered])))
    }
    setBusy(false)
    setPhase("waiting")
  }

  const inviteOne = async (draftNow: PotDraft, member: PotDraftMember) => {
    const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
    if (!xmtp) return
    const [outcome] = await sendPotInvites(
      draftNow.draftId,
      [member],
      draftNow.members.length + linkJoiners.length + 1,
      { ...xmtp, store: RequestStorage.get() },
      draftNow.mode,
    )
    if (outcome) setInviteOutcomes((prev) => ({ ...prev, [outcome.tag]: outcome.delivered }))
  }

  const inviteMore = async (row: ContactRow) => {
    if (!draft) return
    const member: PotDraftMember = { tag: row.tag, name: row.name, address: row.address }
    const next = { ...draft, members: [...draft.members, member] }
    persistDraft(next)
    setSelected(next.members)
    await inviteOne(next, member)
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

  const removeLinkJoiner = async (row: PaymentRequest) => {
    await RequestStorage.get()
      .remove(row.id)
      .catch(() => {})
    await refreshJoins()
  }

  const discardDraft = async () => {
    if (draft) {
      await Promise.all([
        ...draft.members.map((m) =>
          RequestStorage.get()
            .applyStatus(potInviteRequestId(draft.draftId, m.tag), "cancelled")
            .catch(() => {}),
        ),
        ...linkJoiners.map((r) =>
          RequestStorage.get()
            .remove(r.id)
            .catch(() => {}),
        ),
      ])
    }
    clearPotDraft(localStorage)
    setDraft(null)
    setSelected([])
    setMode("multisig")
    setThreshold(2)
    setSeedAmount("")
    setPhase("details")
  }

  const create = async () => {
    if (!draft || !creator || !creatorTag) return
    setPhase("proving")
    try {
      // Roster: creator first, then contact invitees, then link joiners (address from the
      // registry, since no contact row carries it). Pubkeys come from the accept signals.
      const members: AztecAddress[] = [creator]
      const signerPubkeys: Point[] = [decodePotPubkey(await ownPotSigningPubkey())]
      const memberTags: string[] = [creatorTag]
      const targets: PotDraftMember[] = []
      for (const m of draft.members) {
        const pk = joins[m.tag]?.signingPubkey
        if (!pk) throw new Error(`@${m.tag} has not joined yet`)
        members.push(AztecAddress.fromStringUnsafe(m.address))
        signerPubkeys.push(decodePotPubkey(pk))
        memberTags.push(m.tag)
        targets.push(m)
      }
      for (const row of linkJoiners) {
        if (!row.signingPubkey) throw new Error(`@${row.contactTag} has not joined yet`)
        const identity = await verifyTag(row.contactTag)
        if (!identity?.l2Address) throw new Error(`@${row.contactTag} could not be resolved`)
        members.push(AztecAddress.fromStringUnsafe(identity.l2Address))
        signerPubkeys.push(decodePotPubkey(row.signingPubkey))
        memberTags.push(row.contactTag)
        targets.push({ tag: row.contactTag, name: row.contactTag, address: identity.l2Address })
      }
      const created = await createSplitLink(
        deps!,
        { members, signerPubkeys, memberTags },
        draft.mode,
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
      setSelected(targets)
      setPhase("success")
      // Delivery is best-effort and never blocks the success pane; the copyable link is the
      // fallback for any member the announce couldn't reach.
      const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
      if (xmtp) {
        void sharePotWithMembers(targets, created.url, members.length, xmtp).then(setShareOutcomes)
      } else {
        setShareOutcomes(targets.map((m) => ({ ...m, delivered: false })))
      }
    } catch (e) {
      showReportableError(e, "paylink:split-create")
      fireEvent("action_failed", { action: "paylink:split-create", code: failureCode(e) })
      setPhase("waiting")
    }
  }

  const joinLabel = (tag: string): string => {
    const status = joins[tag]?.status
    if (status === "accepted") return joined(tag) ? "Joined ✓" : "Joined, update needed"
    if (status === "declined") return "Declined"
    return "Invited…"
  }

  const potAvatar = (
    <span className="ww-send-option__icon">
      <Icon name="person" size={24} color="#fff" />
    </span>
  )

  const modeChoice = (
    <div>
      <div className="ww-pot-label">
        <span className="zkm-field__label">Payout</span>
      </div>
      <div className="ww-pot-modes">
        {(["multisig", "creator-only"] as SplitPayoutMode[]).map((m) => (
          <button
            key={m}
            type="button"
            className="zkm-btn-reset zkm-pressable ww-pot-mode"
            data-selected={mode === m}
            onClick={() => setMode(m)}
          >
            <span className="ww-pot-mode__title">{SPLIT_MODE_LABEL[m]}</span>
            <span className="ww-pot-mode__sub">{MODE_SUB[m]}</span>
          </button>
        ))}
      </div>
    </div>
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
      <span className="ww-pot-hint">Members who must sign the same amounts</span>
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

  const memberRow = (name: string, tag: string, trailing: React.ReactNode, key = tag) => (
    <div key={key} className="ww-pot-row">
      <span className="ww-pot-row__who">
        {name} <span className="ww-pot-muted">@{tag}</span>
      </span>
      {trailing}
    </div>
  )

  return (
    <>
      <LinksScreen />
      <div className="ww-modal-overlay">
        <div className="ww-modal ww-pay" onClick={(e) => e.stopPropagation()}>
          {!getConfig().splitLinksEnabled ? (
            <>
              <PayModalChrome title="Split link" subtitle="" onClose={back} avatar={potAvatar} />
              <span className="ww-pot-hint">Split links aren't enabled in this build.</span>
            </>
          ) : phase === "success" && link ? (
            <>
              <PayModalChrome
                title="Split link created"
                subtitle={
                  Number(link.amount) > 0
                    ? `Your $${link.amount} started it. It's on its way to each member's chat.`
                    : "It's on its way to each member's chat."
                }
                onClose={back}
                avatar={<DoubleCheckIcon size={40} />}
              />
              <div className="ww-pay__form">
                <div className="ww-pay__summary">
                  {(shareOutcomes ?? selected.map((o) => ({ ...o, delivered: undefined }))).map(
                    (o) =>
                      memberRow(
                        o.name,
                        o.tag,
                        <span className="ww-pot-row__status">
                          {o.delivered === undefined
                            ? "Sending…"
                            : o.delivered
                            ? "Sent ✓"
                            : "Not delivered"}
                        </span>,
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
                  title="View split link"
                  onClick={() => navigate(`/links/pot#${link.fragment}`, { replace: true })}
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title="New split link"
                subtitle={PHASE_SUBTITLES[phase as Exclude<Phase, "success">]}
                onClose={back}
                avatar={potAvatar}
              />

              {phase === "details" && (
                <div className="ww-pay__form">
                  {modeChoice}
                  <div>
                    <div className="ww-pot-label">
                      <span className="zkm-field__label">Members</span>
                      <span className="ww-pot-label__count">
                        {memberCount} of {MAX_MEMBERS}
                      </span>
                    </div>
                    <div className="ww-pay__summary">
                      <div className="ww-pot-row">
                        <span className="ww-pot-row__who">You</span>
                        <span className="ww-pot-row__status">Creator</span>
                      </div>
                      {selected.map((o) =>
                        memberRow(
                          o.name,
                          o.tag,
                          removeButton(o.name, () =>
                            setSelected((prev) => prev.filter((p) => p.address !== o.address)),
                          ),
                          o.address,
                        ),
                      )}
                      {memberCount < MAX_MEMBERS && (
                        <ContactPicker
                          contacts={contacts}
                          refreshContacts={refreshContacts}
                          exclude={excluded}
                          placeholder="Search @tag to invite"
                          onPick={(row) =>
                            setSelected((prev) => [
                              ...prev,
                              { tag: row.tag, name: row.name, address: row.address },
                            ])
                          }
                        />
                      )}
                      <span className="ww-pot-hint">
                        Invites go out in chat. You can also share an invite link after this step.
                      </span>
                    </div>
                  </div>
                  {mode === "multisig" &&
                    thresholdStepper(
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
                      label="Start with (optional)"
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
                  <PrimaryGradientButton
                    title={
                      busy
                        ? "Sending invites…"
                        : selected.length > 0
                        ? "Send invites"
                        : "Continue with an invite link"
                    }
                    isDisabled={!validSeed || overspent || busy || !ready}
                    onClick={() => void startDraft()}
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
                    {draft.members.map((m) =>
                      memberRow(
                        m.name,
                        m.tag,
                        <span className="ww-pot-row__status">
                          {inviteOutcomes[m.tag] === false && !joined(m.tag) ? (
                            <>
                              <span data-tone="pink">Not delivered</span>
                              <button
                                type="button"
                                className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                                onClick={() => void inviteOne(draft, m)}
                              >
                                Resend
                              </button>
                            </>
                          ) : (
                            <span data-tone={joined(m.tag) ? "green" : undefined}>
                              {joinLabel(m.tag)}
                            </span>
                          )}
                          {removeButton(m.name, () => void removeMember(m))}
                        </span>,
                      ),
                    )}
                    {linkJoiners.map((r) =>
                      memberRow(
                        r.contactTag,
                        r.contactTag,
                        <span className="ww-pot-row__status">
                          <span data-tone={r.signingPubkey ? "green" : undefined}>
                            {r.signingPubkey ? "Joined via link ✓" : "Joined, update needed"}
                          </span>
                          {removeButton(r.contactTag, () => void removeLinkJoiner(r))}
                        </span>,
                        r.id,
                      ),
                    )}
                    {rosterSize < MAX_MEMBERS && (
                      <ContactPicker
                        contacts={contacts}
                        refreshContacts={refreshContacts}
                        exclude={excluded}
                        placeholder="Invite another @tag"
                        onPick={(row) => void inviteMore(row)}
                      />
                    )}
                  </div>
                  {inviteUrl && (
                    <div>
                      <div className="ww-pot-label">
                        <span className="zkm-field__label">Invite link</span>
                      </div>
                      <CopyableLinkRow
                        url={inviteUrl}
                        copied={inviteCopied}
                        onCopy={() => copyInvite(inviteUrl)}
                      />
                      <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
                        Anyone with this link can join. Remove anyone you don't want before
                        creating.
                      </span>
                    </div>
                  )}
                  <div className="ww-pot-row">
                    <span className="ww-pot-row__who ww-pot-muted">Payout</span>
                    <span className="ww-pot-row__status">{SPLIT_MODE_LABEL[draft.mode]}</span>
                  </div>
                  {draft.mode === "multisig" &&
                    thresholdStepper(
                      Math.min(draft.threshold, rosterSize),
                      rosterSize,
                      () => {
                        const t = Math.max(1, draft.threshold - 1)
                        persistDraft({ ...draft, threshold: t })
                        setThreshold(t)
                      },
                      () => {
                        const t = Math.min(rosterSize, draft.threshold + 1)
                        persistDraft({ ...draft, threshold: t })
                        setThreshold(t)
                      },
                    )}
                  <span className="ww-pot-hint">
                    You can still edit members while invites are out.
                  </span>
                  <PrimaryGradientButton
                    title={
                      rosterSize < 2
                        ? "Waiting for someone to join…"
                        : allJoined
                        ? "Create the split link"
                        : "Waiting for everyone to join…"
                    }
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
                        : "Starting empty"}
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
                      value={`You + ${[
                        ...draft.members.map((o) => o.name),
                        ...linkJoiners.map((r) => `@${r.contactTag}`),
                      ].join(", ")}`}
                    />
                    <ConfirmationSheetDetailRow
                      label="Payout"
                      value={SPLIT_MODE_LABEL[draft.mode]}
                    />
                    {draft.mode === "multisig" && (
                      <ConfirmationSheetDetailRow
                        label="Signatures to pay out"
                        value={`${Math.min(draft.threshold, rosterSize)} of ${rosterSize}`}
                      />
                    )}
                    <ConfirmationSheetDetailRow label="Token" value="zkUSD" />
                    <ConfirmationSheetDetailRow label="Expires" value={`${EXPIRY_DAYS} days`} />
                    <hr className="ww-divider" />
                    <ConfirmationSheetDetailRow
                      label="Network fee"
                      value="Paid from your balance"
                    />
                  </div>
                  <span className="ww-pot-hint">
                    Everyone joined. Creating sends the split link to each member's chat. Members
                    add funds any time. One payout, then it closes.
                  </span>
                  <PrimaryGradientButton
                    title={
                      ready
                        ? draft.seedAmount.trim() !== ""
                          ? `Create & add ${usd(Number.parseFloat(draft.seedAmount))}`
                          : "Create split link"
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
                    Don't close this page until the split link is created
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
