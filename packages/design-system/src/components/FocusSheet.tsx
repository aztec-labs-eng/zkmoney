import type { ReactNode } from "react"
import { TopNavIconButton } from "./NavBars"
import { SheetHead } from "./SheetHead"

export interface FocusSheetProps {
  title: ReactNode
  description?: ReactNode
  focus: ReactNode
  plainFocus?: boolean
  children?: ReactNode
  actions: ReactNode
  actionsRow?: boolean
  footer?: ReactNode
  onClose?: () => void
  onBack?: () => void
}

export function FocusSheet({
  title,
  description,
  focus,
  plainFocus = false,
  children,
  actions,
  actionsRow = false,
  footer,
  onClose,
  onBack,
}: FocusSheetProps) {
  return (
    <div className="zkm-focus-sheet">
      {(onBack || onClose) && (
        <SheetHead
          controlSize={36}
          back={
            onBack && (
              <TopNavIconButton
                variant="sheet"
                icon="arrow-left"
                ariaLabel="Back"
                onClick={onBack}
              />
            )
          }
          close={
            onClose && (
              <TopNavIconButton variant="sheet" icon="x" ariaLabel="Close" onClick={onClose} />
            )
          }
        />
      )}
      <div className="zkm-focus-sheet__titles">
        <h2 className="zkm-focus-sheet__title">{title}</h2>
        {description && <p className="zkm-focus-sheet__description">{description}</p>}
      </div>
      <div
        className={`zkm-focus-sheet__focus${plainFocus ? " zkm-focus-sheet__focus--plain" : ""}`}
      >
        {focus}
      </div>
      {children}
      <div
        className={`zkm-focus-sheet__actions${actionsRow ? " zkm-focus-sheet__actions--row" : ""}`}
      >
        {actions}
      </div>
      {footer && <p className="zkm-focus-sheet__footer">{footer}</p>}
    </div>
  )
}

export interface FocusAmountProps {
  amount: ReactNode
  caption?: ReactNode
  captionBusy?: boolean
}

export function FocusAmount({ amount, caption, captionBusy }: FocusAmountProps) {
  return (
    <>
      <span className="zkm-focus-sheet__amount">{amount}</span>
      {caption && (
        <span className="zkm-focus-sheet__caption" aria-busy={captionBusy}>
          {caption}
        </span>
      )}
    </>
  )
}
