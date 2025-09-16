import React from "react"
import { TouchableOpacity, Text } from "react-native"
import { useCopyText } from "../hooks"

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
      className={`ml-2 px-2 py-1 rounded-md justify-center items-center ${
        isDarkMode ? "bg-gray-700" : "bg-gray-100"
      }`}
      onPress={handleCopy}
    >
      <Text
        className={`text-xs ${isDarkMode ? "text-gray-400" : "text-gray-500"} ${
          copied ? "text-green-500" : ""
        }`}
      >
        {copied ? "✓" : "📋"}
      </Text>
    </TouchableOpacity>
  )
}
