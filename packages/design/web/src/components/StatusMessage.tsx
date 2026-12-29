import { ProgressSpinner } from "./Effects"
import { Icon } from "./Icon"

export interface StatusMessageProps {
  /** `"spinner"` for a wait that ends on its own; an icon name for a disc in its place. */
  lead: "spinner" | string
  title: string
  body: string
  /** A pill under the words that turns while the page keeps looking, as "Still checking". */
  checking?: string
}

/** A page's one message, centered: a spinner or an icon disc over a title and a line under it. */
export function StatusMessage({ lead, title, body, checking }: StatusMessageProps) {
  return (
    <div className="zkm-status-message" role="status">
      {lead === "spinner" ? (
        <ProgressSpinner
          progress={0.25}
          size={48}
          thickness={4}
          gradient
          spin
          color="var(--surface-raised)"
        />
      ) : (
        <span className="zkm-status-message__icon">
          <Icon name={lead} size={26} />
        </span>
      )}
      <div className="zkm-status-message__text">
        <p className="zkm-status-message__title">{title}</p>
        <p className="zkm-status-message__body">{body}</p>
      </div>
      {checking && (
        <span className="zkm-status-message__checking">
          <ProgressSpinner
            progress={0.25}
            size={16}
            thickness={2.5}
            gradient
            spin
            color="var(--surface-raised)"
          />
          {checking}
        </span>
      )}
    </div>
  )
}
