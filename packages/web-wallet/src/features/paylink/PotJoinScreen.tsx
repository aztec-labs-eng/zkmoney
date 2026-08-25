import { useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { DoubleCheckIcon, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { joinPotByInviteLink } from "../contacts/requestActions"
import { PotsScreen } from "../../ui/screens/PotsScreen"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { useBack } from "../../ui/hooks"
import { parsePotInviteFragment, splitModeInviteLine } from "./potDraft"

/**
 * `/join#<draftId>.<creatorTag>.<mode>[.group]`: an invite link to a pot or group still being
 * drafted. Joining sends the creator the same accept signal a contact invite would (with this
 * account's pot-signing pubkey); the link itself lands in chat once the creator creates it.
 */
export function PotJoinScreen() {
  const navigate = useNavigate()
  const back = useBack("/")
  const fragment = useLocation().hash.replace(/^#/, "")
  const invite = useMemo(() => parsePotInviteFragment(fragment), [fragment])
  const [busy, setBusy] = useState(false)
  const [joined, setJoined] = useState(false)
  const me = loadWalletIdentity()?.handle
  const noun = invite?.potKind === "group" ? "group" : "pot"
  // Straight off the invite link, so it is what the creator typed, not something proven.
  const named = invite?.name

  const join = async () => {
    if (!invite) return
    setBusy(true)
    try {
      await joinPotByInviteLink(invite)
      setJoined(true)
    } catch (e) {
      showReportableError(e, "paylink:pot-join")
    } finally {
      setBusy(false)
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
          {!getConfig().splitLinksEnabled || !invite ? (
            <>
              <PayModalChrome title="Invite" subtitle="" onClose={back} avatar={avatar} />
              <span className="ww-pot-hint">
                {invite
                  ? `${noun === "group" ? "Groups" : "Pots"} aren't enabled in this build.`
                  : "This invite couldn't be read."}
              </span>
            </>
          ) : joined ? (
            <>
              <PayModalChrome
                title="You're in"
                subtitle={`@${invite.creatorTag} sees you on ${named ?? `the ${noun}`} now.`}
                onClose={back}
                avatar={<DoubleCheckIcon size={40} />}
              />
              <div className="ww-pay__form">
                <span className="ww-pot-hint">
                  {named ?? `The ${noun}`} lands in your chat with @{invite.creatorTag} once it's
                  created.
                </span>
                <PrimaryGradientButton
                  title="Done"
                  onClick={() => navigate("/", { replace: true })}
                />
              </div>
            </>
          ) : (
            <>
              <PayModalChrome
                title={named ?? `Join a ${noun}`}
                subtitle={`@${invite.creatorTag} invited you${named ? ` to their ${noun}` : ""}`}
                onClose={back}
                avatar={avatar}
              />
              <div className="ww-pay__form">
                <div className="ww-pay__summary">
                  <div className="ww-pot-row">
                    <span className="ww-pot-row__who">Payout</span>
                    <span className="ww-pot-row__status">
                      {splitModeInviteLine(invite.mode, `@${invite.creatorTag}`)}
                    </span>
                  </div>
                  <div className="ww-pot-row">
                    <span className="ww-pot-row__who">You join as</span>
                    <span className="ww-pot-row__status">{me ? `@${me}` : "…"}</span>
                  </div>
                </div>
                <span className="ww-pot-hint">
                  {noun === "group"
                    ? "Members add funds any time and pay out whenever they agree."
                    : "Members add funds any time. One payout, then the link closes."}
                </span>
                <PrimaryGradientButton
                  title={busy ? "Joining…" : "Join"}
                  isDisabled={busy || !me}
                  onClick={() => void join()}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
