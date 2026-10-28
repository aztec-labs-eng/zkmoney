import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  getActiveNetworkId,
  POT_NAME_MAX_BYTES,
  resolveAssetConstants,
  sanitizePotName,
  useContactsDirectory,
} from "@obsidion/front-core"
import { GradientInitialAvatar, Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { ContactPicker } from "../contacts/ContactPicker"
import { ownPotSigningPubkey, resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { newPotDraftId } from "../paylink/potDraft"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { useBack } from "../../ui/hooks"
import { GroupAvatar, GroupPage } from "./GroupListRows"
import { clampGroupName, groupRoute } from "./groupManifest"
import { sendGroupInvites, type GroupXmtpDeps } from "./groupInvites"
import { MAX_GROUP_MEMBERS, rememberGroup, type GroupMember } from "./groupStore"
import { sendOrQueue } from "./messageOutbox"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { session } from "../../platform/session"

type Phase = "details" | "sending"

/** How much of the name cap has to be used before the counter is worth showing. */
const NAME_COUNTER_FROM = POT_NAME_MAX_BYTES - 10

const nameBytes = (value: string): number => new TextEncoder().encode(value).length

const POINTS = [
  { icon: "filter", text: "Log what you pay for. Everyone sees the same balances." },
  { icon: "check", text: "Settle in one payment." },
  { icon: "institution", text: "Collect money up front to save as you spend." },
]

/**
 * Create a group: name it, pick who is in it, then the setup step tracks who has joined. A group is a shared ledger of real-world costs, so there is nothing to
 * deploy: it exists on this device the moment it is named, and each member's device materialises
 * the same one from the invitation.
 */
export function NewGroupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const deps = usePaylinkDeps()
  const { contacts, refresh: refreshContacts } = useContactsDirectory()

  const [phase, setPhase] = useState<Phase>("details")
  const [name, setName] = useState("")
  const [picked, setPicked] = useState<GroupMember[]>([])
  const [picking, setPicking] = useState(false)

  const myTag = loadWalletIdentity()?.handle
  const myAddress = deps?.account.getAddress().toString()
  const excluded = useMemo(
    () =>
      new Set(
        [...picked.map((m) => m.address ?? ""), myAddress ?? ""]
          .filter(Boolean)
          .map((a) => a.toLowerCase()),
      ),
    [picked, myAddress],
  )

  const memberCount = picked.length + 1
  const ready = !!deps && !!myTag
  const canCreate = ready && picked.length > 0 && memberCount <= MAX_GROUP_MEMBERS

  const xmtpDeps = (): GroupXmtpDeps | null => {
    const tokenAddress = deps?.tokenService?.tokenAddress?.toString()
    const networkId = getActiveNetworkId()
    if (!myTag || !tokenAddress || !networkId) return null
    const asset = resolveAssetConstants(getConfig().network).DAI
    return {
      broadcaster: getRequestBroadcaster(),
      sendOrQueue,
      resolveXmtpAddress,
      requesterTag: myTag,
      networkId,
      token: { address: tokenAddress, symbol: asset.symbol, decimals: asset.decimals },
      store: session().requests,
      origin: location.origin,
    }
  }

  const create = async () => {
    if (!myTag || !myAddress) return
    setPhase("sending")
    try {
      const xmtp = xmtpDeps()
      if (!xmtp) throw new Error("wallet identity not ready")
      const group = rememberGroup(accountLocalStorage, {
        groupId: newPotDraftId(),
        ...(sanitizePotName(name) ? { name: sanitizePotName(name) } : {}),
        // Slot 0 is the creator, and their signing key rides the first invitation so members can
        // verify what they record before anybody has joined.
        members: [
          { tag: myTag, address: myAddress, signerPubkey: await ownPotSigningPubkey() },
          ...picked,
        ],
        role: "created",
      })
      await sendGroupInvites(group, xmtp)
      navigate(groupRoute(group.groupId, "setup"), { replace: true })
    } catch (e) {
      showReportableError(e, "group:create")
      setPhase("details")
    }
  }

  if (!getConfig().splitLinksEnabled) {
    return (
      <GroupPage title="Group" onBack={back}>
        <span className="ww-pot-hint">Groups aren't enabled in this build.</span>
      </GroupPage>
    )
  }

  const chip = (label: string, avatarName: string) => (
    <>
      <GradientInitialAvatar name={avatarName} size={20} />
      {label}
    </>
  )

  return (
    <GroupPage title="New group" onBack={back}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <GroupAvatar name={name.trim() || "Group"} size={56} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <TextField
            className="ww-pot-field"
            label="Name"
            placeholder="Ski trip"
            value={name}
            onChange={(next: string) => setName(clampGroupName(next))}
            trailing={
              nameBytes(name) > NAME_COUNTER_FROM ? (
                <span className="ww-pot-hint">
                  {nameBytes(name)}/{POT_NAME_MAX_BYTES}
                </span>
              ) : undefined
            }
          />
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span className="ww-pot-eyebrow">Members</span>
        <div className="ww-pot-members" role="group" aria-label="Members">
          <span className="zkm-btn-reset ww-pot-member" data-selected>
            {chip("You", myTag ?? "You")}
          </span>
          {picked.map((m) => (
            <button
              key={m.tag}
              type="button"
              className="zkm-btn-reset ww-pot-member"
              data-selected
              aria-label={`Remove ${m.name ?? m.tag}`}
              onClick={() => setPicked((prev) => prev.filter((p) => p.tag !== m.tag))}
            >
              {chip(`@${m.tag}`, m.tag)}
            </button>
          ))}
          {memberCount < MAX_GROUP_MEMBERS && (
            <button
              type="button"
              className="zkm-btn-reset ww-pot-member"
              aria-pressed={picking}
              onClick={() => setPicking((p) => !p)}
            >
              + Add
            </button>
          )}
        </div>
        {picking && memberCount < MAX_GROUP_MEMBERS && (
          <ContactPicker
            contacts={contacts}
            refreshContacts={refreshContacts}
            exclude={excluded}
            placeholder="Search @tag to add"
            onPick={(row) =>
              setPicked((prev) => [
                ...prev,
                {
                  tag: row.tag.toLowerCase(),
                  name: row.name,
                  address: row.address,
                  // A key already on the contact makes their entries verifiable from the first
                  // announcement, before their join lands.
                  ...(row.potSigningPubkey ? { signerPubkey: row.potSigningPubkey } : {}),
                },
              ])
            }
          />
        )}
        <span className="ww-pot-hint">Set when you create the group. Up to 10 people.</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "4px 2px" }}>
        {POINTS.map((p) => (
          <div key={p.text} style={{ display: "flex", gap: 10 }}>
            <Icon name={p.icon} size={18} strokeWidth={1.8} color="#c4a3ff" />
            <span style={{ fontSize: 14, lineHeight: 1.45, color: "var(--text-secondary)" }}>
              {p.text}
            </span>
          </div>
        ))}
      </div>
      <div style={{ flex: 1 }} />
      <PrimaryGradientButton
        title={phase === "sending" ? "Creating…" : "Create and invite"}
        isDisabled={!canCreate || phase === "sending"}
        onClick={() => void create()}
      />
    </GroupPage>
  )
}
