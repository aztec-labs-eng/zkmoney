import { StatusBar } from "expo-status-bar"
import { SafeAreaProvider } from "react-native-safe-area-context"
import WalletEngine from "./modules/wallet-engine"
import { createEngineClient } from "./src/logic/engineClient/engineClient"
import { followLeaveNotice } from "./src/logic/keepOpen/keepOpen"
import { recordedPasskey } from "./src/logic/passkey/passkey"
import { Root } from "./src/views/Root/Root"

// One per app: the native module holds the one web view the wallet runs in.
const engine = createEngineClient(WalletEngine)
// iOS posts it if the app leaves while a transaction would pause with it.
followLeaveNotice(engine, WalletEngine)

// The recorded answer holds its account's keys. Reading it inside this `__DEV__` test is what
// keeps its text out of a release bundle.
const recorded = __DEV__ ? process.env.EXPO_PUBLIC_TEST_PASSKEY : undefined
const testPasskey = recordedPasskey(recorded)
if (recorded && !testPasskey) console.warn("EXPO_PUBLIC_TEST_PASSKEY is not a passkey's answer")

function App() {
  return (
    <SafeAreaProvider>
      <Root engine={engine} testPasskey={testPasskey} />
      <StatusBar style="light" />
    </SafeAreaProvider>
  )
}

// `pnpm storybook` shows the design system's stories in place of the wallet. A release build
// inlines the flag and drops this require.
export default process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"
  ? (require("./.rnstorybook") as typeof import("./.rnstorybook")).default
  : App
