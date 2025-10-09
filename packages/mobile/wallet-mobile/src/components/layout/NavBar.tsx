import React from "react"
import { View, Text, TouchableOpacity, ScrollView, Image, StyleSheet } from "react-native"
import { Icon, icons } from "../ui"
import { colors, spacing, fontSize, fontWeight, layout, shadows } from "../../theme"

// Menu items with their corresponding icons
const MenuItems = [
  { id: "home", label: "Home", icon: icons.home },
  { id: "transactions", label: "Transactions", icon: icons.document },
  { id: "apps", label: "Apps", icon: icons.apps },
  { id: "addressbook", label: "Address Book", icon: icons.book },
  { id: "email_payments", label: "Email Payments", icon: icons.mail },
  { id: "identity", label: "Identity", icon: icons.person },
  { id: "note_discovery", label: "Note Discovery", icon: icons.search },
  { id: "settings", label: "Settings", icon: icons.settings },
]

interface NavBarProps {
  isOpen: boolean
  onClose: () => void
  selectedPage: string
  onPageSelect: (page: string) => void
}

export const NavBar: React.FC<NavBarProps> = ({ isOpen, onClose, selectedPage, onPageSelect }) => {
  if (!isOpen) return null

  // Use local assets to avoid Metro resolution issues
  const obsidionLogoDark = require("../../../assets/wallet-logo-text-dark.png")

  return (
    <>
      {/* Overlay */}
      <TouchableOpacity style={styles.overlay} onPress={onClose} activeOpacity={1} />

      {/* Sidebar */}
      <View style={styles.sidebar}>
        <View style={styles.container}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.logoSection}>
              <Image source={obsidionLogoDark} style={styles.logo} resizeMode="contain" />
              <Text style={styles.alphaTag}>alpha</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeButton}>
              <Icon {...icons.back} size={20} color={colors.light.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* Navigation Items */}
          <ScrollView style={styles.menuScroll} showsVerticalScrollIndicator={false}>
            {MenuItems.map((item) => (
              <TouchableOpacity
                key={item.id}
                style={[styles.menuItem, selectedPage === item.id && styles.menuItemActive]}
                onPress={() => {
                  onPageSelect(item.id)
                  onClose()
                }}
              >
                <View style={styles.iconContainer}>
                  <Icon
                    {...item.icon}
                    size={20}
                    color={selectedPage === item.id ? colors.primary : colors.light.text}
                  />
                </View>
                <Text
                  style={[
                    styles.menuItemText,
                    selectedPage === item.id && styles.menuItemTextActive,
                  ]}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Bottom Links */}
          <View style={styles.bottomLinks}>
            <TouchableOpacity style={styles.bottomLinkItem}>
              <View style={styles.iconContainer}>
                <Icon {...icons.document} size={20} color={colors.light.text} />
              </View>
              <Text style={styles.bottomLinkText}>Docs</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.bottomLinkItem}>
              <View style={styles.iconContainer}>
                <Icon {...icons.document} size={20} color={colors.light.text} />
              </View>
              <Text style={styles.bottomLinkText}>Legal</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    zIndex: 1000,
  },
  sidebar: {
    position: "absolute",
    top: 0,
    left: 0,
    bottom: 0,
    width: layout.sidebarWidth,
    backgroundColor: colors.white,
    zIndex: 1001,
    ...shadows["2xl"],
  },
  container: {
    flex: 1,
    flexDirection: "column",
  },
  header: {
    height: layout.headerHeight,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.light.border,
  },
  logoSection: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: spacing.lg,
  },
  logo: {
    width: 96,
    height: 24,
  },
  alphaTag: {
    fontSize: fontSize.xs,
    color: colors.light.textSecondary,
    marginLeft: spacing.sm,
    marginTop: 6,
  },
  closeButton: {
    padding: spacing.sm,
    borderRadius: 8,
  },
  menuScroll: {
    flex: 1,
    padding: spacing.lg,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: 8,
    marginBottom: spacing.sm,
  },
  menuItemActive: {
    backgroundColor: colors.light.cardSecondary,
  },
  iconContainer: {
    width: 24,
    marginRight: spacing.md,
    alignItems: "center",
  },
  menuItemText: {
    fontSize: fontSize.base,
    flex: 1,
    color: colors.light.text,
  },
  menuItemTextActive: {
    color: colors.primary,
    fontWeight: fontWeight.semibold,
  },
  bottomLinks: {
    borderTopWidth: 1,
    borderTopColor: colors.light.border,
    padding: spacing.lg,
  },
  bottomLinkItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  bottomLinkText: {
    fontSize: fontSize.base,
    color: colors.light.text,
    flex: 1,
  },
})
