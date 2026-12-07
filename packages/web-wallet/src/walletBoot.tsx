import { BootGate } from "./BootGate"
import bakedProfile from "virtual:baked-config-profile"
import bakedFeatures from "virtual:baked-features"
import { resolveBootConfig, type ResolveBootConfigInput } from "./config/env"
import { lazy, Suspense, useState, type ReactNode } from "react"
import type { Pace } from "@obsidion/core/cadence"
import { queries, type QueryEntry, type ReadonlyStore } from "@obsidion/front-core"
import { createDemoMode, DemoModeContext, type DemoMode } from "./dev/demoFlag"
import { markInAppBrowser } from "./platform/inAppHost"
import { warmBoot } from "./bootWarmup"
import { openPage, type PageBoot } from "./app/sessionDeps"
import { claimActiveTab } from "./ActiveTabGate/ActiveTabGate"
import { pagePace } from "./platform/pagePace"
import { wallNow } from "./platform/wallClock"
import { documentVisibility } from "./platform/browserPlatform"
import { createFreshOrigin, type FreshOrigin } from "./platform/storage/freshOrigin"
import { AnalyticsContext, createAnalytics, type Analytics } from "./lib/analytics"
import type { Landing } from "./lib/trafficSource"
import { BootScreenContext, createBootScreen, type BootScreen } from "./app/bootScreen"
import { createDialogLayers, DialogLayersContext, type DialogLayers } from "./app/dialogLayers"
import { createErrorModal, ErrorModalContext, type ErrorModal } from "./errors/errorModal"
import { reportUncaught } from "./errors/uncaughtErrors"
import { AttentionProvider } from "./ui/parts/AttentionProvider/AttentionProvider"

// Design-system styles + the Sen brand font (source CSS; the vite alias maps the
// component imports to source too). After the wallet's imports, so they win ties with its CSS.
import "../../design-system/src/styles/styles.css"
import "../../design-system/src/styles/cards-modals.css"
import "../../design-system/src/styles/contacts.css"
import "../../design-system/src/styles/savings.css"

/** The config editor's draft over `input`, where it is on. */
async function previewInput(input: ResolveBootConfigInput): Promise<ResolveBootConfigInput> {
  return import.meta.env.VITE_CONFIG_EDITOR === "true"
    ? { ...input, fetchImpl: (await import("./dev/configDraft")).configDraftFetch(input.fetchImpl) }
    : input
}

/** The real app's page, over the real profile. */
async function realBoot(
  pace: Pace,
  visible: ReadonlyStore<boolean>,
  root: Pick<PreBootRoot, "freshOrigin" | "analytics" | "demo" | "errors" | "dialogs">,
  profileFetch?: typeof fetch,
): Promise<PageBoot> {
  const config = await resolveBootConfig(
    await previewInput({ bakedProfile, bakedFeatures, fetchImpl: profileFetch }),
  )
  const onboardingMock = import.meta.env.DEV
    ? (await import("./dev/mockOnboarding")).mockOnboarding
    : undefined
  const page = openPage(config, { onboardingMock, pace, visible, ...root })
  claimActiveTab(page)
  return { ...config, page }
}

/**
 * The page's boot read over `load`, on the pace and the tab's visibility the page it builds then
 * polls on. StrictMode's
 * second subscribe joins the read in flight, and a read after a failure starts a new one. It loads
 * once `after` settles. The landing's rate needs only the config, so its read starts with the boot.
 */
function bootRead(
  load: (pace: Pace, visible: ReadonlyStore<boolean>) => Promise<PageBoot>,
  after?: Promise<void>,
): QueryEntry<PageBoot> {
  const pace = pagePace()
  const visible = documentVisibility()
  return queries({ pace, visible, now: wallNow })<[], PageBoot>("boot", {
    load: async () => {
      await after
      const boot = await load(pace, visible)
      void boot.page.landingRate.read()
      return boot
    },
  })()
}

// `import.meta.env.DEV` is a build-time literal: production drops the demo boot and its chunk.
const DemoBoot = import.meta.env.DEV
  ? lazy(() => import("./dev/DemoBoot").then((m) => ({ default: m.DemoBoot })))
  : null

/** What the page holds before its Page exists. The wallet's entry builds it once. */
interface PreBootRoot {
  freshOrigin: FreshOrigin
  demo: DemoMode
  analytics: Analytics
  /** Built before anything can fail, so a failure raised before a host mounts waits for one. */
  errors: ErrorModal
  bootScreen: BootScreen
  dialogs: DialogLayers
}

type WalletBootProps = { profileFetch?: typeof fetch }

/**
 * The wallet's entry, run once when its chunk loads: it builds what the page holds before its Page,
 * starts what the boot will wait on, and returns the root that boots the page.
 */
export function startWalletBoot(landing: Landing): (props: WalletBootProps) => ReactNode {
  const demo = createDemoMode()
  const analytics = createAnalytics(landing, demo)
  const root: PreBootRoot = {
    freshOrigin: createFreshOrigin(),
    demo,
    analytics,
    errors: createErrorModal(analytics.passkeys.tracker),
    bootScreen: createBootScreen(),
    dialogs: createDialogLayers(),
  }
  reportUncaught(root.errors.report)
  // A demo page boots no PXE, so it skips the proving downloads.
  if (!(import.meta.env.DEV && demo.scenario())) void warmBoot(location.pathname, root.freshOrigin)
  markInAppBrowser()
  return ({ profileFetch }) => <WalletBoot root={root} profileFetch={profileFetch} />
}

function WalletBoot({ root, profileFetch }: WalletBootProps & { root: PreBootRoot }) {
  const scenario = DemoBoot && root.demo.scenario()
  return (
    <BootScreenContext.Provider value={root.bootScreen}>
      <DemoModeContext.Provider value={root.demo}>
        <AnalyticsContext.Provider value={root.analytics}>
          <ErrorModalContext.Provider value={root.errors}>
            <DialogLayersContext.Provider value={root.dialogs}>
              <AttentionProvider>
                {DemoBoot && scenario ? (
                  <Suspense fallback={null}>
                    <DemoBoot
                      scenario={scenario}
                      read={bootRead}
                      preview={previewInput}
                      real={(pace, visible) => realBoot(pace, visible, root)}
                    />
                  </Suspense>
                ) : (
                  <RealBoot root={root} profileFetch={profileFetch} />
                )}
              </AttentionProvider>
            </DialogLayersContext.Provider>
          </ErrorModalContext.Provider>
        </AnalyticsContext.Provider>
      </DemoModeContext.Provider>
    </BootScreenContext.Provider>
  )
}

function RealBoot({ root, profileFetch }: WalletBootProps & { root: PreBootRoot }) {
  const [boot] = useState(() =>
    bootRead((pace, visible) => realBoot(pace, visible, root, profileFetch)),
  )
  return <BootGate boot={boot} />
}
