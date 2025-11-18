import { View, Text, StyleSheet } from "react-native"
import { InfoCircle } from "@/assets/images/me"

interface InfoBannerProps {
  message: string
  backgroundColor?: string
  textColor?: string
  iconColor?: string
}

export const InfoBanner = ({
  message,
  backgroundColor = "#1B1D49",
  textColor = "#efefef",
}: InfoBannerProps) => {
  return (
    <View style={[styles.container, { backgroundColor }]}>
      <View style={styles.iconContainer}>
        <InfoCircle />
      </View>
      <Text style={[styles.message, { color: textColor }]}>{message}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 8,
    maxWidth: 250,
  },
  iconContainer: {
    width: 18,
    height: 18,
    justifyContent: "center",
    alignItems: "center",
  },
  message: {
    flex: 1,
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 12,
    lineHeight: 18,
  },
})
