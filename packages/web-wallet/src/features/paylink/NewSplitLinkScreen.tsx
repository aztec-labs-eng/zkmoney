import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import type { SplitPayoutMode } from "@obsidion/core/types"
import {
  getActiveNetworkId,
  POT_NAME_MAX_BYTES,
  resolveAssetConstants,
  sanitizePotName,
  RequestStorage,
  useBalance,
  ContactStorage,
  useContactsDirectory,
  type ContactRow,
  type PaymentRequest,
} from "@obsidion/front-core"
import { decodePotPubkey } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  CopyableLinkRow,
  DoubleCheckIcon,
  GradientToggle,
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
import { inviteRowState, useInviteResend, type InviteDelivery } from "./inviteResend"
import { createSplitLink } from "./splitLink"
import {
  clampPotName,
  clearPotDraft,
  linkJoinerRows,
  loadPotDraft,
  newPotDraftId,
  potInviteLink,
  potInviteRequestId,
  potNameBytes,
  savePotDraft,
  SPLIT_MODE_LABEL,
  type PotDraft,
  type PotDraftMember,
} from "./potDraft"
import { sendPotInvites, sharePotWithMembers, type PotShareOutcome } from "./splitShare"
import { usePaylinkDeps } from "./usePaylinkDeps"
import { PotsScreen } from "../../ui/screens/PotsScreen"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { StageProgress } from "../../ui/StageProgress"
import { useBack, useCopy } from "../../ui/hooks"
import { usd } from "../../ui/format"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

/** Remember a member's pot-signing key on their contact row; never throws. */
function rememberContactPotKey(m: PotDraftMember, potSigningPubkey: string): void {
  try {
    void ContactStorage.get()
      .addOrMergeContact({
        name: m.name,
        address: m.address,
        addressKind: "aztec-l2",
        tag: m.tag,
        potSigningPubkey,
      })
      .catch(() => {})
  } catch {
    // no contact store in this context
  }
}

/** One place decides how an announce outcome reads as a delivery, so every call site agrees. */
const deliveryOf = (outcome: PotShareOutcome): InviteDelivery => ({
  delivered: outcome.delivered,
  ...(outcome.reason ? { reason: outcome.reason } : {}),
})

type Phase = "details" | "waiting" | "confirm" | "proving" | "success"

const stages: { key: CreateStage; label: string }[] = [
  { key: "building", label: "Building the pot" },
  { key: "proving", label: "Proving. This can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const phaseSubtitle = (phase: Exclude<Phase, "success">): string => {
  if (phase === "details") return "Split the bill, shared gifts, poker games"
  if (phase === "waiting") return "The pot starts as soon as everyone is in"
  if (phase === "confirm") return "Review and create"
  return "Creating the pot"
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

/** A member's join state, read off their invite row. */
type JoinState = { status: PaymentRequest["status"]; signingPubkey?: string }

/**
 * Create a pot as a modal over the Groups & Links page: name it, pick the payout policy and the
 * members. The roster commits to each member's pot-signing key, so a member is seatable once that
 * key is known: contacts connected by handshake already carry it and are seated on pick, and a
 * roster of those starts the pot at once, with nothing on chain until the first contribution.
 * Anyone without a key is invited (XMTP invitation or invite link) and seated when their join
 * delivers it; the pot starts itself the moment everyone is in, or the creator starts without the
 * stragglers, who are then simply not in the roster.
 */
export function NewSplitLinkScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const deps = usePaylinkDeps()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [draft, setDraft] = useState<PotDraft | null>(() => loadPotDraft(accountLocalStorage))
  const [phase, setPhase] = useState<Phase>(draft ? "waiting" : "details")
  const [selected, setSelected] = useState<PotDraftMember[]>(draft?.members ?? [])
  const [name, setName] = useState(draft?.name ?? "")
  const [mode, setMode] = useState<SplitPayoutMode>(draft?.mode ?? "multisig")
  const [threshold, setThreshold] = useState(draft?.threshold ?? 2)
  const [seedAmount, setSeedAmount] = useState(draft?.seedAmount ?? "")
  const [joins, setJoins] = useState<Record<string, JoinState>>({})
  const [linkJoiners, setLinkJoiners] = useState<PaymentRequest[]>([])
  const [stage, setStage] = useState<CreateStage>()
  const [link, setLink] = useState<PaymentLink>()
  const [shareOutcomes, setShareOutcomes] = useState<PotShareOutcome[]>()
  // tag → what the last announce reported. A reported failure gets the louder treatment; Resend is
  // offered to everyone still outstanding, because a send that reported "sent" can still not arrive.
  const [inviteOutcomes, setInviteOutcomes] = useState<Record<string, InviteDelivery>>({})
  const resend = useInviteResend()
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
  // Seatable, not merely invited: the roster commits to each member's signing pubkey — the one
  // the contact row already holds, else the one their join delivers. Anyone else is not in the
  // roster.
  const keyOf = (m: PotDraftMember): string | undefined =>
    m.signingPubkey ??
    (joins[m.tag]?.status === "accepted" ? joins[m.tag]?.signingPubkey : undefined)
  const joined = (m: PotDraftMember) => !!keyOf(m)
  const rosterSize = (draft?.members.length ?? 0) + linkJoiners.length + 1
  const seatedMembers = draft?.members.filter(joined) ?? []
  const seatedJoiners = linkJoiners.filter((r) => !!r.signingPubkey)
  const seatCount = seatedMembers.length + seatedJoiners.length + 1
  const leftOut = draft
    ? [
        ...draft.members.filter((m) => !joined(m)).map((m) => `@${m.tag}`),
        ...linkJoiners.filter((r) => !r.signingPubkey).map((r) => `@${r.contactTag}`),
      ]
    : []
  const canCreate = !!draft && seatCount >= 2 && seatCount <= MAX_MEMBERS
  const everyoneIn = canCreate && leftOut.length === 0
  // Every picked member already carries a key: no invites, no draft — the pot starts on submit.
  const allKeyed = selected.length > 0 && selected.every((m) => !!m.signingPubkey)
  const ready = !!deps
  const draftName = sanitizePotName(draft?.name)
  const inviteUrl =
    draft && creatorTag
      ? potInviteLink(location.origin, {
          draftId: draft.draftId,
          creatorTag,
          mode: draft.mode,
          name: draftName,
        })
      : undefined

  const persistDraft = (next: PotDraft) => {
    savePotDraft(accountLocalStorage, next)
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

  /**
   * Submit the details. A roster whose members all carry a key starts the pot right away; otherwise
   * the draft is persisted, the members without a key are invited, and the screen waits for them.
   */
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
      name: sanitizePotName(name),
    }
    persistDraft(next)
    if (allKeyed) {
      setBusy(false)
      await create(next)
      return
    }
    const toInvite = next.members.filter((m) => !m.signingPubkey)
    if (toInvite.length > 0) {
      const outcomes = await sendPotInvites(
        next.draftId,
        toInvite,
        next.members.length + 1,
        { ...xmtp, store: RequestStorage.get() },
        next.mode,
        next.name,
      )
      setInviteOutcomes(Object.fromEntries(outcomes.map((o) => [o.tag, deliveryOf(o)])))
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
      sanitizePotName(draftNow.name),
    )
    if (outcome) setInviteOutcomes((prev) => ({ ...prev, [outcome.tag]: deliveryOf(outcome) }))
  }

  const inviteMore = async (row: ContactRow) => {
    if (!draft) return
    const member: PotDraftMember = {
      tag: row.tag,
      name: row.name,
      address: row.address,
      ...(row.potSigningPubkey ? { signingPubkey: row.potSigningPubkey } : {}),
    }
    const next = { ...draft, members: [...draft.members, member] }
    persistDraft(next)
    setSelected(next.members)
    if (!member.signingPubkey) await inviteOne(next, member)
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
    clearPotDraft(accountLocalStorage)
    setDraft(null)
    setSelected([])
    setName("")
    setMode("multisig")
    setThreshold(2)
    setSeedAmount("")
    setPhase("details")
  }

  // The pot starts itself the moment the last outstanding member is in.
  const autoStarted = useRef(false)
  useEffect(() => {
    if (phase !== "waiting" || !everyoneIn || !ready || autoStarted.current) return
    autoStarted.current = true
    void create()
  }, [phase, everyoneIn, ready]) // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (draftNow: PotDraft | null = draft) => {
    const draft = draftNow
    if (!draft || !creator || !creatorTag) return
    setPhase("proving")
    try {
      // Roster: creator first, then contact invitees, then link joiners (address from the
      // registry, since no contact row carries it). Only members whose join delivered a signing
      // pubkey can be seated, so anyone still outstanding is left out.
      const members: AztecAddress[] = [creator]
      const signerPubkeys: Point[] = [decodePotPubkey(await ownPotSigningPubkey())]
      const memberTags: string[] = [creatorTag]
      const targets: PotDraftMember[] = []
      for (const m of draft.members) {
        const join = joins[m.tag]
        const key = m.signingPubkey ?? join?.signingPubkey
        if (!key) continue
        // Seat the address the member actually holds, not the one cached in this device's contact
        // entry: a stale contact seats them under an address they cannot prove, and every roster
        // check on their side then fails. Their own join signal is authoritative, the registry is
        // next, and the contact row is only a last resort.
        // The cast drops once front-core's row type carries the field.
        const joined = (join as { joinerL2Address?: string } | undefined)?.joinerL2Address
        const seated = joined ?? (await verifyTag(m.tag))?.l2Address ?? m.address
        members.push(AztecAddress.fromStringUnsafe(seated))
        signerPubkeys.push(decodePotPubkey(key))
        memberTags.push(m.tag)
        targets.push({ ...m, address: seated })
        // A key that arrived with a join is remembered on the contact, so the next pot with them
        // needs no invite. Best-effort: nothing here may stop the pot.
        if (!m.signingPubkey) rememberContactPotKey({ ...m, address: seated }, key)
      }
      for (const row of linkJoiners) {
        if (!row.signingPubkey) continue
        const identity = await verifyTag(row.contactTag)
        if (!identity?.l2Address) throw new Error(`@${row.contactTag} could not be resolved`)
        members.push(AztecAddress.fromStringUnsafe(identity.l2Address))
        signerPubkeys.push(decodePotPubkey(row.signingPubkey))
        memberTags.push(row.contactTag)
        targets.push({ tag: row.contactTag, name: row.contactTag, address: identity.l2Address })
      }
      if (members.length < 2) throw new Error("two members have to join before you can start")
      const roster = { members, signerPubkeys, memberTags, name: draftName }
      const threshold = Math.min(draft.threshold, members.length)
      const seed = draft.seedAmount.trim() === "" ? undefined : draft.seedAmount
      const created = await createSplitLink(
        deps!,
        roster,
        draft.mode,
        threshold,
        EXPIRY_DAYS,
        seed,
        setStage,
      )
      setLink(created)
      rememberLink(accountLocalStorage, {
        fragment: created.fragment,
        flavor: "split",
        role: "created",
        detail: `${members.length} members`,
        name: draftName,
      })
      clearPotDraft(accountLocalStorage)
      setSelected(targets)
      setPhase("success")
      // Delivery is best-effort and never blocks the success pane; the copyable link is the
      // fallback for any member the announce couldn't reach.
      const xmtp = potXmtpDeps(deps?.tokenService?.tokenAddress?.toString())
      if (xmtp) {
        void sharePotWithMembers(
          draft.draftId,
          targets,
          created.url,
          members.length,
          xmtp,
          draftName,
        ).then(setShareOutcomes)
      } else {
        setShareOutcomes(targets.map((m) => ({ ...m, delivered: false })))
      }
    } catch (e) {
      showReportableError(e, "paylink:pot-create")
      fireEvent("action_failed", { action: "paylink:pot-create", code: failureCode(e) })
      setPhase("waiting")
    }
  }

  const joinLabel = (m: PotDraftMember): string => {
    // A contact whose key is already on file was never invited: they are simply in.
    if (m.signingPubkey) return "In ✓"
    const status = joins[m.tag]?.status
    if (status === "accepted") return joined(m) ? "Joined ✓" : "Joined, update needed"
    if (status === "declined") return "Declined"
    return "Invited…"
  }

  const potAvatar = (
    <span className="ww-send-option__icon">
      <Icon name="person" size={24} color="#fff" />
    </span>
  )

  /** Optional, and capped in BYTES: the wire measures a name in UTF-8, so a name of emoji runs out
   *  long before 48 characters. The counter only appears once that matters. */
  const nameField = (value: string, onChange: (next: string) => void) => (
    <TextField
      label="Name (optional)"
      placeholder="Ski trip"
      value={value}
      onChange={(next: string) => onChange(clampPotName(next))}
      trailing={
        potNameBytes(value) > POT_NAME_MAX_BYTES - 10 ? (
          <span className="ww-pot-hint">
            {potNameBytes(value)}/{POT_NAME_MAX_BYTES}
          </span>
        ) : undefined
      }
    />
  )

  /** Who may pay out. The tick box is the decision; the signature count is the detail it takes
   *  over, so it stays in place and greys out rather than disappearing under the pointer. */
  const payoutRules = (
    creatorOnly: boolean,
    value: number,
    of: number,
    onToggle: (on: boolean) => void,
    onDec: () => void,
    onInc: () => void,
  ) => (
    <div>
      <div className="ww-pot-label">
        <span className="zkm-field__label">Payout</span>
      </div>
      <div className="ww-pay__summary">
        <div className="ww-pot-row">
          <span className="ww-pot-row__who">Only I can pay out</span>
          <GradientToggle isOn={creatorOnly} onChange={onToggle} />
        </div>
        <div className="ww-pot-row" data-disabled={creatorOnly || undefined}>
          <span className="ww-pot-row__who">Signatures to pay out</span>
          <span className="ww-pot-step">
            <button
              type="button"
              className="zkm-btn-reset ww-pot-step__btn"
              aria-label="Fewer signatures"
              disabled={creatorOnly}
              onClick={onDec}
            >
              <Icon name="minus" size={14} color="var(--text-primary)" />
            </button>
            <b>
              {creatorOnly ? 1 : value} of {of}
            </b>
            <button
              type="button"
              className="zkm-btn-reset ww-pot-step__btn"
              aria-label="More signatures"
              disabled={creatorOnly}
              onClick={onInc}
            >
              <Icon name="plus" size={14} color="var(--text-primary)" />
            </button>
          </span>
        </div>
        <span className="ww-pot-hint">
          {creatorOnly ? "You alone pick the amounts" : "Members who must sign the same amounts"}
        </span>
      </div>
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
      <PotsScreen />
      <div className="ww-modal-overlay">
        <div className="ww-modal ww-pay" onClick={(e) => e.stopPropagation()}>
          {!getConfig().splitLinksEnabled ? (
            <>
              <PayModalChrome title="Pot" subtitle="" onClose={back} avatar={potAvatar} />
              <span className="ww-pot-hint">Pots aren't enabled in this build.</span>
            </>
          ) : phase === "success" && link ? (
            <>
              <PayModalChrome
                title={draftName ?? "Pot created"}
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
                  title="View pot"
                  onClick={() => navigate(`/pots/pot#${link.fragment}`, { replace: true })}
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title="New pot"
                subtitle={phaseSubtitle(phase as Exclude<Phase, "success">)}
                onClose={back}
                avatar={potAvatar}
              />

              {phase === "details" && (
                <div className="ww-pay__form">
                  {nameField(name, setName)}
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
                              {
                                tag: row.tag,
                                name: row.name,
                                address: row.address,
                                ...(row.potSigningPubkey
                                  ? { signingPubkey: row.potSigningPubkey }
                                  : {}),
                              },
                            ])
                          }
                        />
                      )}
                      <span className="ww-pot-hint">
                        Invites go out in chat. You can also share an invite link after this step.
                      </span>
                    </div>
                  </div>
                  {payoutRules(
                    mode === "creator-only",
                    clampedThreshold,
                    memberCount,
                    (on) => setMode(on ? "creator-only" : "multisig"),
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
                        ? allKeyed
                          ? "Starting the pot…"
                          : "Sending invites…"
                        : allKeyed
                        ? "Start the pot"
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
                  {nameField(name, (next) => {
                    setName(next)
                    persistDraft({ ...draft, name: sanitizePotName(next) })
                  })}
                  <div className="ww-pay__summary">
                    <div className="ww-pot-row">
                      <span className="ww-pot-row__who">You</span>
                      <span className="ww-pot-row__status">Creator</span>
                    </div>
                    {draft.members.map((m) => {
                      const row = inviteRowState({
                        joined: joined(m),
                        joinLabel: joinLabel(m),
                        delivery: inviteOutcomes[m.tag],
                        resend: resend.stateFor(m.tag),
                      })
                      return memberRow(
                        m.name,
                        m.tag,
                        <span className="ww-pot-row__status">
                          <span data-tone={row.tone ?? (joined(m) ? "green" : undefined)}>
                            {row.label}
                          </span>
                          {row.canResend && (
                            <button
                              type="button"
                              className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                              disabled={row.resendDisabled}
                              onClick={() => void resend.run(m.tag, () => inviteOne(draft, m))}
                            >
                              {row.resendLabel}
                            </button>
                          )}
                          {removeButton(m.name, () => void removeMember(m))}
                        </span>,
                      )
                    })}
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
                  {payoutRules(
                    draft.mode === "creator-only",
                    Math.min(draft.threshold, rosterSize),
                    rosterSize,
                    (on) => {
                      const next: SplitPayoutMode = on ? "creator-only" : "multisig"
                      persistDraft({ ...draft, mode: next })
                      setMode(next)
                    },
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
                    {leftOut.length > 0 && canCreate
                      ? `The pot starts when ${leftOut.join(", ")} ${
                          leftOut.length === 1 ? "joins" : "join"
                        }. You can also start now with the ${seatCount} who are in.`
                      : "You can still edit members while invites are out."}
                  </span>
                  {leftOut.length > 0 && canCreate && (
                    <PrimaryGradientButton
                      title={`Start without ${leftOut.length === 1 ? "them" : "the rest"}`}
                      isDisabled={!ready}
                      onClick={() => setPhase("confirm")}
                    />
                  )}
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
                    {draftName && <ConfirmationSheetDetailRow label="Name" value={draftName} />}
                    <ConfirmationSheetDetailRow
                      label="Members"
                      value={`You + ${[
                        ...seatedMembers.map((o) => o.name),
                        ...seatedJoiners.map((r) => `@${r.contactTag}`),
                      ].join(", ")}`}
                    />
                    <ConfirmationSheetDetailRow
                      label="Payout"
                      value={SPLIT_MODE_LABEL[draft.mode]}
                    />
                    {draft.mode === "multisig" && (
                      <ConfirmationSheetDetailRow
                        label="Signatures to pay out"
                        value={`${Math.min(draft.threshold, seatCount)} of ${seatCount}`}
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
                  {leftOut.length > 0 && (
                    <span className="ww-pot-hint" data-tone="pink">
                      {leftOut.join(", ")} {leftOut.length === 1 ? "has" : "have"} not joined.
                      Starting now leaves them out for good: the roster cannot be changed
                      afterwards.
                    </span>
                  )}
                  <span className="ww-pot-hint">
                    Creating sends the pot to each member's chat. Members add funds any time. One
                    payout, then it closes.
                  </span>
                  <PrimaryGradientButton
                    title={
                      ready
                        ? draft.seedAmount.trim() !== ""
                          ? `Create & add ${usd(Number.parseFloat(draft.seedAmount))}`
                          : "Create pot"
                        : "Connecting…"
                    }
                    isDisabled={!ready}
                    onClick={() => void create()}
                  />
                </div>
              )}

              {phase === "proving" && (
                <div className="ww-pay__form">
                  <StageProgress stages={stages} activeKey={stage} />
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
