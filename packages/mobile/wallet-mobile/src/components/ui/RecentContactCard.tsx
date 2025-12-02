import { getInitials, truncateMiddle } from "@/utils/helpers"
import { Contact } from "@/utils/types"
import { StyleSheet, View, Text, TouchableOpacity } from "react-native"
import { TRUNCATE_LENGTH } from "@/utils/constants"

interface RecentContactCardProps {
  contact: Contact
  onPress?: (contact: Contact) => void
}

export const RecentContactCard = ({ contact, onPress }: RecentContactCardProps) => {
  const handlePress = () => {
    onPress?.(contact)
  }

  const CardContent = (
    <>
      <View style={styles.walletAvatar}>
        <Text style={styles.walletAvatarText}>
          {getInitials(contact.name)}
        </Text>
      </View>
      <View style={styles.walletInfo}>
        <Text style={styles.walletName}>{contact.name}</Text>
        <Text style={styles.walletAddress}>
          {truncateMiddle(contact.address, TRUNCATE_LENGTH)}
        </Text>
      </View>
    </>
  )

  if (onPress) {
    return (
      <TouchableOpacity
        style={styles.container}
        onPress={handlePress}
        activeOpacity={0.7}
      >
        {CardContent}
      </TouchableOpacity>
    )
  }

  return (
    <View style={styles.container}>
      {CardContent}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    width: "100%",
  },
  walletAvatar: {
    width: 48,
    height: 48,
    borderRadius: 999,
    backgroundColor: "#1c203d",
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
  },
  walletAvatarText: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#9ca3af",
    letterSpacing: 0.3,
    lineHeight: 24.3,
  },
  walletInfo: {
    gap: 4,
    flex: 1,
  },
  walletName: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 24,
  },
  walletAddress: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    lineHeight: 18.9,
  },
})
