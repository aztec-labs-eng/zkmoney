import { StatusBar } from "expo-status-bar"
import { Appearance } from "react-native"
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context"
import { setBackground } from "@obsidion/mobile-ds"
import WalletEngine from "./modules/wallet-engine"
import { createAppearance } from "./src/logic/appearance/appearance"
import { createEngineClient } from "./src/logic/engineClient/engineClient"
import { recordedPasskey } from "./src/logic/passkey/passkey"
import { Root } from "./src/views/Root/Root"

// One per app: the native module holds the one web view the wallet runs in.
const engine = createEngineClient(WalletEngine)

// The look Settings picked, shown before the first frame: the theme through React Native, which the
// native module already gave the window at launch, and the background through the design system.
// Storybook keeps the flat page that its story backgrounds are drawn for.
const appearance = createAppearance(WalletEngine, ({ theme, background }) => {
  if (process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true") return
  Appearance.setColorScheme(theme === "system" ? "auto" : theme)
  setBackground(background)
})
const app = WalletEngine.appVersion()

// The recorded answer holds its account's keys. Reading it inside this `__DEV__` test is what
// keeps its text out of a release bundle.
const recorded = __DEV__ ? process.env.EXPO_PUBLIC_TEST_PASSKEY : undefined
const testPasskey = recordedPasskey(recorded)
if (recorded && !testPasskey) console.warn("EXPO_PUBLIC_TEST_PASSKEY is not a passkey's answer")

function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <Root engine={engine} appearance={appearance} app={app} testPasskey={testPasskey} />
      <StatusBar style="auto" />
    </SafeAreaProvider>
  )
}

// `pnpm storybook` shows the design system's stories in place of the wallet. A release build
// inlines the flag and drops this require.
export default process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"
  ? (require("./.rnstorybook") as typeof import("./.rnstorybook")).default
  : App
