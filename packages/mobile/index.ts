import { registerRootComponent } from "expo"

// EXPO_PUBLIC_RN_SMOKE runs Aztec's stack in Hermes, in place of the wallet.
if (process.env.EXPO_PUBLIC_RN_SMOKE === "true") {
  require("@aztec-foundation/react-native")
  registerRootComponent(require("./src/smoke/TokenSmoke").default)
} else {
  registerRootComponent(require("./App").default)
}
