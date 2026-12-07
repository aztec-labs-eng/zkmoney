import { Icon } from "./Icon"

export interface ProfileHeaderAction {
  label: string
  icon: string
  onClick: () => void
}

export interface ProfileHeaderProps {
  /** The bold part of the identity, as the tag "alex". */
  name: string
  /** Muted after the name, as ".zk.money". */
  domain?: string
  /** A short line under the name, as "Private by default". */
  subtitle?: string
  /** Glass capsules under the identity that share its width, as "Your code" and "Share link". */
  actions?: readonly ProfileHeaderAction[]
}

/** The signed-in account at the head of a page: a 72px brand avatar, the name and its actions. */
export function ProfileHeader({ name, domain, subtitle, actions = [] }: ProfileHeaderProps) {
  return (
    <div className="zkm-profile-header">
      <div className="zkm-profile-header__identity">
        <span className="zkm-profile-header__avatar" aria-hidden="true">
          <Icon name="user-line" size={32} />
        </span>
        <div className="zkm-profile-header__text">
          <span className="zkm-profile-header__name">
            <strong>{name}</strong>
            {domain && <span>{domain}</span>}
          </span>
          {subtitle && <span className="zkm-profile-header__subtitle">{subtitle}</span>}
        </div>
      </div>
      {actions.length > 0 && (
        <div className="zkm-profile-header__actions">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className="zkm-btn-reset zkm-pressable zkm-profile-header__action"
              onClick={action.onClick}
            >
              <Icon name={action.icon} size={18} />
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
