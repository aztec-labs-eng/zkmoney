/** A spinning ring; with `stop`, a square in its centre marks work the user can stop. */
export function StopSpinner({ size = 20, stop = false }: { size?: number; stop?: boolean }) {
  const strokeWidth = Math.max(1.5, size * 0.1)
  const r = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * r
  const square = Math.round(size * 0.34)
  return (
    <span className="ww-stop-spinner" style={{ width: size, height: size }} aria-hidden>
      <svg
        className="zkm-spinner-icon"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        fill="none"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${circumference * 0.75} ${circumference * 0.25}`}
        />
      </svg>
      {stop && (
        <span className="ww-stop-spinner__square" style={{ width: square, height: square }} />
      )}
    </span>
  )
}
