import { useEffect } from "react"
import { AccessibilityInfo, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ToastProps {
  message: string
  icon?: IconName
}

/**
 * A capsule that confirms what just happened, the web's `Toast`: a check and a few words, in the
 * page's color on the primary text's, so it reads dark on a light page and light on a dark one.
 * VoiceOver and TalkBack say it as it shows.
 */
export function Toast({ message, icon = "check" }: ToastProps) {
  const styles = useStyles()
  const { color } = usePalette()
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message)
  }, [message])
  return (
    <View style={styles.toast} accessible accessibilityRole="alert" accessibilityLabel={message}>
      <Icon name={icon} size={size.noteIcon} color={color.canvas} />
      <Text variant="bodyBold" style={{ color: color.canvas }}>
        {message}
      </Text>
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
    backgroundColor: color.textPrimary,
  },
}))
