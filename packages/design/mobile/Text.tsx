import { Text as NativeText, type TextProps } from "react-native"
import { usePalette } from "./theme"
import { type, type Palette } from "./tokens"

export type TextVariant = keyof typeof type

const tones = {
  primary: "textPrimary",
  secondary: "textSecondary",
  /** The lead under a title on a page with no shell. */
  lead: "textLead",
  muted: "textMuted",
  white: "white",
  bad: "bad",
  warn: "warn",
  good: "good",
  dark: "qrDark",
} as const satisfies Record<string, keyof Palette["color"]>

export type TextTone = keyof typeof tones

export interface DsTextProps extends TextProps {
  variant?: TextVariant
  tone?: TextTone
  align?: "left" | "center" | "right"
}

/** Text in one of the type scale's styles and one of the text colors. */
export function Text({ variant = "body", tone = "primary", align, style, ...text }: DsTextProps) {
  const { color } = usePalette()
  return (
    <NativeText
      {...text}
      style={[type[variant], { color: color[tones[tone]] }, align && { textAlign: align }, style]}
    />
  )
}
