import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { getActiveNetworkId, RequestStorage, resolveAssetConstants } from "@obsidion/front-core"
import { Card, CopyableLinkRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { relativeTimeLabel } from "../../ui/format"
import { useBack } from "../../ui/hooks"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { inviteRowState, useInviteResend, type InviteDelivery } from "../paylink/inviteResend"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { GroupShell } from "./GroupScreen"
import { groupXmtpDeps, sendGroupInvites } from "./groupInvites"
import { groupManifestUrl, groupRoute } from "./groupManifest"
import { ProgressBar } from "./groupPot"
import { memberJoinStates, needsSetup } from "./groupSetup"
import { openGroup } from "./groupStore"
import { useGroup } from "./useGroup"

/** `5m ago`, `just now`, `yesterday`, or a date. */
function sentLabel(at: number): string {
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
      <GroupShell title="Set up" onBack={back}>
        <span className="ww-pot-hint" style={{ marginTop: 24 }}>
          This group isn't on this device.
        </span>
      </GroupShell>
    )
  }

  const joined = states?.filter((s) => s.joined).length ?? 1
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
      resolveXmtpAddress,
      store: RequestStorage.get(),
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
    <GroupShell title="Set up" onBack={back}>
      <div className="ww-pot-hero">
        <span className="ww-pot-hero__amount" style={{ fontSize: 24 }}>
          {group.name ?? "Group"}
        </span>
        <span className="ww-pot-hero__sub">
          {joined} of {group.members.length} have joined
        </span>
      </div>
      <ProgressBar percent={(joined * 100) / group.members.length} />

      <Card radius={16} padding={16} style={{ marginTop: 16 }}>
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
              <div key={s.tag} className="ww-links__row">
                <span className="ww-links__text">
                  <span className="ww-links__title">{mine ? "You" : label(s.tag)}</span>
                  <span className="ww-links__sub">
                    {mine
                      ? "Created the group"
                      : s.joined
                      ? "Joined"
                      : row.tone
                      ? row.label
                      : s.sentAt !== undefined
                      ? `Invite sent ${sentLabel(s.sentAt)}`
                      : "Not invited yet"}
                  </span>
                </span>
                {s.joined ? (
                  <span className="ww-pot-row__status">
                    <span className="ww-links__title" data-tone="green">
                      Joined
                    </span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-pot-row__action"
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

      <div style={{ marginTop: 16 }}>
        <CopyableLinkRow url={link} copied={copied} onCopy={copy} ariaLabel="Copy" />
      </div>
      <span className="ww-pot-hint" style={{ display: "block", marginTop: 8, textAlign: "center" }}>
        The link only works for the people above. Members can't be added once the group opens.
      </span>

      <div style={{ marginTop: 24 }}>
        <PrimaryGradientButton
          title="Open the group"
          onClick={() => {
            openGroup(accountLocalStorage, groupId)
            navigate(groupRoute(groupId), { replace: true })
          }}
        />
      </div>
      <span className="ww-pot-hint" style={{ display: "block", marginTop: 8, textAlign: "center" }}>
        Opens on its own when everyone has joined.
      </span>
    </GroupShell>
  )
}
