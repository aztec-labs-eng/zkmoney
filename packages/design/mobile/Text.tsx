import { Text as NativeText, type TextProps } from "react-native"
import { color, type } from "./tokens"

export type TextVariant = keyof typeof type

const tones = {
  primary: color.textPrimary,
  secondary: color.textSecondary,
  /** The lead under a title on a page with no shell. */
  lead: color.textLead,
  muted: color.textMuted,
  white: color.white,
  bad: color.bad,
  warn: color.warn,
  good: color.good,
  dark: color.qrDark,
} as const

export type TextTone = keyof typeof tones

export interface DsTextProps extends TextProps {
  variant?: TextVariant
  tone?: TextTone
  align?: "left" | "center" | "right"
}

/** Text in one of the type scale's styles and one of the text colors. */
export function Text({ variant = "body", tone = "primary", align, style, ...text }: DsTextProps) {
  return (
    <NativeText
      {...text}
      style={[type[variant], { color: tones[tone] }, align && { textAlign: align }, style]}
    />
  )
}
