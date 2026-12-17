import { useId } from "react"

/**
 * Aztec's symbol in its brand gradient on the brand's ink disc, or its paper disc in the light theme,
 * as the held mark of Investments' stack.
 */
export function AztecMark({ size = 58 }: { size?: number }) {
  const gradient = `zkm-aztec-mark-${useId().replace(/:/g, "")}`
  return (
    <svg className="zkm-aztec-mark" viewBox="0 0 58 58" width={size} height={size} aria-hidden>
      <circle cx="29" cy="29" r="29" style={{ fill: "var(--surface-aztec-mark)" }} />
      <g transform="translate(14.5 14.5) scale(0.14)">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M103.581 0L207.161 103.581L103.581 207.161L0 103.581L103.581 0ZM103.581 25.896L181.266 103.581L103.581 181.267L25.8951 103.581L103.581 25.896ZM155.371 103.579L103.581 51.7883L51.7903 103.579L103.581 155.369L155.371 103.579ZM129.476 103.579L103.581 77.6843L77.6854 103.579L103.581 129.475L129.476 103.579Z"
          fill={`url(#${gradient})`}
        />
      </g>
      <defs>
        <linearGradient
          id={gradient}
          x1="686.942"
          y1="675.069"
          x2="381.322"
          y2="-139.904"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FFF9F2" />
          <stop offset="0.326923" stopColor="#F8F1E7" />
          <stop offset="0.721154" stopColor="#E3FF9B" />
          <stop offset="1" stopColor="#9DF201" />
        </linearGradient>
      </defs>
    </svg>
  )
}
