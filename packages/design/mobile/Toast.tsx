import { View } from "react-native"
import { Announced } from "./Announced"
import { Icon } from "./Icon"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ToastProps {
  message: string
}

/**
 * A capsule that confirms what just happened, the web's `Toast`: a check and a few words, dark on
 * a light page and light on a dark one. VoiceOver and TalkBack say it as it shows.
 */
export function Toast({ message }: ToastProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={styles.toast} accessibilityRole="alert">
      <Icon name="check" size={size.noteIcon} color={color.toastText} />
      <Announced variant="bodyBold" style={styles.words}>
        {message}
      </Announced>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  toast: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: space[8],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
    backgroundColor: color.toast,
  },
  words: { flexShrink: 1, color: color.toastText },
}))
