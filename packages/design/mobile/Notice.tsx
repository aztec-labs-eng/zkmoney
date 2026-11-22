import type { ReactNode } from "react"
import { View } from "react-native"
import { Disc, type DiscProps } from "./Disc"
import type { IconName } from "./Icon"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface NoticeProps {
  icon: IconName
  /** The disc's: `control` for news, `warn` for a wait, `bad` for a failure. */
  tone?: DiscProps["tone"]
  title: string
  body?: string
  /** A few words at the title's end, such as how long a wait has run. */
  aside?: string
  /** What it says still runs: a spinner takes the disc's icon's place. */
  busy?: boolean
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
  children,
}: NoticeProps) {
  const styles = useStyles()
  return (
    <View style={styles.notice}>
      <View
        style={styles.row}
        accessible
        accessibilityLabel={[title, aside, body].filter(Boolean).join(", ")}
        accessibilityState={{ busy }}
      >
        {busy ? (
          <View style={styles.spinning}>
            <GradientSpinner size={size.rowGlyph} />
          </View>
        ) : (
          <Disc icon={icon} tone={tone} size={size.rowMark} />
        )}
        <View style={styles.words}>
          <View style={styles.head}>
            <Text variant="heading" style={styles.title}>
              {title}
            </Text>
            {aside && (
              <Text variant="caption" tone="secondary">
                {aside}
              </Text>
            )}
          </View>
          {body && (
            <Text variant="body" tone="secondary">
              {body}
            </Text>
          )}
        </View>
      </View>
      {children}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  notice: {
    gap: space[16],
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  row: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  spinning: {
    width: size.rowMark,
    height: size.rowMark,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.control,
  },
  words: { flex: 1, gap: space[2] },
  head: { flexDirection: "row", alignItems: "center", gap: space[8] },
  title: { flex: 1 },
}))
