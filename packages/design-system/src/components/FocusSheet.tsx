import type { ReactNode } from "react"
import { TopNavIconButton } from "./NavBars"
import { SheetHead } from "./SheetHead"

export interface FocusSheetProps {
  title: ReactNode
  /** A line under the title, such as a request's note. */
  description?: ReactNode
  /** The thing the sheet is about, such as an amount, in a filled box. */
  focus: ReactNode
  /** Lines between the box and the buttons, such as a notice or an error. */
  children?: ReactNode
  /** The sheet's buttons, stacked. */
  actions: ReactNode
  onClose?: () => void
  onBack?: () => void
}

/**
 * Body of a sheet built around one thing: the controls' row, a title with an optional line under
 * it, the focus box and the buttons. Transparent: the host dialog draws the card.
 */
export function FocusSheet({
  title,
  description,
  focus,
  children,
  actions,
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
      <div className="zkm-focus-sheet__focus">{focus}</div>
      {children}
      <div className="zkm-focus-sheet__actions">{actions}</div>
    </div>
  )
}

export interface FocusAmountProps {
  amount: ReactNode
  /** A line under the amount, such as the balance. */
  caption?: ReactNode
  /** Marks the caption as loading. */
  captionBusy?: boolean
}

/** A focus box's amount, with a quiet line under it. */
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
