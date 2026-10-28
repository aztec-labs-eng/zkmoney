import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { getActiveNetworkId, resolveAssetConstants } from "@obsidion/front-core"
import { Card, GradientInitialAvatar, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { relativeTimeLabel } from "../../ui/format"
import { useBack } from "../../ui/hooks"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { inviteRowState, useInviteResend, type InviteDelivery } from "../paylink/inviteResend"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { GroupAvatar, GroupPage } from "./GroupListRows"
import { groupXmtpDeps, sendGroupInvites } from "./groupInvites"
import { groupManifestUrl, groupRoute } from "./groupManifest"
import { ProgressBar } from "./groupPot"
import { sendOrQueue } from "./messageOutbox"
import { countWord, memberJoinStates, needsSetup } from "./groupSetup"
import { openGroup } from "./groupStore"
import { session } from "../../platform/session"
import { useGroup } from "./useGroup"

/** `5m ago`, `just now`, `yesterday`, or a date. */
function agoLabel(at: number): string {
  const when = relativeTimeLabel(at)
  return when === "Just now" || when === "Yesterday" ? when.toLowerCase() : when
}

/**
 * The creator's step between naming a group and using it: who has joined, a resend for who has
 * not, and the link. The roster is fixed here; the group opens when the creator says so or when the
 * last member joins.
 */
export function GroupSetupScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const deps = usePaylinkDeps()
  const { group, groupId, requests, myTag, label } = useGroup()
  const resend = useInviteResend()
  // tag → what this member's last resend reported. The first send's outcome does not survive here.
  const [outcomes, setOutcomes] = useState<Record<string, InviteDelivery>>({})
  const [copied, setCopied] = useState(false)

  const states = group && requests ? memberJoinStates(group, myTag, requests) : undefined
  const done = !!group && !!states && !needsSetup(group, states)

  useEffect(() => {
    if (!done) return
    openGroup(accountLocalStorage, groupId)
    navigate(groupRoute(groupId), { replace: true })
  }, [done, groupId, navigate])

  if (!group) {
    return (
      <GroupPage title="Set up" onBack={back}>
        <span className="ww-pot-hint">This group isn't on this device.</span>
      </GroupPage>
    )
  }

  const joined = states?.filter((s) => s.joined).length ?? 1
  const title = group.name ?? "Group"
  const link = groupManifestUrl(location.origin, {
    groupId,
    ...(group.name ? { name: group.name } : {}),
    members: group.members,
  })

  const resendInvite = async (tag: string) => {
    const xmtp = groupXmtpDeps({
      tokenAddress: deps?.tokenService?.tokenAddress?.toString(),
      requesterTag: loadWalletIdentity()?.handle,
      networkId: getActiveNetworkId(),
      token: resolveAssetConstants(getConfig().network).DAI,
      broadcaster: getRequestBroadcaster(),
      sendOrQueue,
      resolveXmtpAddress,
      store: session().requests,
      origin: location.origin,
    })
    if (!xmtp) {
      setOutcomes((prev) => ({ ...prev, [tag]: { delivered: false, reason: "failed" } }))
      return
    }
    const [outcome] = await sendGroupInvites(group, xmtp, [tag])
    if (outcome) {
      setOutcomes((prev) => ({
        ...prev,
        [tag]: {
          delivered: outcome.delivered,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        },
      }))
    }
  }

  const copy = () => {
    void navigator.clipboard?.writeText(link).then(() => setCopied(true))
  }

  return (
    <GroupPage title="Set up" onBack={back}>
      <div className="ww-pot-hero" style={{ alignItems: "center", gap: 8, padding: 0 }}>
        <GroupAvatar name={title} size={64} />
        <span className="ww-pot-hero__amount" style={{ fontSize: 24 }}>
          {title}
        </span>
        <span className="ww-pot-hint" style={{ fontSize: 14 }}>
          {joined} of {group.members.length} have joined
        </span>
      </div>
      <ProgressBar percent={(joined * 100) / group.members.length} />

      <Card
        radius={20}
        padding={14}
        style={{ boxShadow: "inset 0 0 0 1px var(--border-hairline)" }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {(states ?? []).map((s) => {
            const mine = s.tag === myTag
            const row = inviteRowState({
              joined: s.joined,
              joinLabel: "Joined",
              delivery: outcomes[s.tag],
              resend: resend.stateFor(s.tag),
            })
            return (
              <div key={s.tag} className="ww-pot-row">
                <span className="ww-pot-row__lead">
                  <GradientInitialAvatar name={s.tag} size={28} />
                  <span>
                    {mine ? "You" : label(s.tag)}
                    <small>
                      {mine
                        ? "Created the group"
                        : s.joined
                        ? s.joinedAt !== undefined
                          ? `Joined ${agoLabel(s.joinedAt)}`
                          : "Joined"
                        : row.tone
                        ? row.label
                        : s.sentAt !== undefined
                        ? `Invite sent ${agoLabel(s.sentAt)}`
                        : "Not invited yet"}
                    </small>
                  </span>
                </span>
                {s.joined ? (
                  <span data-tone="green" style={{ fontSize: 13, fontWeight: 600 }}>
                    Joined
                  </span>
                ) : (
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-pot-pill"
                    disabled={row.resendDisabled}
                    onClick={() => void resend.run(s.tag, () => resendInvite(s.tag))}
                  >
                    {row.resendLabel}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </Card>

      <div className="zkm-field__box" style={{ paddingRight: 8, borderRadius: 14 }}>
        <span
          className="zkm-field__input"
          style={{
            lineHeight: "48px",
            fontWeight: 600,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {link.replace(/^https?:\/\//, "")}
        </span>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-pot-pill"
          data-primary
          style={{ height: 32 }}
          onClick={copy}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        The link only works for the {countWord(group.members.length)} people above. Members can't be
        added once the group opens.
      </span>

      <div style={{ flex: 1 }} />
      <PrimaryGradientButton
        title="Open the group"
        onClick={() => {
          openGroup(accountLocalStorage, groupId)
          navigate(groupRoute(groupId), { replace: true })
        }}
      />
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        Opens on its own when everyone has joined.
      </span>
    </GroupPage>
  )
}
