import { ActionMenu } from "./ActionMenu"
import { Icon } from "./Icon"
import type { TransactionRowAction } from "./ActivityListRow"

export function ActivityRowMenu({
  label,
  actions,
}: {
  label: string
  actions: TransactionRowAction[]
}) {
  return (
    <ActionMenu
      label={`Actions for ${label}`}
      actions={actions}
      renderTrigger={(props) => (
        <button
          {...props}
          type="button"
          className="zkm-btn-reset zkm-activity-row__more"
          aria-label={`More actions for ${label}`}
        >
          <Icon name="ellipsis-vertical" size={20} />
        </button>
      )}
    />
  )
}
