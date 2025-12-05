/**
 * Typography scale and font weights
 */

export const fontSize = {
  "xs": 12, // text-xs
  "sm": 14, // text-sm
  "base": 16, // text-base
  "lg": 18, // text-lg
  "xl": 20, // text-xl
  "2xl": 24, // text-2xl
  "3xl": 30, // text-3xl
  "4xl": 36, // text-4xl
  "5xl": 48, // text-5xl
}

export const fontWeight = {
  normal: "normal" as const,
  medium: "500" as const,
  semibold: "600" as const,
  bold: "700" as const,
}

export const lineHeight = {
  tight: 1.25,
  normal: 1.5,
  relaxed: 1.75,
}

/**
 * Common text styles
 */
export const textStyles = {
  h1: {
    fontSize: fontSize["3xl"],
    fontWeight: fontWeight.bold,
    lineHeight: lineHeight.tight,
  },
  h2: {
    fontSize: fontSize["2xl"],
    fontWeight: fontWeight.bold,
    lineHeight: lineHeight.tight,
  },
  h3: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
    lineHeight: lineHeight.tight,
  },
  h4: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    lineHeight: lineHeight.normal,
  },
  body: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.normal,
    lineHeight: lineHeight.normal,
  },
  bodyLarge: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.normal,
    lineHeight: lineHeight.normal,
  },
  bodySmall: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.normal,
    lineHeight: lineHeight.normal,
  },
  caption: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.normal,
    lineHeight: lineHeight.normal,
  },
  button: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.semibold,
    lineHeight: lineHeight.normal,
  },
  link: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.medium,
    lineHeight: lineHeight.normal,
  },
}
