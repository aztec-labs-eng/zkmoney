import { StatusBar } from "expo-status-bar"
import { SafeAreaProvider } from "react-native-safe-area-context"
import WalletEngine from "./modules/wallet-engine"
import { createEngineClient } from "./src/engineClient"
import { EngineScreen } from "./src/EngineScreen"

// One per app: the native module holds the one web view the wallet runs in.
const engine = createEngineClient(WalletEngine)

export default function App() {
  return (
    <SafeAreaProvider>
      <EngineScreen engine={engine} />
      <StatusBar style="light" />
    </SafeAreaProvider>
  )
}
