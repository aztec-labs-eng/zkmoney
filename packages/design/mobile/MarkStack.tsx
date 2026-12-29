import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import Svg, { Circle } from "react-native-svg"
import { Icon, type IconName } from "./Icon"
import { themedStyles, usePalette } from "./theme"
import { radius, size } from "./tokens"

/** One mark of a stack: a held one's round `art`, `size.stackMark` wide, or a coming one's glyph. */
export type StackMark = { art: ReactNode } | { icon: IconName }

export interface MarkStackProps {
  /** What is held, then what is coming. */
  marks: readonly StackMark[]
  /** What VoiceOver and TalkBack say for the whole stack. */
  label: string
}

/** The most marks a stack shows; the last is the plus for more. */
const MAX_MARKS = 4

/**
 * Overlapping round marks, the first on top: the held ones solid, then the coming ones, dashed,
 * then a plus for more. Never more than four.
 */
export function MarkStack({ marks, label }: MarkStackProps) {
  const styles = useStyles()
  const shown: StackMark[] = [...marks.slice(0, MAX_MARKS - 1), { icon: "plus-line" }]
  return (
    <View style={styles.stack} accessible accessibilityRole="image" accessibilityLabel={label}>
      {shown.map((mark, index) => (
        <View
          key={index}
          style={[styles.slot, index > 0 && styles.under, { zIndex: shown.length - index }]}
        >
          {"art" in mark ? mark.art : <ComingMark icon={mark.icon} />}
        </View>
      ))}
    </View>
  )
}

/** A coming mark's width, its dashed edge included. */
const COMING = size.stackMark + size.stackRim * 2
/** The circle the edge is drawn along, and its 42 dashes, as many as the web's. */
const RADIUS = (size.stackMark + size.stackRim) / 2
const DASH = size.stackRim * 2
const GAP = (2 * Math.PI * RADIUS) / 42 - DASH

/**
 * A glyph on the page's color in a dashed circle. The circle is an SVG, since a React Native dashed
 * border draws longer dashes than the web's.
 */
function ComingMark({ icon }: { icon: IconName }) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={styles.coming}>
      <Svg width={COMING} height={COMING} style={StyleSheet.absoluteFill}>
        <Circle
          cx={COMING / 2}
          cy={COMING / 2}
          r={RADIUS}
          fill="none"
          stroke={color.comingRim}
          strokeWidth={size.stackRim}
          strokeDasharray={[DASH, GAP]}
        />
      </Svg>
      <Icon name={icon} size={size.stackGlyph} color={color.textSecondary} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  stack: { flexDirection: "row" },
  slot: {
    alignItems: "center",
    justifyContent: "center",
    width: size.stackSlot,
    height: size.stackSlot,
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
  under: { marginLeft: -size.stackOverlap },
  coming: {
    alignItems: "center",
    justifyContent: "center",
    width: COMING,
    height: COMING,
    borderRadius: radius.full,
    backgroundColor: color.canvas,
  },
}))
