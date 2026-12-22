import { Icon } from "./Icon"

export interface ProfileHeaderAction {
  label: string
  icon: string
  onClick: () => void
}

export interface ProfileHeaderProps {
  name: string
  domain?: string
  subtitle?: string
  actions?: readonly ProfileHeaderAction[]
}

export function ProfileHeader({ name, domain, subtitle, actions = [] }: ProfileHeaderProps) {
  return (
    <div className="zkm-profile-header">
      <div className="zkm-profile-header__identity">
        <span className="zkm-profile-header__avatar" aria-hidden="true">
          <Icon name="user" size={32} />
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
