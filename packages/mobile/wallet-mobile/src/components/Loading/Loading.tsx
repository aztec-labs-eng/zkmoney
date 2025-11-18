import React from "react"
import {
  View,
  Image,
  StyleSheet,
  Dimensions,
} from "react-native"

export const Loading = () => {
  return (
    <View style={styles.container}>
      <View style={styles.content}>
        <Image
          source={require("@/assets/images/me/obsidion-logo.png")}
          style={styles.logo}
          resizeMode="contain"
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#7962FF",
    paddingBottom: 24,
    paddingHorizontal: 16,
  },
  content: {
    flex: 6,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  logo: {
    width: Dimensions.get("window").width * 0.75,
    height: 185,
    marginTop : 60,
  },
})

export default Loading
