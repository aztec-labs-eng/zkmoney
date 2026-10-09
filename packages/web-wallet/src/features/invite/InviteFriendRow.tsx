import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useCopy } from "../../ui/hooks"
import { inviteLink, type Invite } from "./useInvite"
import "./invite.css"

export function InviteFriendRow(props: {
  invite: Invite
  selected: boolean
  onSelect: () => void
}) {
  const { code, credited } = props.invite
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      className="zkm-btn-reset ww-choose-name__route"
      onClick={props.onSelect}
    >
      <span className="ww-choose-name__dot" />
      <span>Invite a friend</span>
      <b>Free</b>
      {props.selected && (
        <span className="ww-invite-row">
          <span className="ww-invite-row__link">
            Your invite link
            <code>{code ? inviteLink(code) : "Creating your link…"}</code>
          </span>
          <span className="ww-invite-row__note">
            {credited
              ? "A friend you invited made their first deposit"
              : "Free when a friend makes their first deposit"}
          </span>
        </span>
      )}
    </button>
  )
}

export function InviteFriendActions(props: {
  invite: Invite
  tag: string
  name: string | null
  busy: boolean
  onClaim: () => void
  onDeposit: () => void
}) {
  const { copied, copy } = useCopy()
  const { code, credited } = props.invite
  return (
    <>
      {credited ? (
        <PrimaryGradientButton
          title={props.name ? `Claim @${props.name} for free` : "Claim your name for free"}
          isDisabled={!props.name}
          isLoading={props.busy}
          onClick={props.onClaim}
        />
      ) : (
        <PrimaryGradientButton
          title={copied ? "Copied!" : "Copy invite link"}
          isDisabled={!code}
          onClick={() => code && void copy(`https://${inviteLink(code)}`)}
        />
      )}
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        disabled={props.busy}
        onClick={props.onDeposit}
      >
        Deposit now as @{props.tag}
      </button>
    </>
  )
}
