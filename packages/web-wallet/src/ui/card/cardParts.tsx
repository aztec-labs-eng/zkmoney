import { InfoBox, ScreenNavBar } from "@obsidion/web-ds"
import { cardErrorWords } from "@obsidion/wallet-features/card/cardView"
import { useCallback, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import styles from "./card.module.css"

export const CARD_PATH = "/card"

/** A card screen: a title bar that goes back to the card home, and its body. */
export function CardScreen({
  title,
  children,
  backTo = CARD_PATH,
}: {
  title: string
  children: ReactNode
  backTo?: string | null
}) {
  const navigate = useNavigate()
  return (
    <div className={styles.screen} data-testid="card-screen">
      <ScreenNavBar
        title={title}
        onLeading={backTo === null ? undefined : () => navigate(backTo)}
      />
      <div className={styles.body}>{children}</div>
    </div>
  )
}

/** A failure in the words of the card client or the service, never replaced by empty data. */
export function ErrorNote({ message }: { message: string | undefined }) {
  if (!message) return null
  return (
    <div data-testid="card-error">
      <InfoBox tone="alert">{message}</InfoBox>
    </div>
  )
}

export function Note({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId}>
      <InfoBox>{children}</InfoBox>
    </div>
  )
}

/** A labelled text field. */
export function Field({
  label,
  value,
  onChange,
  testId,
  placeholder,
  inputMode,
}: {
  label: string
  value: string
  onChange(value: string): void
  testId: string
  placeholder?: string
  inputMode?: "decimal" | "text"
}) {
  return (
    <label className={styles.field}>
      <span className={styles.label}>{label}</span>
      <input
        className={styles.input}
        data-testid={testId}
        value={value}
        inputMode={inputMode ?? "text"}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}

export function Row({
  label,
  value,
  testId,
}: {
  label: string
  value: ReactNode
  testId?: string
}) {
  return (
    <div className={styles.row} data-testid={testId}>
      <span className={styles.label}>{label}</span>
      <span className={styles.value}>{value}</span>
    </div>
  )
}

export interface Action<A extends unknown[]> {
  run(...args: A): Promise<void>
  busy: boolean
  error: string | undefined
  done: boolean
}

/**
 * Runs one async action of a screen and tracks it: busy while it runs, the client's own message when it fails,
 * done once it succeeded. `after` runs on success, such as a reload of the overview.
 */
export function useAction<A extends unknown[]>(
  action: (...args: A) => Promise<unknown>,
  after?: () => void,
): Action<A> {
  const [state, setState] = useState<{ busy: boolean; error?: string; done: boolean }>({
    busy: false,
    done: false,
  })
  const run = useCallback(
    async (...args: A) => {
      setState({ busy: true, done: false })
      try {
        await action(...args)
        setState({ busy: false, done: true })
        after?.()
      } catch (error) {
        setState({
          busy: false,
          done: false,
          error: cardErrorWords(error),
        })
      }
    },
    [action, after],
  )
  return { run, busy: state.busy, error: state.error, done: state.done }
}
