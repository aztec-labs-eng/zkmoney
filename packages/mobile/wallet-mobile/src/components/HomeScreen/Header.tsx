import { View, StyleSheet, Image, Text } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

interface HomeScreenHeaderProps {
  name: string
}

export const HomeScreenHeader = ({ name }: HomeScreenHeaderProps) => {
  const insets = useSafeAreaInsets()

  return (
    <View style={[styles.topContentWrapper, { paddingTop: insets.top + 8 }]}>
      <View style={styles.accountWrapper}>
        <Image source={{ uri: "wallet-logo" }} style={styles.logoIcon} resizeMode="contain" />
        <Text style={styles.accountName}>{name}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  logoIcon: {
    width: 32,
    height: 32,
  },
  accountName: {
    fontWeight: "600",
    fontSize: 18,
    color: "#ffffff",
    marginLeft: 8,
  },
  topContentWrapper: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  accountWrapper: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
})
