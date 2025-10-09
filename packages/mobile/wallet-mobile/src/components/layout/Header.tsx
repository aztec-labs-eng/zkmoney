import React from "react"
import { View, Text, TouchableOpacity, StyleSheet } from "react-native"
import { useAztecContext } from "@obsidion/front-core"
import { Icon, icons } from "../ui"
import { colors, spacing, fontSize, layout } from "../../theme"

interface HeaderProps {
  onMenuPress: () => void
  isDarkMode: boolean
  onThemeToggle: () => void
}

export const Header: React.FC<HeaderProps> = ({ onMenuPress, isDarkMode, onThemeToggle }) => {
  const { currentNetwork } = useAztecContext()

  return (
    <View style={[styles.header, isDarkMode ? styles.headerDark : styles.headerLight]}>
      <View style={styles.leftSection}>
        <TouchableOpacity onPress={onMenuPress} style={styles.iconButton}>
          <Icon
            {...icons.menu}
            size={24}
            color={isDarkMode ? colors.dark.textSecondary : colors.light.textSecondary}
          />
        </TouchableOpacity>

        {/* Obsidion Logo */}
        <View style={styles.logoContainer}>
          <Text style={styles.logoText}>OBSIDION</Text>
        </View>
      </View>

      <View style={styles.rightSection}>
        {/* Network Selector */}
        <TouchableOpacity
          style={[
            styles.networkButton,
            isDarkMode ? styles.networkButtonDark : styles.networkButtonLight,
          ]}
        >
          <View style={styles.networkIndicator} />
          <Text
            style={[
              styles.networkText,
              isDarkMode ? styles.networkTextDark : styles.networkTextLight,
            ]}
          >
            {currentNetwork ? currentNetwork.displayName : "Unknown Network"}
          </Text>
          <Text style={[styles.chevron, isDarkMode ? styles.chevronDark : styles.chevronLight]}>
            ▼
          </Text>
        </TouchableOpacity>

        {/* Theme Toggle */}
        <TouchableOpacity onPress={onThemeToggle} style={styles.iconButton}>
          <Icon
            {...(isDarkMode ? icons.sun : icons.moon)}
            size={20}
            color={isDarkMode ? colors.dark.textSecondary : colors.light.textSecondary}
          />
        </TouchableOpacity>

        {/* Notifications */}
        <TouchableOpacity style={styles.iconButton}>
          <Icon
            {...icons.notifications}
            size={20}
            color={isDarkMode ? colors.dark.textSecondary : colors.light.textSecondary}
          />
          <View style={styles.badge}>
            <Text style={styles.badgeText}>0</Text>
          </View>
        </TouchableOpacity>

        {/* Settings */}
        <TouchableOpacity style={styles.iconButton}>
          <Icon
            {...icons.settings}
            size={20}
            color={isDarkMode ? colors.dark.textSecondary : colors.light.textSecondary}
          />
        </TouchableOpacity>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  header: {
    height: layout.headerHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
  },
  headerLight: {
    backgroundColor: colors.white,
    borderBottomColor: colors.light.border,
  },
  headerDark: {
    backgroundColor: colors.dark.card,
    borderBottomColor: colors.dark.border,
  },
  leftSection: {
    flexDirection: "row",
    alignItems: "center",
  },
  rightSection: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.lg,
  },
  iconButton: {
    padding: spacing.sm,
    borderRadius: 8,
    position: "relative",
  },
  logoContainer: {
    marginLeft: spacing.sm,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  logoText: {
    fontSize: fontSize.sm,
    fontWeight: "bold",
    color: colors.primary,
  },
  networkButton: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 8,
    borderWidth: 1,
  },
  networkButtonLight: {
    backgroundColor: colors.light.cardSecondary,
    borderColor: colors.light.border,
  },
  networkButtonDark: {
    backgroundColor: colors.dark.cardSecondary,
    borderColor: colors.dark.border,
  },
  networkIndicator: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.success,
    marginRight: spacing.sm,
  },
  networkText: {
    fontSize: fontSize.sm,
    marginRight: spacing.sm,
  },
  networkTextLight: {
    color: colors.light.text,
  },
  networkTextDark: {
    color: colors.dark.textSecondary,
  },
  chevron: {
    fontSize: fontSize.xs,
  },
  chevronLight: {
    color: colors.light.textSecondary,
  },
  chevronDark: {
    color: colors.dark.textTertiary,
  },
  badge: {
    position: "absolute",
    top: 4,
    right: 4,
    backgroundColor: colors.error,
    borderRadius: 8,
    minWidth: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: fontSize.xs,
    color: colors.white,
    fontWeight: "bold",
  },
})
