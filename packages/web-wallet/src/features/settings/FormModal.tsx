import type { ReactNode } from "react"
import { TopNavIconButton } from "@obsidion/web-ds"

/** Overlay + card for the Settings sub-modals (Feedback, Report a bug, logout confirm). */
export function FormModal(props: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="ww-modal-overlay" onClick={props.onClose}>
      <div
        className="ww-modal ww-settings-form"
        role="dialog"
        aria-label={props.title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ww-settings-form__header">
          <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
            {props.title}
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={props.onClose} />
        </div>
        {props.children}
      </div>
    </div>
  )
}

/** Inline submit-failure notice; the form keeps the user's text. */
export function FormError({ children }: { children: string }) {
  return (
    <div className="ww-settings-form__error" role="alert">
      {children}
    </div>
  )
}
