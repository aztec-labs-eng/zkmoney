import { TopNavIconButton } from "@obsidion/web-ds"
import copy from "./CornerButton.copy"

export function CornerButton({
  kind,
  label,
  onClick,
}: {
  kind: "back" | "close"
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
