import { bestEffortSync } from "@obsidion/core/errors"
import { type LandingRate, readDrawnOffer, stashClaimLink } from "@obsidion/front-core"
import { useState } from "react"
import { createPortal } from "react-dom"
import { Navigate, Router, useNavigate } from "react-router-dom"
import { useDemoMode, type DemoMode } from "../../dev/demoFlag"
import { hasConnectStash } from "@obsidion/wallet-features/connectStash"
import { InvitationChrome } from "../onboarding/InvitationChrome"
import { CreateWalletLanding } from "../onboarding/steps/CreateWalletStep/CreateWalletStep"
import { useLandingRate } from "../onboarding/steps/LandingFeatureCards"
import { decodeLink, type LinkPage } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import type { FreshOrigin } from "../../platform/storage/freshOrigin"
import { tabStash } from "../../platform/storage/tabStash"
import { ShellRoot } from "./AppShell/AppShell"
import type { PreBoot } from "../../session/preBoot"
import type { Store } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useFirstScreenShown } from "../../app/bootScreen"
import type { BootPage } from "./PxeBoot/PxeBoot"

type PreBootPage = { kind: "landing" } | { kind: "link"; fragment: string }
type PreBootProps = {
  preBoot: PreBoot
  page: BootPage & LinkPage & { freshOrigin: FreshOrigin; endpointHolds: Store<number> }
  landingRate: LandingRate
}

/** The page the wallet opens on for a visitor with nothing stored, where one can stand in for it. */
function preBootPage(page: LinkPage, demo: DemoMode): PreBootPage | undefined {
  // A link that does not decode waits for its error card.
  return bestEffortSync(
    "unknown",
    (): PreBootPage | undefined => {
      // A dev build's `?mock=` onboarding preview opens its own modals.
      const preview = import.meta.env.DEV && new URLSearchParams(location.search).has("mock")
      if (demo.active() || preview || readDrawnOffer(tabStash) || hasConnectStash(tabStash))
        return undefined
      const { pathname, search, hash } = location
      if (pathname === "/") return { kind: "landing" }
      if (pathname === "/claim") {
        const params = new URLSearchParams(search)
        const resumed = params.get("resume") === "1" || params.get("recovery") === "1"
        return resumed ? undefined : { kind: "landing" }
      }
      const fragment = hash.replace(/^#/, "")
      if (pathname === "/link" && fragment) {
        decodeLink(page, fragment)
        return { kind: "link", fragment }
      }
      return undefined
    },
    undefined,
  )
}

/**
 * The first screen while the wallet starts, for a visitor on an origin with no wallet database: the
 * landing. It takes the boot screen's place outside the app's root until the app draws its own
 * first screen, which is the same screen, so the visitor sees it seconds sooner and nothing changes
 * when the app takes over. A tap that needs the wallet waits for it (`session/preBoot`).
 */
export function PreBootLayer({ preBoot, page: bootPage, landingRate }: PreBootProps) {
  const demo = useDemoMode()
  const [page] = useState(() => preBootPage(bootPage, demo))
  const fresh = useStore(bootPage.freshOrigin.fresh)
  const shown = useFirstScreenShown()
  const { left } = useStore(preBoot.taps)
  const host = document.getElementById("pre-boot")
  if (!page || !fresh || shown || left || !host) return null
  return createPortal(
    <Router
      location={location.pathname + location.search + location.hash}
      navigator={preBoot.navigator}
    >
      {page.kind === "landing" ? (
        <PreBootLanding preBoot={preBoot} page={bootPage} landingRate={landingRate} />
      ) : (
        <LinkToLanding fragment={page.fragment} />
      )}
    </Router>,
    host,
  )
}

function PreBootLanding({ preBoot, page, landingRate }: PreBootProps) {
  const busy = useStore(preBoot.taps).create
  const navigate = useNavigate()
  // A landing that waits for its live rate leaves the boot screen up until then.
  if (!useLandingRate(landingRate).ready) return null
  return (
    <ShellRoot>
      <InvitationChrome bare landing page={page}>
        <CreateWalletLanding
          busy={busy}
          landingRate={landingRate}
          onCreate={() => preBoot.setCreate(true)}
          onLogIn={() => navigate("/enter", { replace: true })}
          onCancel={() => preBoot.setCreate(false)}
        />
      </InvitationChrome>
    </ShellRoot>
  )
}

/**
 * A full payment link on a first visit: the visitor signs up on the landing, and the link waits in
 * the tab for the account, as a signed-in visitor's does on `/link`.
 */
function LinkToLanding({ fragment }: { fragment: string }) {
  useState(() => stashClaimLink(tabStash, fragment))
  return <Navigate to="/" replace />
}
