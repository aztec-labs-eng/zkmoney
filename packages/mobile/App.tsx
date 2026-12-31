import Constants from "expo-constants"
import { StatusBar } from "expo-status-bar"
import { useState, useSyncExternalStore, type ComponentProps } from "react"
import { Appearance, AppState, Linking, Platform, StyleSheet } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context"
import WalletEngine from "./modules/wallet-engine"
import WalletLinks from "./modules/wallet-engine/links"
import { createAppearance, type AppearanceChoice } from "./src/logic/appearance/appearance"
import {
  createAppUpdate,
  installedVersion,
  type AppUpdateConfig,
} from "./src/logic/appUpdate/appUpdate"
import { startDemo, type DemoSession } from "./src/logic/demo/demoEntry"
import { createEngineClient } from "./src/logic/engineClient/engineClient"
import { featuresOf } from "./src/logic/features/features"
import { createLinks } from "./src/logic/links/links"
import { followClaims } from "./src/logic/links/claims"
import { followOpenedLinks } from "./src/logic/links/opened"
import { followSends } from "./src/logic/payment/sends"
import { recordedPasskey } from "./src/logic/passkey/passkey"
import {
  AWAY,
  followLiveNotificationCopy,
  followWorkTitle,
  heldPayment,
} from "./src/logic/payment/liveNotificationCopy"
import { showLiveActivityWidget } from "./src/logic/payment/liveActivityWidget"
import { followShowingWork } from "./src/logic/payment/showingWork"
import { reached, type EnginePayment } from "./src/logic/payment/payment"
import {
  createWorkPace,
  followWorkPace,
  progressOf,
  PROGRESS,
  workBar,
} from "./src/logic/payment/workPace"
import LiveActivityWidget from "./src/views/LiveActivityWidget/LiveActivityWidget"
import { BlockedScreen } from "./src/views/BlockedScreen/BlockedScreen"
import { CrashBoundary } from "./src/views/CrashBoundary/CrashBoundary"
import { Root } from "./src/views/Root/Root"

// The features this build turns on, which `app.config.ts` sets for its variant. Nothing turns one on
// at run time.
const { multiPasskey, searchDock, splitBill } = featuresOf(Constants.expoConfig?.extra)

// One per app: the native module holds the one web view the wallet runs in.
const engine = createEngineClient(WalletEngine, { multiPasskey })

// The paylink or request link whose sheet shows, by the page's id. A link the phone opened the app
// with comes in through `links.show`, as a scanned one does (src/logic/links/links.ts).
const links = createLinks(
  (id) => void engine.request("closeLink", { id }),
  (id) => void engine.request("showLink", { id }),
)

// The links the phone opens the app with. Native code hands each one to the page, and JavaScript
// hears the page's reply alone (src/logic/links/opened.ts).
const openedLinks = followOpenedLinks(engine, links, WalletLinks)

// What iOS's Live Activity, and Android's notification, say of a payment that runs while the person
// is away from the app. On iOS 26 and later the app holds the payment as a continued processing task
// under it, which iOS shows in a Live Activity of its own. On iOS the app's own Live Activity, in its
// design, says the same (internal-docs/mobile/README.md and android.md, "Leaving the app").
const liveActivityWidget =
  LiveActivityWidget &&
  showLiveActivityWidget(LiveActivityWidget, () => AppState.currentState === "active")
if (liveActivityWidget) {
  WalletEngine.addListener("onWorkStalled", () => liveActivityWidget.stalled())
  WalletEngine.addListener("onWorkEnded", ({ sent }) => liveActivityWidget.ended(sent))
  WalletEngine.addListener("onWorkHeld", ({ held }) => liveActivityWidget.held(held))
}
// How long each step of each kind of payment takes on this phone, learned from the payments it
// makes, which the bar of iOS's Live Activity and Android's notification is sized and paced by
// (src/logic/payment/workPace.ts).
const workPace = createWorkPace(WalletEngine)
const timing = followWorkPace(workPace, AppState)
if (WalletEngine.describeWork) {
  WalletEngine.addListener("onProvedPart", () => timing.provedPart())
  const held = heldPayment(engine)
  followLiveNotificationCopy(held, engine.store("contacts"), (words) => {
    const payment = held.get()
    const step = payment && reached(payment)
    // A payment that was sent ended now: its clock says when its Operation took the hash.
    timing.saw(words, words?.outcome ? undefined : payment?.since)
    WalletEngine.describeWork?.(
      words && {
        ...words,
        bar: workBar(workPace.estimate(words.kind, words.total)),
        // Preparing and the passkey wait on the network and the person, before proving's time.
        waiting: step === "preparing" || step === "passkey",
      },
    )
    liveActivityWidget?.describe(words)
  })
}
if (WalletEngine.nameWork) followWorkTitle(engine, (title) => WalletEngine.nameWork?.(title))

// The payment notice's ring on a proving payment, at this phone's pace in front, until the person
// leaves the app during the step, when that pace no longer says how far it has come.
const paymentProgress = PROGRESS
  ? (payment: EnginePayment, now: number) =>
      timing.leftDuring(payment.since)
        ? undefined
        : progressOf(workPace.estimate(payment.kind, AWAY.length), payment.since, now)
  : undefined

// Whether the phone shows that Live Activity, or that notification, which Settings' switch shows and
// only the phone's settings change (src/logic/payment/showingWork.ts).
const showingWork = followShowingWork(WalletEngine, AppState)

// Whether iOS lets the app post notifications of the payments its background check finds. Android's
// switch above covers them.
const notifying =
  WalletEngine.canNotify && WalletEngine.changeNotifying
    ? followShowingWork(
        {
          canShowWork: () => WalletEngine.canNotify!(),
          changeShowingWork: () => WalletEngine.changeNotifying!(),
        },
        AppState,
      )
    : undefined

// How often the phone checks for payments while the app is away, on platforms that implement it.
const checkPace =
  WalletEngine.checkEvery && WalletEngine.setCheckEvery
    ? {
        checkEvery: () => WalletEngine.checkEvery!(),
        setCheckEvery: (minutes: number) => WalletEngine.setCheckEvery!(minutes),
      }
    : undefined

// Whether the phone sends a daily summary, on platforms that implement it.
const dailyDigest =
  WalletEngine.dailyDigest && WalletEngine.setDailyDigest
    ? {
        on: () => WalletEngine.dailyDigest!(),
        setOn: (on: boolean) => WalletEngine.setDailyDigest!(on),
      }
    : undefined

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

// The theme Settings picked, shown before the first frame through React Native, which the native
// module already gave the window at launch.
function show({ theme }: AppearanceChoice) {
  Appearance.setColorScheme(theme === "system" ? "auto" : theme)
}
const appearance = createAppearance(WalletEngine, show)
const app = WalletEngine.appVersion()

// The oldest build zkmoney-api lets run, asked at launch without holding the first screen, and again
// on each return to the foreground (src/logic/appUpdate/appUpdate.ts). Anything short of a clear
// answer blocks nothing. `app.config.ts` names the build's own tier and store pages.
const updateConfig = (Constants.expoConfig?.extra as { appUpdate?: AppUpdateConfig } | undefined)
  ?.appUpdate
const platform = Platform.OS === "android" ? "android" : "ios"
const appUpdate = createAppUpdate({
  url: updateConfig?.minimumVersionUrl,
  platform,
  installed: installedVersion(app),
  fetch: (url, init) => fetch(url, init),
  now: Date.now,
})
void appUpdate.check()
AppState.addEventListener("change", (next) => {
  if (next === "active") void appUpdate.check()
})
const store = updateConfig?.stores[platform]
/** Opens the build's page in its store. */
const openStore = () => {
  if (store) Linking.openURL(store).catch(() => {})
}

// The recorded answer holds its account's keys. Reading it inside this `__DEV__` test is what
// keeps its text out of a release bundle.
const recorded = __DEV__ ? process.env.EXPO_PUBLIC_TEST_PASSKEY : undefined
const testPasskey = recordedPasskey(recorded)
if (recorded && !testPasskey) console.warn("EXPO_PUBLIC_TEST_PASSKEY is not a passkey's answer")

/**
 * Root under the crash boundary: a screen that throws shows "This screen stopped working", whose
 * Report goes through the wallet page, not the demo's.
 */
function GuardedRoot(props: ComponentProps<typeof Root>) {
  return (
    <CrashBoundary engine={engine}>
      <Root {...props} />
    </CrashBoundary>
  )
}

function App() {
  /** The demo while it runs, in place of the wallet page and the phone's look. It keeps nothing. */
  const [demo, setDemo] = useState<DemoSession>()
  /** Back from the demo, the way in waits for a tap before it asks the remembered account's passkey. */
  const [left, setLeft] = useState(false)
  /** The build is older than the minimum: the Update screen stands in for everything until it isn't. */
  const mustUpdate = useSyncExternalStore(appUpdate.subscribe, appUpdate.get)
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      {mustUpdate ? (
        <BlockedScreen kind="update" onPress={openStore} />
      ) : (
        <GuardedRoot
          // Each switch starts Root afresh, on the demo or on the wallet page.
          key={demo ? "demo" : "wallet"}
          engine={demo?.engine ?? engine}
          links={links}
          openedLinks={openedLinks}
          sends={demo?.sends ?? sends}
          appearance={demo?.appearance ?? appearance}
          app={app}
          multiPasskey={multiPasskey}
          testPasskey={testPasskey}
          askEarly={!left}
          showingWork={showingWork}
          notifying={demo ? undefined : notifying}
          checkPace={demo ? undefined : checkPace}
          dailyDigest={demo ? undefined : dailyDigest}
          paymentProgress={paymentProgress}
          searchDock={searchDock}
          onUpdate={openStore}
          splitBill={splitBill}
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
      )}
      <StatusBar style="auto" />
    </SafeAreaProvider>
  )
}

/** The app under Gesture Handler's root view, which its gestures, such as the page dots' swipe, need. */
function GestureRoot() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <App />
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({ root: { flex: 1 } })

// `pnpm storybook` shows the design system's stories in place of the wallet. A release build
// inlines the flag and drops this require.
export default process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"
  ? (require("./.rnstorybook") as typeof import("./.rnstorybook")).default
  : GestureRoot
