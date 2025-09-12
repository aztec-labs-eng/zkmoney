import React from "react"
import { View, Text, TouchableOpacity, ScrollView, Image } from "react-native"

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
      <TouchableOpacity
        className="absolute top-0 left-0 right-0 bottom-0 bg-black/50 z-[1000]"
        onPress={onClose}
        activeOpacity={1}
      />

      {/* Sidebar */}
      <View className="absolute top-0 left-0 bottom-0 w-70 bg-white z-[1001] shadow-2xl">
        <View className="flex-1 flex-col">
          {/* Header */}
          <View className="h-16 flex-row items-center justify-between px-4 border-b border-gray-200">
            <View className="flex-row items-center ml-4">
              <Image source={obsidionLogoDark} className="w-24 h-6" resizeMode="contain" />
              <Text className="text-xs text-gray-500 ml-2 mt-1.5">alpha</Text>
            </View>
            <TouchableOpacity onPress={onClose} className="p-2 rounded-lg">
              <Text className="text-xl text-gray-500">←</Text>
            </TouchableOpacity>
          </View>

          {/* Navigation Items */}
          <ScrollView className="flex-1 p-4" showsVerticalScrollIndicator={false}>
            {MenuItems.map((item) => (
              <TouchableOpacity
                key={item.id}
                className={`flex-row items-center py-3 px-4 rounded-lg mb-2 ${
                  selectedPage === item.id ? "bg-gray-100" : ""
                }`}
                onPress={() => {
                  onPageSelect(item.id)
                  onClose()
                }}
              >
                <Text className="text-xl mr-3 w-6 text-center">{item.icon}</Text>
                <Text
                  className={`text-base flex-1 ${
                    selectedPage === item.id ? "text-gray-800 font-semibold" : "text-gray-700"
                  }`}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Bottom Links */}
          <View className="border-t border-gray-200 p-4">
            <TouchableOpacity className="flex-row items-center py-3 px-4">
              <Text className="text-xl mr-3 w-6 text-center">📚</Text>
              <Text className="text-base text-gray-700 flex-1">Docs</Text>
            </TouchableOpacity>
            <TouchableOpacity className="flex-row items-center py-3 px-4">
              <Text className="text-xl mr-3 w-6 text-center">📄</Text>
              <Text className="text-base text-gray-700 flex-1">Legal</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </>
  )
}
