/** Layout breakpoints in px, mirroring the --breakpoint-* custom properties in styles.css. */
export const BREAKPOINTS = {
  /** At or below: the phone layout. */
  phone: 640,
  /** At or below: the narrow side navigation, and content too wide for it takes its phone layout. */
  compact: 960,
  /** Above: room for a side rail beside the content. */
  wide: 1180,
} as const

export type Breakpoint = keyof typeof BREAKPOINTS

/** A media query matching viewports at or below `breakpoint`. */
export const atOrBelow = (breakpoint: Breakpoint) => `(max-width: ${BREAKPOINTS[breakpoint]}px)`
