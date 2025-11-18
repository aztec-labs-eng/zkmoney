import React from "react"
import { TouchableOpacity, StyleSheet } from "react-native"
import { useCopyText } from "../hooks"
import { Icon, icons } from "./ui"
import { colors, spacing } from "../theme"

interface CopyButtonProps {
  text: string
  isDarkMode?: boolean
}

export const CopyButton: React.FC<CopyButtonProps> = ({ text, isDarkMode = false }) => {
  const { copied, copyText } = useCopyText()

  const handleCopy = async () => {
    await copyText(text)
  }

  return (
    <TouchableOpacity
      style={[styles.button, isDarkMode ? styles.buttonDark : styles.buttonLight]}
      onPress={handleCopy}
    >
      <Icon
        {...(copied ? icons.check : icons.copy)}
        size={14}
        color={
          copied
            ? colors.success
            : isDarkMode
            ? colors.dark.textTertiary
            : colors.light.textSecondary
        }
      />
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  button: {
    marginLeft: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: 6,
    justifyContent: "center",
    alignItems: "center",
  },
  buttonLight: {
    backgroundColor: colors.light.cardSecondary,
  },
  buttonDark: {
    backgroundColor: colors.dark.cardSecondary,
  },
})
