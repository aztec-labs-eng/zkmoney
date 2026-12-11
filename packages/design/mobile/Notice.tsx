import { useEffect, useRef, useState, type ReactNode } from "react"
import { Animated, Easing, View } from "react-native"
import { Disc, type DiscProps } from "./Disc"
import type { IconName } from "./Icon"
import { useReduceMotion } from "./reduceMotion"
import { GradientRing, GradientSpinner } from "./Spinner"
import { lightPath } from "./sweep"
import { Text } from "./Text"
import { motion, radius, size, skeleton, space } from "./tokens"
import { themedStyles } from "./theme"

export interface NoticeProps {
  icon: IconName
  /** The disc's: `control` for news, `warn` for a wait, `bad` for a failure, `brand` for a success. */
  tone?: DiscProps["tone"]
  title: string
  body?: string
  /** A few words at the title's end, such as how long a wait has run. */
  aside?: string
  /** What it says still runs: a spinner takes the disc's icon's place. */
  busy?: boolean
  /** With `busy`, how far what runs has come, from 0 to 1: a ring that fills takes the spinner's place. */
  progress?: number
  /** A slimmer tile with smaller words, for a notice that sits over a page's own content. */
  compact?: boolean
  /** A light runs along the tile's foot while what it says runs. It does not show under Reduce Motion. */
  sweep?: boolean
  /** Its disc over its words, all centered, as the status under a sheet's centered head. */
  center?: boolean
  /** The actions it offers, under its words. */
  children?: ReactNode
}

/** A tile that says what happened or what runs: a disc, a title, a line, and the actions it offers. */
export function Notice({
  icon,
  tone = "control",
  title,
  body,
  aside,
  busy,
  progress,
  compact,
  sweep,
  center,
  children,
}: NoticeProps) {
  const styles = useStyles()
  const mark = compact ? size.noticeMark : size.rowMark
  return (
    <View
      style={[
        styles.notice,
        compact && styles.compact,
        sweep && styles.clipped,
        center && styles.centerNotice,
      ]}
    >
      <View
        style={[styles.row, compact && styles.compactRow, center && styles.centerRow]}
        accessible
        accessibilityLabel={[title, aside, body].filter(Boolean).join(", ")}
        accessibilityState={{ busy }}
        accessibilityValue={
          busy && progress !== undefined
            ? { min: 0, max: 100, now: Math.round(progress * 100) }
            : undefined
        }
      >
        {busy ? (
          <View style={[styles.spinning, { width: mark, height: mark }]}>
            {progress === undefined ? (
              <GradientSpinner size={size.rowGlyph} />
            ) : (
              <GradientRing size={size.rowGlyph} progress={progress} />
            )}
          </View>
        ) : (
          <Disc icon={icon} tone={tone} size={mark} />
        )}
        <View style={[styles.words, !body && styles.titleOnly, center && styles.centerWords]}>
          <View style={[styles.head, center && styles.centerHead]}>
            <Text
              variant={compact ? "label" : "heading"}
              align={center ? "center" : undefined}
              style={center ? undefined : styles.title}
            >
              {title}
            </Text>
            {aside && (
              <Text variant="caption" tone="secondary">
                {aside}
              </Text>
            )}
          </View>
          {body && (
            <Text
              variant={compact ? "caption" : "body"}
              tone="secondary"
              align={center ? "center" : undefined}
            >
              {body}
            </Text>
          )}
        </View>
      </View>
      {children}
      {sweep && <Sweep />}
    </View>
  )
}

/** The light along a running notice's foot: it crosses from the left edge to the right, again and again. */
function Sweep() {
  const styles = useStyles()
  const still = useReduceMotion()
  const [width, setWidth] = useState(0)
  const progress = useRef(new Animated.Value(0)).current
  const moving = !still && width > 0
  useEffect(() => {
    if (!moving) return
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: motion.noticeSweep,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    )
    loop.start()
    return () => {
      loop.stop()
      progress.setValue(0)
    }
  }, [moving, progress])
  const path = lightPath(width, skeleton.light)
  return (
    <View
      pointerEvents="none"
      style={styles.track}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {moving && (
        <Animated.View
          style={[
            styles.light,
            {
              width: path.width,
              transform: [
                {
                  translateX: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [path.from, path.to],
                  }),
                },
              ],
            },
          ]}
        />
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  notice: {
    gap: space[16],
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  compact: { gap: space[12], paddingVertical: space[12] },
  clipped: { overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  compactRow: { alignItems: "center" },
  centerNotice: { alignItems: "center" },
  centerRow: { flexDirection: "column", alignItems: "center", alignSelf: "stretch", gap: space[8] },
  centerWords: { flex: 0, alignSelf: "stretch" },
  centerHead: { justifyContent: "center" },
  spinning: {
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.control,
  },
  words: { flex: 1, gap: space[2] },
  titleOnly: { alignSelf: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: space[8] },
  title: { flex: 1 },
  track: { position: "absolute", left: 0, right: 0, bottom: 0, height: size.noticeSweep },
  light: {
    position: "absolute",
    top: 0,
    bottom: 0,
    borderRadius: radius.full,
    backgroundColor: color.action,
    backgroundImage: gradient.brand,
  },
}))
