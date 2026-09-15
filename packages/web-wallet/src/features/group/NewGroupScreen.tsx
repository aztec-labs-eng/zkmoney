import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  getActiveNetworkId,
  POT_NAME_MAX_BYTES,
  RequestStorage,
  resolveAssetConstants,
  sanitizePotName,
  useContactsDirectory,
} from "@obsidion/front-core"
import { DoubleCheckIcon, Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { ContactPicker } from "../contacts/ContactPicker"
import { ownPotSigningPubkey, resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { newPotDraftId } from "../paylink/potDraft"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { PotsScreen } from "../../ui/screens/PotsScreen"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack } from "../../ui/hooks"
import { clampGroupName } from "./groupManifest"
import { sendGroupInvites, type GroupInviteOutcome, type GroupXmtpDeps } from "./groupInvites"
import { MAX_GROUP_MEMBERS, rememberGroup, type GroupMember } from "./groupStore"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

type Phase = "details" | "sending" | "success"

/** How much of the name cap has to be used before the counter is worth showing. */
const NAME_COUNTER_FROM = POT_NAME_MAX_BYTES - 10

const nameBytes = (value: string): number => new TextEncoder().encode(value).length

/**
 * Create a group as a modal over Groups & Links: name it, pick who is in it, done. A group is a
 * shared ledger of real-world costs, so there is nothing to deploy and nothing to wait for — it
 * exists on this device the moment it is named, and each member's device materialises the same one
 * from the invitation.
 */
export function NewGroupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const deps = usePaylinkDeps()
  const { contacts, refresh: refreshContacts } = useContactsDirectory()

  const [phase, setPhase] = useState<Phase>("details")
  const [name, setName] = useState("")
  const [picked, setPicked] = useState<GroupMember[]>([])
  const [outcomes, setOutcomes] = useState<GroupInviteOutcome[]>()
  const [groupId, setGroupId] = useState<string>()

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
      resolveXmtpAddress,
      requesterTag: myTag,
      networkId,
      token: { address: tokenAddress, symbol: asset.symbol, decimals: asset.decimals },
      store: RequestStorage.get(),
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
      setGroupId(group.groupId)
      setOutcomes(await sendGroupInvites(group, xmtp))
      setPhase("success")
    } catch (e) {
      showReportableError(e, "group:create")
      setPhase("details")
    }
  }

  const avatar = (
    <span className="ww-send-option__icon">
      <Icon name="person" size={24} color="#fff" />
    </span>
  )

  return (
    <>
      <PotsScreen />
      <div className="ww-modal-overlay">
        <div className="ww-modal ww-pay" onClick={(e) => e.stopPropagation()}>
          {!getConfig().splitLinksEnabled ? (
            <>
              <PayModalChrome title="Group" subtitle="" onClose={back} avatar={avatar} />
              <span className="ww-pot-hint">Groups aren't enabled in this build.</span>
            </>
          ) : phase === "success" && groupId ? (
            <>
              <PayModalChrome
                title={sanitizePotName(name) ?? "Group created"}
                subtitle="Everyone can add what they paid for."
                onClose={back}
                avatar={<DoubleCheckIcon size={40} />}
              />
              <div className="ww-pay__form">
                <div className="ww-pay__summary">
                  {(outcomes ?? []).map((o) => (
                    <div key={o.tag} className="ww-pot-row">
                      <span className="ww-pot-row__who">{o.name}</span>
                      <span className="ww-pot-row__status">
                        <span data-tone={o.delivered ? "green" : "pink"}>
                          {o.delivered ? "Invited" : "Not delivered"}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
                {outcomes?.some((o) => !o.delivered) && (
                  <span className="ww-pot-hint">
                    Some invites couldn't be delivered. They land when messaging catches up.
                  </span>
                )}
                <PrimaryGradientButton
                  title="Open group"
                  onClick={() => navigate(`/groups#${groupId}`, { replace: true })}
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title="New group"
                subtitle="Share costs, settle up once"
                onClose={back}
                avatar={avatar}
              />
              <div className="ww-pay__form">
                <TextField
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
                <div>
                  <div className="ww-pot-label">
                    <span className="zkm-field__label">Who's in it</span>
                    <span className="ww-pot-label__count">
                      {memberCount} of {MAX_GROUP_MEMBERS}
                    </span>
                  </div>
                  <div className="ww-pay__summary">
                    <div className="ww-pot-row">
                      <span className="ww-pot-row__who">You</span>
                      <span className="ww-pot-row__status">Added</span>
                    </div>
                    {picked.map((m) => (
                      <div key={m.tag} className="ww-pot-row">
                        <span className="ww-pot-row__who">
                          {m.name} <span className="ww-pot-muted">@{m.tag}</span>
                        </span>
                        <button
                          type="button"
                          className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                          aria-label={`Remove ${m.name ?? m.tag}`}
                          onClick={() => setPicked((prev) => prev.filter((p) => p.tag !== m.tag))}
                        >
                          <Icon name="x" size={12} color="var(--text-secondary)" />
                        </button>
                      </div>
                    ))}
                    {memberCount < MAX_GROUP_MEMBERS && (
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
                              // A key already on the contact makes their entries verifiable from
                              // the first announcement, before their join lands.
                              ...(row.potSigningPubkey ? { signerPubkey: row.potSigningPubkey } : {}),
                            },
                          ])
                        }
                      />
                    )}
                    <span className="ww-pot-hint">
                      Everyone records what they paid for. No money moves until you settle up.
                    </span>
                  </div>
                </div>
                <PrimaryGradientButton
                  title={phase === "sending" ? "Creating…" : "Create group"}
                  isDisabled={!canCreate || phase === "sending"}
                  onClick={() => void create()}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
