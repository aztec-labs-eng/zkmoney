import { useCallback, useEffect, useMemo, useState } from "react"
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
  useContactsDirectory,
  type ContactRow,
  type PaymentRequest,
  type PotKind,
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
import { createGroupLink } from "./groupLink"
import { createSplitLink } from "./splitLink"
import {
  clampPotName,
  clearPotDraft,
  linkJoinerRows,
  loadPotDraft,
  newPotDraftId,
  potInviteLink,
  potInviteRequestId,
  potKindOfDraft,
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

type Phase = "details" | "waiting" | "confirm" | "proving" | "success"

/** Every place the surface names what is being created. */
const NOUN: Record<PotKind, string> = { pot: "pot", group: "group" }

const KIND_TITLE: Record<PotKind, string> = { pot: "Pot", group: "Group" }

const KIND_HINT: Record<PotKind, string> = {
  pot: "One payout, then it closes",
  group: "A running balance you pay out any time",
}

const stages = (kind: PotKind): { key: CreateStage; label: string }[] => [
  { key: "building", label: `Building the ${NOUN[kind]}` },
  { key: "proving", label: "Proving. This can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const phaseSubtitle = (phase: Exclude<Phase, "success">, kind: PotKind): string => {
  if (phase === "details")
    return kind === "group"
      ? "A shared balance that keeps running"
      : "Split the bill, shared gifts, poker games"
  if (phase === "waiting") return `The ${NOUN[kind]} is created when everyone joins`
  if (phase === "confirm") return "Review and create"
  return `Creating the ${NOUN[kind]}`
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
 * Create a pot or a group as a modal over the Groups & Links page: name it, pick the type and the
 * payout policy, invite contacts (each gets an XMTP invitation) or share an invite link, and start
 * it once at least two members are seatable. A member is seatable only once their join has
 * delivered their pot-signing key, since the roster commits to that key; anyone still outstanding
 * is named before the creator confirms, because the roster cannot be changed afterwards.
 *
 * `potKind` seeds the choice from the route; the details step can still switch it.
 */
export function NewSplitLinkScreen({ potKind = "pot" }: { potKind?: PotKind } = {}) {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const deps = usePaylinkDeps()
  const { walletAsset, walletBalance, assetsLoaded } = useBalance()

  const [draft, setDraft] = useState<PotDraft | null>(() => loadPotDraft(localStorage))
  const [phase, setPhase] = useState<Phase>(draft ? "waiting" : "details")
  const [selected, setSelected] = useState<PotDraftMember[]>(draft?.members ?? [])
  const [kind, setKind] = useState<PotKind>(draft ? potKindOfDraft(draft) : potKind)
  const [name, setName] = useState(draft?.name ?? "")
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

  const draftKind = draft ? potKindOfDraft(draft) : kind
  const noun = NOUN[draftKind]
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
  // Seatable, not merely invited: the roster commits to each member's signing pubkey, and that
  // only arrives with their join. Anyone else is simply not in the roster.
  const joined = (tag: string) => joins[tag]?.status === "accepted" && !!joins[tag]?.signingPubkey
  const rosterSize = (draft?.members.length ?? 0) + linkJoiners.length + 1
  const seatedMembers = draft?.members.filter((m) => joined(m.tag)) ?? []
  const seatedJoiners = linkJoiners.filter((r) => !!r.signingPubkey)
  const seatCount = seatedMembers.length + seatedJoiners.length + 1
  const leftOut = draft
    ? [
        ...draft.members.filter((m) => !joined(m.tag)).map((m) => `@${m.tag}`),
        ...linkJoiners.filter((r) => !r.signingPubkey).map((r) => `@${r.contactTag}`),
      ]
    : []
  const canCreate = !!draft && seatCount >= 2 && seatCount <= MAX_MEMBERS
  const ready = !!deps
  const draftName = sanitizePotName(draft?.name)
  const inviteUrl =
    draft && creatorTag
      ? potInviteLink(location.origin, {
          draftId: draft.draftId,
          creatorTag,
          mode: draft.mode,
          potKind: draftKind,
          name: draftName,
        })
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
      potKind: kind,
      name: sanitizePotName(name),
    }
    persistDraft(next)
    if (next.members.length > 0) {
      const outcomes = await sendPotInvites(
        next.draftId,
        next.members,
        next.members.length + 1,
        { ...xmtp, store: RequestStorage.get() },
        next.mode,
        kind,
        next.name,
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
      potKindOfDraft(draftNow),
      sanitizePotName(draftNow.name),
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
    setKind(potKind)
    setName("")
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
      // registry, since no contact row carries it). Only members whose join delivered a signing
      // pubkey can be seated, so anyone still outstanding is left out.
      const members: AztecAddress[] = [creator]
      const signerPubkeys: Point[] = [decodePotPubkey(await ownPotSigningPubkey())]
      const memberTags: string[] = [creatorTag]
      const targets: PotDraftMember[] = []
      for (const m of draft.members) {
        const pk = joins[m.tag]?.signingPubkey
        if (!pk) continue
        members.push(AztecAddress.fromStringUnsafe(m.address))
        signerPubkeys.push(decodePotPubkey(pk))
        memberTags.push(m.tag)
        targets.push(m)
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
      const created =
        draftKind === "group"
          ? await createGroupLink(deps!, roster, draft.mode, threshold, seed, setStage)
          : await createSplitLink(deps!, roster, draft.mode, threshold, EXPIRY_DAYS, seed, setStage)
      setLink(created)
      rememberLink(localStorage, {
        fragment: created.fragment,
        flavor: draftKind === "group" ? "group" : "split",
        role: "created",
        detail: `${members.length} members`,
        name: draftName,
      })
      clearPotDraft(localStorage)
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
          draftKind,
          draftName,
        ).then(setShareOutcomes)
      } else {
        setShareOutcomes(targets.map((m) => ({ ...m, delivered: false })))
      }
    } catch (e) {
      showReportableError(e, `paylink:${draftKind}-create`)
      fireEvent("action_failed", { action: `paylink:${draftKind}-create`, code: failureCode(e) })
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

  const kindChoice = (
    <div>
      <div className="ww-pot-label">
        <span className="zkm-field__label">Type</span>
      </div>
      <div className="ww-seg" role="group" aria-label="Type">
        {(["pot", "group"] as PotKind[]).map((k) => (
          <button
            key={k}
            type="button"
            className="zkm-btn-reset ww-seg__option"
            data-selected={kind === k || undefined}
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
          >
            {KIND_TITLE[k]}
          </button>
        ))}
      </div>
      <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
        {KIND_HINT[kind]}
      </span>
    </div>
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
              <PayModalChrome
                title={KIND_TITLE[draftKind]}
                subtitle=""
                onClose={back}
                avatar={potAvatar}
              />
              <span className="ww-pot-hint">
                {KIND_TITLE[draftKind]}s aren't enabled in this build.
              </span>
            </>
          ) : phase === "success" && link ? (
            <>
              <PayModalChrome
                title={draftName ?? `${KIND_TITLE[draftKind]} created`}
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
                  title={`View ${noun}`}
                  onClick={() =>
                    navigate(`/pots/${draftKind === "group" ? "group" : "pot"}#${link.fragment}`, {
                      replace: true,
                    })
                  }
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title={`New ${noun}`}
                subtitle={phaseSubtitle(phase as Exclude<Phase, "success">, draftKind)}
                onClose={back}
                avatar={potAvatar}
              />

              {phase === "details" && (
                <div className="ww-pay__form">
                  {nameField(name, setName)}
                  {kindChoice}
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
                  {nameField(name, (next) => {
                    setName(next)
                    persistDraft({ ...draft, name: sanitizePotName(next) })
                  })}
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
                      ? `You can start with the ${seatCount} who joined, or wait for ${leftOut.join(
                          ", ",
                        )}.`
                      : "You can still edit members while invites are out."}
                  </span>
                  <PrimaryGradientButton
                    title={canCreate ? `Create the ${noun}` : "Waiting for someone to join…"}
                    isDisabled={!canCreate || !ready}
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
                    {draftKind === "pot" && (
                      <ConfirmationSheetDetailRow label="Expires" value={`${EXPIRY_DAYS} days`} />
                    )}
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
                    {draftKind === "group"
                      ? "Creating sends the group to each member's chat. Members add funds any time and pay out whenever they agree."
                      : "Creating sends the pot to each member's chat. Members add funds any time. One payout, then it closes."}
                  </span>
                  <PrimaryGradientButton
                    title={
                      ready
                        ? draft.seedAmount.trim() !== ""
                          ? `Create & add ${usd(Number.parseFloat(draft.seedAmount))}`
                          : `Create ${noun}`
                        : "Connecting…"
                    }
                    isDisabled={!ready}
                    onClick={() => void create()}
                  />
                </div>
              )}

              {phase === "proving" && (
                <div className="ww-pay__form">
                  <StageProgress stages={stages(draftKind)} activeKey={stage} />
                  <span className="ww-pay__warn" style={{ textAlign: "center" }}>
                    Don't close this page until the {noun} is created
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
