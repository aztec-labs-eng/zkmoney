export const BREAKPOINTS = {
  phone: 640,
  compact: 960,
  wide: 1180,
} as const

export type Breakpoint = keyof typeof BREAKPOINTS

export const atOrBelow = (breakpoint: Breakpoint) => `(max-width: ${BREAKPOINTS[breakpoint]}px)`
