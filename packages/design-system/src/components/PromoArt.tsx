import { useId } from "react"

/** The glyphs `PromoArt` draws, as Phosphor's bold link, chart-line-up and qr-code. */
const GLYPHS = {
  link: "M117.18,188.74a12,12,0,0,1,0,17l-5.12,5.12A58.26,58.26,0,0,1,70.6,228h0A58.62,58.62,0,0,1,29.14,127.92L63.89,93.17a58.64,58.64,0,0,1,98.56,28.11,12,12,0,1,1-23.37,5.44,34.65,34.65,0,0,0-58.22-16.58L46.11,144.89A34.62,34.62,0,0,0,70.57,204h0a34.41,34.41,0,0,0,24.49-10.14l5.11-5.12A12,12,0,0,1,117.18,188.74ZM226.83,45.17a58.65,58.65,0,0,0-82.93,0l-5.11,5.11a12,12,0,0,0,17,17l5.12-5.12a34.63,34.63,0,1,1,49,49L175.1,145.86A34.39,34.39,0,0,1,150.61,156h0a34.63,34.63,0,0,1-33.69-26.72,12,12,0,0,0-23.38,5.44A58.64,58.64,0,0,0,150.56,180h.05a58.28,58.28,0,0,0,41.47-17.17l34.75-34.75a58.62,58.62,0,0,0,0-82.91Z",
  chart:
    "M236,208a12,12,0,0,1-12,12H32a12,12,0,0,1-12-12V48a12,12,0,0,1,24,0v99l43.51-43.52a12,12,0,0,1,17,0L128,127l43-43H160a12,12,0,0,1,0-24h40a12,12,0,0,1,12,12v40a12,12,0,0,1-24,0V101l-51.51,51.52a12,12,0,0,1-17,0L96,129,44,181v15H224A12,12,0,0,1,236,208Z",
  qr: "M100,36H56A20,20,0,0,0,36,56v44a20,20,0,0,0,20,20h44a20,20,0,0,0,20-20V56A20,20,0,0,0,100,36ZM96,96H60V60H96Zm4,40H56a20,20,0,0,0-20,20v44a20,20,0,0,0,20,20h44a20,20,0,0,0,20-20V156A20,20,0,0,0,100,136Zm-4,60H60V160H96ZM200,36H156a20,20,0,0,0-20,20v44a20,20,0,0,0,20,20h44a20,20,0,0,0,20-20V56A20,20,0,0,0,200,36Zm-4,60H160V60h36Zm-60,76V148a12,12,0,0,1,24,0v24a12,12,0,0,1-24,0Zm84-8a12,12,0,0,1-12,12H196v32a12,12,0,0,1-12,12H148a12,12,0,0,1,0-24h24V148a12,12,0,0,1,24,0v4h12A12,12,0,0,1,220,164Z",
} as const

export interface PromoArtProps {
  name: keyof typeof GLYPHS
}

/**
 * A glyph cast in brushed metal and tilted, for a `PromoCard`'s corner: a dark copy offset beneath
 * it, a banded fill and a light edge.
 */
export function PromoArt({ name }: PromoArtProps) {
  const id = `zkm-promo-art-${useId().replace(/:/g, "")}`
  const d = GLYPHS[name]
  return (
    <svg className="zkm-promo-art" viewBox="-8 -8 272 280" aria-hidden>
      <defs>
        <linearGradient id={`${id}-fill`} x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0" style={{ stopColor: "var(--promo-metal-1)" }} />
          <stop offset="0.18" style={{ stopColor: "var(--promo-metal-2)" }} />
          <stop offset="0.36" style={{ stopColor: "var(--promo-metal-3)" }} />
          <stop offset="0.52" style={{ stopColor: "var(--promo-metal-4)" }} />
          <stop offset="0.68" style={{ stopColor: "var(--promo-metal-5)" }} />
          <stop offset="0.86" style={{ stopColor: "var(--promo-metal-6)" }} />
          <stop offset="1" style={{ stopColor: "var(--promo-metal-2)" }} />
        </linearGradient>
        <linearGradient id={`${id}-edge`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--promo-metal-1)" }} />
          <stop offset="0.5" style={{ stopColor: "var(--promo-metal-edge)" }} />
          <stop offset="1" style={{ stopColor: "var(--promo-metal-edge-dark)" }} />
        </linearGradient>
      </defs>
      <g transform="rotate(-10 128 128)">
        <path d={d} transform="translate(0 10)" style={{ fill: "var(--promo-metal-shade)" }} />
        <path d={d} fill={`url(#${id}-fill)`} />
        <path d={d} fill="none" stroke={`url(#${id}-edge)`} strokeWidth="5" />
      </g>
    </svg>
  )
}
