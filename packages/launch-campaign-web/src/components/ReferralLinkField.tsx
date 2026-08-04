import { Icon } from "@obsidion/web-ds"
import { INVITE } from "../copy"

export interface ReferralLinkFieldProps {
  /** Shown without its scheme; the full link is what gets copied. */
  label: string
  copied: boolean
  onCopy: () => void
}

/** Read-only referral link with an inline copy affordance that confirms with a check. */
export function ReferralLinkField({ label, copied, onCopy }: ReferralLinkFieldProps) {
  return (
    <div className="lc-referral">
      <span className="lc-referral__label">{INVITE.fieldLabel}</span>
      <div className="lc-referral__box">
        <span className="lc-referral__value">{label}</span>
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
