import React from "react"
import { Ionicons, MaterialIcons, MaterialCommunityIcons } from "@expo/vector-icons"
import { ViewStyle } from "react-native"

export type IconLibrary = "ionicons" | "material" | "material-community"

interface IconProps {
  name: string
  size?: number
  color?: string
  style?: ViewStyle
  library?: IconLibrary
}

/**
 * Unified icon component that supports multiple icon libraries
 * Uses Expo's vector icons which are already included in Expo apps
 */
export const Icon: React.FC<IconProps> = ({
  name,
  size = 24,
  color,
  style,
  library = "ionicons",
}) => {
  switch (library) {
    case "material":
      return <MaterialIcons name={name as any} size={size} color={color} style={style} />
    case "material-community":
      return <MaterialCommunityIcons name={name as any} size={size} color={color} style={style} />
    case "ionicons":
    default:
      return <Ionicons name={name as any} size={size} color={color} style={style} />
  }
}

/**
 * Common icon presets for the app
 */
export const icons = {
  home: { name: "home", library: "ionicons" as IconLibrary },
  wallet: { name: "wallet", library: "ionicons" as IconLibrary },
  send: { name: "send", library: "ionicons" as IconLibrary },
  receive: { name: "arrow-down", library: "ionicons" as IconLibrary },
  swap: { name: "swap-horizontal", library: "ionicons" as IconLibrary },
  settings: { name: "settings", library: "ionicons" as IconLibrary },
  menu: { name: "menu", library: "ionicons" as IconLibrary },
  close: { name: "close", library: "ionicons" as IconLibrary },
  back: { name: "arrow-back", library: "ionicons" as IconLibrary },
  copy: { name: "copy", library: "ionicons" as IconLibrary },
  check: { name: "checkmark", library: "ionicons" as IconLibrary },
  notifications: { name: "notifications", library: "ionicons" as IconLibrary },
  apps: { name: "apps", library: "ionicons" as IconLibrary },
  book: { name: "book", library: "ionicons" as IconLibrary },
  mail: { name: "mail", library: "ionicons" as IconLibrary },
  person: { name: "person", library: "ionicons" as IconLibrary },
  search: { name: "search", library: "ionicons" as IconLibrary },
  document: { name: "document-text", library: "ionicons" as IconLibrary },
  sun: { name: "sunny", library: "ionicons" as IconLibrary },
  moon: { name: "moon", library: "ionicons" as IconLibrary },
  bridge: { name: "git-merge", library: "ionicons" as IconLibrary },
}
