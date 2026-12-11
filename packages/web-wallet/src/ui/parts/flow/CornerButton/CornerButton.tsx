import { TopNavIconButton } from "@obsidion/web-ds"
import copy from "./CornerButton.copy"

/** A flow card's back or close button. */
export function CornerButton({
  kind,
  label,
  onClick,
}: {
  kind: "back" | "close"
  /** Defaults to "Back" or "Close". */
  label?: string
  onClick: () => void
}) {
  return (
    <TopNavIconButton
      variant="sheet"
      icon={kind === "back" ? "arrow-left" : "x"}
      ariaLabel={label ?? copy[kind]}
      onClick={onClick}
    />
  )
}
