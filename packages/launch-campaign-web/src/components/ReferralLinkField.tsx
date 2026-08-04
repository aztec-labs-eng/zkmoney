import { Icon } from "@obsidion/web-ds"
import { INVITE } from "../copy"

export interface ReferralLinkFieldProps {
  link: string
  copied: boolean
  onCopy: () => void
}

/** Read-only referral link with an inline copy affordance that confirms with a check. */
export function ReferralLinkField({ link, copied, onCopy }: ReferralLinkFieldProps) {
  return (
    <div className="lc-referral">
      <span className="lc-referral__label">{INVITE.fieldLabel}</span>
      <div className="lc-referral__box">
        <span className="lc-referral__value">{link.replace(/^https:\/\//, "")}</span>
        <button
          type="button"
          className="lc-referral__copy"
          onClick={onCopy}
          aria-label={copied ? INVITE.copied : INVITE.copy}
        >
          <Icon
            name={copied ? "check" : "copy"}
            size={12}
            color={copied ? "var(--accent-green)" : undefined}
          />
        </button>
      </div>
    </div>
  )
}
