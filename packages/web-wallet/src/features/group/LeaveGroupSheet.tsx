import { Icon, PrimaryGradientButton, SheetDragHandle } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { money } from "./balanceRows"
import { potTitle, type GroupPotSummary } from "./groupPot"

/** What leaving a group does, behind the group home's ··· button. */
export function LeaveGroupSheet({
  name,
  net,
  decimals,
  pot,
  busy,
  onSettle,
  onLeave,
  onClose,
}: {
  name?: string
  /** The viewer's position on the tab: negative when they owe. */
  net: bigint
  decimals: number
  /** The group's open pot. */
  pot?: Pick<GroupPotSummary, "name" | "mine">
  busy: boolean
  onSettle: () => void
  onLeave: () => void
  onClose: () => void
}) {
  const title = `Leave ${name ?? "this group"}?`
  const lines: [string, string][] = [
    ["trash", `${name ?? "This group"} goes from this device`],
    ["message", "The others see that you left"],
  ]
  if (pot && pot.mine > 0n) {
    const held = `Your ${money(pot.mine, decimals)} in ${potTitle(pot.name)}`
    lines.push(["lock", `${held} stays yours: it pays out to you with everyone else's`])
  }
  return (
    <Modal
      variant="bare"
      className="ww-confirm-sheet ww-group-leave"
      label={title}
      onClose={busy ? undefined : onClose}
    >
      <SheetDragHandle opacity={0.2} />
      <h2>{title}</h2>
      {net !== 0n && (
        <div className="ww-group-leave__note">
          {net < 0n ? "You still owe " : "You are still owed "}
          <b>{money(net, decimals, { cents: true })}</b> on the tab. Settle up first, or leave and
          it stays on the tab for the others.
        </div>
      )}
      <div className="ww-group-leave__lines">
        {lines.map(([icon, text]) => (
          <span key={icon}>
            <Icon name={icon} size={18} />
            {text}
          </span>
        ))}
      </div>
      <div className="ww-confirm-sheet__buttons">
        {net !== 0n && (
          <PrimaryGradientButton title="Settle up first" isDisabled={busy} onClick={onSettle} />
        )}
        <PrimaryGradientButton
          title="Leave group"
          buttonStyle="danger"
          isLoading={busy}
          onClick={onLeave}
        />
      </div>
    </Modal>
  )
}
