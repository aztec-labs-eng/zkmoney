console.log("=".repeat(50))
console.log("🎯 MINIMAL TEST: _layout.tsx IS LOADING!")
console.log("=".repeat(50))

import { Text, View } from "react-native"

export default function RootLayout() {
  console.log("🎯 MINIMAL TEST: RootLayout() called!")
  return (
    <View
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "#111534",
      }}
    >
      <Text style={{ color: "#ffffff", fontSize: 24 }}>✅ EXPO ROUTER WORKS!</Text>
      <Text style={{ color: "#ffffff", fontSize: 16, marginTop: 20 }}>
        If you see this, the issue is with imports in _layout.tsx
      </Text>
    </View>
  )
}
