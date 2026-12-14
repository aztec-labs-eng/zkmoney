import type { ReactNode } from "react"
import { SheetHead, TopNavIconButton } from "@obsidion/web-ds"
import { CornerButton } from "../flow/CornerButton/CornerButton"
import copy from "../flow/CornerButton/CornerButton.copy"

/**
 * The top row of a sheet with a small title: back, the title, and close, the title's first line
 * centered on the buttons. `corner` takes the flow cards' smaller discs.
 */
export function SheetHeader({
  title,
  onBack,
  onClose,
  backLabel = copy.back,
  closeLabel = copy.close,
  align,
  aside,
  corner,
  lineHeight,
  titleId,
  className,
}: {
  title?: ReactNode
  onBack?: () => void
  onClose?: () => void
  backLabel?: string
  closeLabel?: string
  align?: "center" | "start"
  aside?: ReactNode
  corner?: boolean
  lineHeight?: number
  titleId?: string
  className?: string
}) {
  const control = (kind: "back" | "close", onClick: (() => void) | undefined, label: string) =>
    onClick &&
    (corner ? (
      <CornerButton kind={kind} label={label} onClick={onClick} />
    ) : (
      <TopNavIconButton
        variant="sheet"
        icon={kind === "back" ? "arrow-left" : "x"}
        ariaLabel={label}
        onClick={onClick}
      />
    ))
  return (
    <SheetHead
      title={title}
      back={control("back", onBack, backLabel)}
      close={control("close", onClose, closeLabel)}
      align={align}
      aside={aside}
      controlSize={corner ? 30 : 40}
      lineHeight={lineHeight}
      titleId={titleId}
      className={className}
    />
  )
}
