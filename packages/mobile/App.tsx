import { StatusBar } from "expo-status-bar"
import { useState } from "react"
import { Appearance, AppState } from "react-native"
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context"
import { setBackground } from "@obsidion/mobile-ds"
import WalletEngine from "./modules/wallet-engine"
import WalletLinks from "./modules/wallet-engine/links"
import { createAppearance, type AppearanceChoice } from "./src/logic/appearance/appearance"
import { startDemo, type DemoSession } from "./src/logic/demo/demoEntry"
import { createEngineClient } from "./src/logic/engineClient/engineClient"
import { createLinks } from "./src/logic/links/links"
import { followClaims } from "./src/logic/links/claims"
import { followOpenedLinks } from "./src/logic/links/opened"
import { followSends } from "./src/logic/payment/sends"
import { recordedPasskey } from "./src/logic/passkey/passkey"
import { Root } from "./src/views/Root/Root"

// One per app: the native module holds the one web view the wallet runs in.
const engine = createEngineClient(WalletEngine)

// The paylink the claim sheet shows, by the page's id. A link the phone opened the app with comes in
// through `links.claim`, as a scanned one does (src/logic/links/links.ts).
const links = createLinks((id) => void engine.request("closeLink", { id }))

// The links the phone opens the app with. Native code hands each one to the page, and JavaScript
// hears the page's reply alone (src/logic/links/opened.ts).
const openedLinks = followOpenedLinks(engine, links, WalletLinks)

// Wallet carries a claim once its passkey answered, as it does a send (src/logic/links/claims.ts).
followClaims(engine.store("linkClaim"), engine.payment, links)

// The pay sheet's payment, which Wallet carries (src/logic/payment/sends.ts). Its passkey asks only
// in front, and not under the claim sheet, where it would seem to be the claim's.
const sends = followSends(engine, {
  inFront: () => AppState.currentState === "active" && (!links.get() || !!links.get()?.carried),
  subscribe(listener) {
    const heard = AppState.addEventListener("change", listener)
    const off = links.subscribe(listener)
    return () => {
      heard.remove()
      off()
    }
  },
})

// The look Settings picked, shown before the first frame: the theme through React Native, which the
// native module already gave the window at launch, and the background through the design system.
// Storybook keeps the flat page that its story backgrounds are drawn for.
function show({ theme, background }: AppearanceChoice) {
  if (process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true") return
  Appearance.setColorScheme(theme === "system" ? "auto" : theme)
  setBackground(background)
}
const appearance = createAppearance(WalletEngine, show)
const app = WalletEngine.appVersion()

// The recorded answer holds its account's keys. Reading it inside this `__DEV__` test is what
// keeps its text out of a release bundle.
const recorded = __DEV__ ? process.env.EXPO_PUBLIC_TEST_PASSKEY : undefined
const testPasskey = recordedPasskey(recorded)
if (recorded && !testPasskey) console.warn("EXPO_PUBLIC_TEST_PASSKEY is not a passkey's answer")

function App() {
  /** The demo while it runs, in place of the wallet page and the phone's look. It keeps nothing. */
  const [demo, setDemo] = useState<DemoSession>()
  /** Back from the demo, the way in waits for a tap before it asks the remembered account's passkey. */
  const [left, setLeft] = useState(false)
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <Root
        // Each switch starts Root afresh, on the demo or on the wallet page.
        key={demo ? "demo" : "wallet"}
        engine={demo?.engine ?? engine}
        links={links}
        openedLinks={openedLinks}
        sends={demo?.sends ?? sends}
        appearance={demo?.appearance ?? appearance}
        app={app}
        testPasskey={testPasskey}
        askEarly={!left}
        demo={{
          open: () => {
            // The demo serves no link: one the phone opens the app with waits for the wallet.
            openedLinks.hold(true)
            setDemo(startDemo(appearance.get(), show, undefined, engine.unlockMethod))
          },
          leave: () => {
            show(appearance.get())
            setDemo(undefined)
            setLeft(true)
            openedLinks.hold(false)
          },
        }}
      />
      <StatusBar style="auto" />
    </SafeAreaProvider>
  )
}

// `pnpm storybook` shows the design system's stories in place of the wallet. A release build
// inlines the flag and drops this require.
export default process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"
  ? (require("./.rnstorybook") as typeof import("./.rnstorybook")).default
  : App
