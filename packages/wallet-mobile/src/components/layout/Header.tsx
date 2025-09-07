import React from "react"
import { View, Text, StyleSheet, TouchableOpacity, Image } from "react-native"

interface HeaderProps {
  onMenuPress: () => void
  isDarkMode: boolean
  onThemeToggle: () => void
}

export const Header: React.FC<HeaderProps> = ({ onMenuPress, isDarkMode, onThemeToggle }) => {
  // Use local assets to avoid Metro resolution issues
  const obsidionLogoDark = require("../../../assets/wallet-logo-text-dark.png")
  const obsidionLogoLight = require("../../../assets/wallet-logo-text-light.png")
  const obsidionLogo = isDarkMode ? obsidionLogoLight : obsidionLogoDark

  return (
    <View style={[styles.header, isDarkMode && styles.headerDark]}>
      <View style={styles.leftSection}>
        <TouchableOpacity onPress={onMenuPress} style={styles.menuButton}>
          <Text style={[styles.menuIcon, isDarkMode && styles.iconDark]}>☰</Text>
        </TouchableOpacity>

        {/* Obsidion Logo */}
        <View style={styles.logoContainer}>
          <Image source={obsidionLogo} style={styles.logoImage} resizeMode="contain" />
        </View>
      </View>

      <View style={styles.rightSection}>
        {/* Network Selector */}
        <TouchableOpacity style={[styles.networkButton, isDarkMode && styles.networkButtonDark]}>
          <Text style={[styles.networkDot, { backgroundColor: "#10b981" }]}>●</Text>
          <Text style={[styles.networkText, isDarkMode && styles.networkTextDark]}>
            Local Development
          </Text>
          <Text style={[styles.chevron, isDarkMode && styles.chevronDark]}>▼</Text>
        </TouchableOpacity>

        {/* Theme Toggle */}
        <TouchableOpacity onPress={onThemeToggle} style={styles.themeButton}>
          <Text style={[styles.themeIcon, isDarkMode && styles.iconDark]}>
            {isDarkMode ? "☀️" : "🌙"}
          </Text>
        </TouchableOpacity>

        {/* Notifications */}
        <TouchableOpacity style={styles.notificationButton}>
          <Text style={[styles.notificationIcon, isDarkMode && styles.iconDark]}>🔔</Text>
          <View style={styles.notificationBadge}>
            <Text style={styles.badgeText}>0</Text>
          </View>
        </TouchableOpacity>

        {/* Settings */}
        <TouchableOpacity style={styles.settingsButton}>
          <Text style={[styles.settingsIcon, isDarkMode && styles.iconDark]}>⚙️</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  header: {
    height: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e5e7eb",
  },
  headerDark: {
    backgroundColor: "#1f2937",
    borderBottomColor: "#374151",
  },
  leftSection: {
    flexDirection: "row",
    alignItems: "center",
  },
  menuButton: {
    padding: 8,
    borderRadius: 8,
    marginRight: 8,
  },
  menuIcon: {
    fontSize: 24,
    color: "#6b7280",
  },
  logoContainer: {
    marginLeft: 8,
  },
  logoImage: {
    width: 120,
    height: 32,
  },
  logoFallback: {
    fontSize: 18,
    fontWeight: "bold",
    color: "#1f2937",
  },
  logoFallbackDark: {
    color: "#f9fafb",
  },
  iconDark: {
    color: "#d1d5db",
  },
  rightSection: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  networkButton: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#f9fafb",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  networkButtonDark: {
    backgroundColor: "#374151",
    borderColor: "#4b5563",
  },
  networkDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 8,
  },
  networkText: {
    fontSize: 14,
    color: "#374151",
    marginRight: 8,
  },
  networkTextDark: {
    color: "#d1d5db",
  },
  chevron: {
    fontSize: 12,
    color: "#6b7280",
  },
  chevronDark: {
    color: "#9ca3af",
  },
  themeButton: {
    padding: 8,
    borderRadius: 8,
  },
  themeIcon: {
    fontSize: 20,
  },
  notificationButton: {
    padding: 8,
    borderRadius: 8,
    position: "relative",
  },
  notificationIcon: {
    fontSize: 20,
    color: "#6b7280",
  },
  notificationBadge: {
    position: "absolute",
    top: 4,
    right: 4,
    backgroundColor: "#ef4444",
    borderRadius: 8,
    minWidth: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 10,
    color: "#ffffff",
    fontWeight: "bold",
  },
  settingsButton: {
    padding: 8,
    borderRadius: 8,
  },
  settingsIcon: {
    fontSize: 20,
    color: "#6b7280",
  },
})
