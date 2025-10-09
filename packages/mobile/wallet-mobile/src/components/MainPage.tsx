import React, { useState } from "react"
import { View, SafeAreaView, Text, StyleSheet } from "react-native"
import { StatusBar } from "expo-status-bar"

import { NavBar } from "./layout/NavBar"
import { Header } from "./layout/Header"
import { Footer } from "./layout/Footer"
import { Home } from "./Home"
import { colors, spacing, fontSize } from "../theme"

export const MainPage: React.FC = () => {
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
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              📝 Transactions - Coming Soon
            </Text>
          </View>
        )
      case "apps":
        return (
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              📱 Apps - Coming Soon
            </Text>
          </View>
        )
      case "addressbook":
        return (
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              📖 Address Book - Coming Soon
            </Text>
          </View>
        )
      case "email_payments":
        return (
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              📧 Email Payments - Coming Soon
            </Text>
          </View>
        )
      case "identity":
        return (
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              🆔 Identity - Coming Soon
            </Text>
          </View>
        )
      case "note_discovery":
        return (
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              🔍 Note Discovery - Coming Soon
            </Text>
          </View>
        )
      case "settings":
        return (
          <View style={styles.placeholderContainer}>
            <Text style={[styles.placeholderText, isDarkMode && styles.placeholderTextDark]}>
              ⚙️ Settings - Coming Soon
            </Text>
          </View>
        )
      default:
        return <Home isDarkMode={isDarkMode} />
    }
  }

  return (
    <SafeAreaView
      style={[styles.container, isDarkMode ? styles.containerDark : styles.containerLight]}
    >
      <StatusBar style={isDarkMode ? "light" : "dark"} />

      {/* Header */}
      <Header
        onMenuPress={handleMenuPress}
        isDarkMode={isDarkMode}
        onThemeToggle={handleThemeToggle}
      />

      {/* Main Content */}
      <View style={styles.mainContent}>
        <View style={styles.content}>{renderContent()}</View>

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
  },
  containerLight: {
    backgroundColor: colors.light.background,
  },
  containerDark: {
    backgroundColor: colors.dark.background,
  },
  mainContent: {
    flex: 1,
    flexDirection: "column",
  },
  content: {
    flex: 1,
  },
  placeholderContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: spacing["3xl"],
  },
  placeholderText: {
    fontSize: fontSize["2xl"],
    color: colors.light.textSecondary,
    textAlign: "center",
  },
  placeholderTextDark: {
    color: colors.dark.textTertiary,
  },
})
