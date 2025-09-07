import React from "react"
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Image } from "react-native"

// Mock icons using text/emojis for now (in a real app, you'd use react-native-vector-icons)
const MenuItems = [
  { id: "home", label: "Home", icon: "🏠", active: true },
  { id: "transactions", label: "Transactions", icon: "📝", active: false },
  { id: "apps", label: "Apps", icon: "📱", active: false },
  { id: "addressbook", label: "Address Book", icon: "📖", active: false },
  { id: "email_payments", label: "Email Payments", icon: "📧", active: false },
  { id: "identity", label: "Identity", icon: "🆔", active: false },
  { id: "note_discovery", label: "Note Discovery", icon: "🔍", active: false },
  { id: "settings", label: "Settings", icon: "⚙️", active: false },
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
            <View style={styles.logoContainer}>
              <Image source={obsidionLogoDark} style={styles.logoImage} resizeMode="contain" />
              <Text style={styles.alphaText}>alpha</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeButton}>
              <Text style={styles.closeIcon}>←</Text>
            </TouchableOpacity>
          </View>

          {/* Navigation Items */}
          <ScrollView style={styles.nav} showsVerticalScrollIndicator={false}>
            {MenuItems.map((item) => (
              <TouchableOpacity
                key={item.id}
                style={[styles.navItem, selectedPage === item.id && styles.navItemActive]}
                onPress={() => {
                  onPageSelect(item.id)
                  onClose()
                }}
              >
                <Text style={styles.navIcon}>{item.icon}</Text>
                <Text style={[styles.navText, selectedPage === item.id && styles.navTextActive]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Bottom Links */}
          <View style={styles.bottomLinks}>
            <TouchableOpacity style={styles.bottomLink}>
              <Text style={styles.navIcon}>📚</Text>
              <Text style={styles.bottomLinkText}>Docs</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.bottomLink}>
              <Text style={styles.navIcon}>📄</Text>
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
    width: 280,
    backgroundColor: "#ffffff",
    zIndex: 1001,
    elevation: 10,
    shadowColor: "#000",
    shadowOffset: { width: 2, height: 0 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
  },
  container: {
    flex: 1,
    flexDirection: "column",
  },
  header: {
    height: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#e5e7eb",
  },
  logoContainer: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 16,
  },
  logoImage: {
    width: 140,
    height: 32,
  },
  logoText: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#1f2937",
  },
  alphaText: {
    fontSize: 12,
    color: "#6b7280",
    marginLeft: 8,
    marginTop: 6,
  },
  closeButton: {
    padding: 8,
    borderRadius: 8,
  },
  closeIcon: {
    fontSize: 20,
    color: "#6b7280",
  },
  nav: {
    flex: 1,
    padding: 16,
  },
  navItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    marginBottom: 8,
  },
  navItemActive: {
    backgroundColor: "#f3f4f6",
  },
  navIcon: {
    fontSize: 20,
    marginRight: 12,
    width: 24,
    textAlign: "center",
  },
  navText: {
    fontSize: 16,
    color: "#374151",
    flex: 1,
  },
  navTextActive: {
    color: "#1f2937",
    fontWeight: "600",
  },
  bottomLinks: {
    borderTopWidth: 1,
    borderTopColor: "#e5e7eb",
    padding: 16,
  },
  bottomLink: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  bottomLinkText: {
    fontSize: 16,
    color: "#374151",
    flex: 1,
  },
})
