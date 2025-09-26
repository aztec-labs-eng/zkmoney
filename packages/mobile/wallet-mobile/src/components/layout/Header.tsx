import React from "react"
import { View, Text, TouchableOpacity, Image } from "react-native"
import { useAztecContext } from "@obsidion/front-core"

interface HeaderProps {
  onMenuPress: () => void
  isDarkMode: boolean
  onThemeToggle: () => void
}

export const Header: React.FC<HeaderProps> = ({ onMenuPress, isDarkMode, onThemeToggle }) => {
  const { currentNetwork } = useAztecContext()
  // Use local assets to avoid Metro resolution issues
  const obsidionLogoDark = require("../../../assets/wallet-logo-text-dark.png")
  const obsidionLogoLight = require("../../../assets/wallet-logo-text-light.png")
  const obsidionLogo = isDarkMode ? obsidionLogoLight : obsidionLogoDark

  return (
    <View
      className={`h-16 flex-row items-center justify-between px-4 ${
        isDarkMode ? "bg-gray-800 border-gray-700" : "bg-white border-gray-200"
      } border-b`}
    >
      <View className="flex-row items-center">
        <TouchableOpacity onPress={onMenuPress} className="p-2 rounded-lg mr-2">
          <Text className={`text-2xl ${isDarkMode ? "text-gray-300" : "text-gray-500"}`}>☰</Text>
        </TouchableOpacity>

        {/* Obsidion Logo */}
        <View className="ml-2 w-18 h-4 overflow-hidden flex items-center justify-center">
          <Text className="text-sm font-bold text-purple-600">OBSIDION</Text>
        </View>
      </View>

      <View className="flex-row items-center gap-4">
        {/* Network Selector */}
        <TouchableOpacity
          className={`flex-row items-center px-3 py-2 rounded-lg border ${
            isDarkMode ? "bg-gray-700 border-gray-600" : "bg-gray-50 border-gray-200"
          }`}
        >
          <Text className="w-2 h-2 rounded-full bg-green-500 mr-2">●</Text>
          <Text className={`text-sm ${isDarkMode ? "text-gray-300" : "text-gray-700"} mr-2`}>
            {currentNetwork ? currentNetwork.displayName : "Unknown Network"}
          </Text>
          <Text className={`text-xs ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>▼</Text>
        </TouchableOpacity>

        {/* Theme Toggle */}
        <TouchableOpacity onPress={onThemeToggle} className="p-2 rounded-lg">
          <Text className={`text-xl ${isDarkMode ? "text-gray-300" : "text-gray-500"}`}>
            {isDarkMode ? "☀️" : "🌙"}
          </Text>
        </TouchableOpacity>

        {/* Notifications */}
        <TouchableOpacity className="p-2 rounded-lg relative">
          <Text className={`text-xl ${isDarkMode ? "text-gray-300" : "text-gray-500"}`}>🔔</Text>
          <View className="absolute top-1 right-1 bg-red-500 rounded-full min-w-[16px] h-4 items-center justify-center">
            <Text className="text-xs text-white font-bold">0</Text>
          </View>
        </TouchableOpacity>

        {/* Settings */}
        <TouchableOpacity className="p-2 rounded-lg">
          <Text className={`text-xl ${isDarkMode ? "text-gray-300" : "text-gray-500"}`}>⚙️</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}
