import React from "react"
import { View, Text } from "react-native"

interface FooterProps {
  isDarkMode: boolean
}

export const Footer: React.FC<FooterProps> = ({ isDarkMode }) => {
  return (
    <View className="pb-4 pt-2">
      <View className="flex-row justify-center items-center">
        <Text
          className={`text-base ${
            isDarkMode ? "text-gray-300" : "text-gray-500"
          } mr-1.5 opacity-50`}
        >
          Powered by
        </Text>
        <Text
          className={`text-base font-bold ${
            isDarkMode ? "text-gray-100" : "text-gray-800"
          } opacity-70`}
        >
          AZTEC
        </Text>
      </View>
    </View>
  )
}
