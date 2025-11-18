import { View, Text, StyleSheet, TouchableOpacity } from "react-native"
import { Globe } from "@/assets/images/me/Globe"
import { ArrowDown } from "@/assets/images/me/ArrowDown"
import { Feather } from "@expo/vector-icons"

interface NetworkBannerProps {
  networkName: string
  onPress?: () => void
}

export const NetworkBanner = ({
  networkName,
  onPress,
}: NetworkBannerProps) => {
  return (
    <TouchableOpacity
      style={styles.container}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <View style={styles.leftContent}>
        <Globe />
        <Text style={styles.networkText}>Network: {networkName}</Text>
      </View>
      <Feather name="chevron-down" size={24} color="#60A5FA" />
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "rgba(96, 165, 250, 0.1)",
    borderWidth: 1,
    borderColor: "#60A5FA",
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
    width: "100%",
  },
  leftContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  networkText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 16,
    color: "#60A5FA",
  },
})
