import { QRCode } from "@/assets/images/me/QRCode"
import { Account } from "@/utils/types"
import { TouchableOpacity, View, StyleSheet, Image, Text } from "react-native"

interface HomeScreenHeaderProps {
  account: Account | null
}

export const HomeScreenHeader = ({ account }: HomeScreenHeaderProps) => {
  const name = account?.name || "Account 1"
  const logo = account?.icon || require("@/assets/images/me/obsidion-logo.png")
  return(
    <View style={styles.topContentWrapper}>
      <View style={styles.accountWrapper}>
        <View style={styles.accountIcon}>
          <Image
            source={logo}
            style={styles.logoIcon}
            resizeMode="contain"
          />
        </View>
        <Text style={styles.accountName}>{name}</Text>
      </View>
      <TouchableOpacity style={styles.qrIcon}>
        <QRCode />
      </TouchableOpacity>
    </View>
  )
}


const styles = StyleSheet.create({
  topNavigation: {
  },
  iconImage: {
    width: "100%",
    height: "100%",
  },
  accountIcon: {
    width: 38,
    height: 38,
    borderRadius: 32,
    backgroundColor: "#1c203d",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  systemNav: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
    paddingTop: 8,
  },
  timeText: {
    fontFamily: "Cairo",
    fontWeight: "500",
    fontSize: 17,
    color: "#efefef",
    lineHeight: 22,
  },
  logoIcon: {
    width: 20.9,
    height: 22,
  },
  accountName: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 20,
  },
  qrIcon: {
    width: 32,
    height: 32,
  },
  statusIcons: {
    width: 80.519,
    height: 15.476,
  },
  topContentWrapper: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 38,
  },
  accountWrapper: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
})


