// Retriable error state — distinct from "not receiving" (404). `onRetry`
// re-runs the resolve without a full reload. Omit `onRetry` for non-retriable
// errors (e.g. a config error).
export function ErrorState({
  onRetry,
  title = "Something went wrong",
  message = "We couldn’t reach the network. Please try again.",
}: {
  onRetry?: () => void
  title?: string
  message?: string
}) {
  return (
    <section className="state" role="alert">
      <p className="handle">{title}</p>
      <p className="muted">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </section>
  )
}
