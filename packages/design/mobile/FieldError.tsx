import { View } from "react-native"
import { Announced } from "./Announced"
import { Icon } from "./Icon"
import { size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** The line under a field whose value is wrong: the alert glyph, then what to change. VoiceOver reads it out. */
export function FieldError({ children, center }: { children: string; center?: boolean }) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={[styles.line, center && styles.center]}>
      <Icon name="alert-circle" size={size.fieldErrorIcon} color={color.bad} />
      <Announced
        variant="caption"
        tone="bad"
        align={center ? "center" : undefined}
        style={styles.words}
      >
        {children}
      </Announced>
    </View>
  )
}

const useStyles = themedStyles(() => ({
  line: { flexDirection: "row", alignItems: "flex-start", gap: space[6] },
  center: { justifyContent: "center" },
  words: { flexShrink: 1 },
}))
