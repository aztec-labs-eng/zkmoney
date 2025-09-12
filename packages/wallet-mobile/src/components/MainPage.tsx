import React, { useState } from "react"
import { View, SafeAreaView, Text } from "react-native"
import { StatusBar } from "expo-status-bar"

import { NavBar } from "./layout/NavBar"
import { Header } from "./layout/Header"
import { Footer } from "./layout/Footer"
import { Home } from "./Home"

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
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              📝 Transactions - Coming Soon
            </Text>
          </View>
        )
      case "apps":
        return (
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              📱 Apps - Coming Soon
            </Text>
          </View>
        )
      case "addressbook":
        return (
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              📖 Address Book - Coming Soon
            </Text>
          </View>
        )
      case "email_payments":
        return (
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              📧 Email Payments - Coming Soon
            </Text>
          </View>
        )
      case "identity":
        return (
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              🆔 Identity - Coming Soon
            </Text>
          </View>
        )
      case "note_discovery":
        return (
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              🔍 Note Discovery - Coming Soon
            </Text>
          </View>
        )
      case "settings":
        return (
          <View className="flex-1 justify-center items-center p-8">
            <Text
              className={`text-2xl ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              ⚙️ Settings - Coming Soon
            </Text>
          </View>
        )
      default:
        return <Home isDarkMode={isDarkMode} />
    }
  }

  return (
    <SafeAreaView className={`flex-1 ${isDarkMode ? "bg-gray-900" : "bg-gray-50"}`}>
      <StatusBar style={isDarkMode ? "light" : "dark"} />

      {/* Header */}
      <Header
        onMenuPress={handleMenuPress}
        isDarkMode={isDarkMode}
        onThemeToggle={handleThemeToggle}
      />

      {/* Main Content */}
      <View className="flex-1 flex-col">
        <View className="flex-1">{renderContent()}</View>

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
