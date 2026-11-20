/** The potato: a lumpy brown blob, drawn here so no emoji font decides how it looks. */
import copy from "./PotatoIcon.copy"
import styles from "./PotatoIcon.module.css"

export function PotatoIcon({
  size,
  heat = "none",
}: {
  size: number
  /** How hard it shakes: a running timer, and its last seconds. */
  heat?: "none" | "warm" | "hot"
}) {
  return (
    <svg
      className={`${styles.potato} ${styles[heat]}`}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={copy.label}
    >
      <defs>
        <radialGradient id="potato-skin" cx="38%" cy="32%" r="75%">
          <stop offset="0%" stopColor="#e3b06a" />
          <stop offset="60%" stopColor="#b9773a" />
          <stop offset="100%" stopColor="#7d4a1f" />
        </radialGradient>
      </defs>
      <path
        d="M14 36c-4-12 4-24 18-26 12-2 22 4 24 14 2 9-2 20-12 25-11 5-26 1-30-13z"
        fill="url(#potato-skin)"
      />
      <circle cx="24" cy="26" r="1.8" fill="#6b3d17" />
      <circle cx="38" cy="22" r="1.4" fill="#6b3d17" />
      <circle cx="44" cy="36" r="1.9" fill="#6b3d17" />
      <circle cx="30" cy="42" r="1.5" fill="#6b3d17" />
      <circle cx="21" cy="37" r="1.2" fill="#6b3d17" />
    </svg>
  )
}
