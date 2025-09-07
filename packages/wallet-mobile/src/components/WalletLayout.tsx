import React, { useState } from "react"
import { View, StyleSheet, SafeAreaView, Text } from "react-native"
import { StatusBar } from "expo-status-bar"

import { NavBar } from "./layout/NavBar"
import { Header } from "./layout/Header"
import { Footer } from "./layout/Footer"
import { Home } from "./Home"

export const WalletLayout: React.FC = () => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false)
  const [isDarkMode, setIsDarkMode] = useState(false)
  const [selectedPage, setSelectedPage] = useState("home")

  const handleMenuPress = () => {
    setIsSidebarOpen(true)
  }

  const handleSidebarClose = () => {
    setIsSidebarOpen(false)
  }

  const handleThemeToggle = () => {
    setIsDarkMode(!isDarkMode)
  }

  const handlePageSelect = (page: string) => {
    setSelectedPage(page)
  }

  const renderContent = () => {
    switch (selectedPage) {
      case "home":
        return <Home isDarkMode={isDarkMode} />
      case "transactions":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              📝 Transactions - Coming Soon
            </Text>
          </View>
        )
      case "apps":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              📱 Apps - Coming Soon
            </Text>
          </View>
        )
      case "addressbook":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              📖 Address Book - Coming Soon
            </Text>
          </View>
        )
      case "email_payments":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              📧 Email Payments - Coming Soon
            </Text>
          </View>
        )
      case "identity":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              🆔 Identity - Coming Soon
            </Text>
          </View>
        )
      case "note_discovery":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              🔍 Note Discovery - Coming Soon
            </Text>
          </View>
        )
      case "settings":
        return (
          <View style={styles.comingSoon}>
            <Text style={[styles.comingSoonText, isDarkMode && styles.comingSoonTextDark]}>
              ⚙️ Settings - Coming Soon
            </Text>
          </View>
        )
      default:
        return <Home isDarkMode={isDarkMode} />
    }
  }

  return (
    <SafeAreaView style={[styles.container, isDarkMode && styles.containerDark]}>
      <StatusBar style={isDarkMode ? "light" : "dark"} />

      {/* Header */}
      <Header
        onMenuPress={handleMenuPress}
        isDarkMode={isDarkMode}
        onThemeToggle={handleThemeToggle}
      />

      {/* Main Content */}
      <View style={styles.mainContent}>
        <View style={styles.contentArea}>{renderContent()}</View>

        {/* Footer */}
        <Footer isDarkMode={isDarkMode} />
      </View>

      {/* Sidebar Navigation */}
      <NavBar
        isOpen={isSidebarOpen}
        onClose={handleSidebarClose}
        selectedPage={selectedPage}
        onPageSelect={handlePageSelect}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f9fafb",
  },
  containerDark: {
    backgroundColor: "#111827",
  },
  mainContent: {
    flex: 1,
    flexDirection: "column",
  },
  contentArea: {
    flex: 1,
  },
  comingSoon: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 32,
  },
  comingSoonText: {
    fontSize: 24,
    color: "#6b7280",
    textAlign: "center",
  },
  comingSoonTextDark: {
    color: "#9ca3af",
  },
})
