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

function preBootPage(page: LinkPage, demo: DemoMode): PreBootPage | undefined {
  return bestEffortSync(
    "unknown",
    (): PreBootPage | undefined => {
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
  if (!useLandingRate(landingRate).ready) return null
  return (
    <ShellRoot>
      <InvitationChrome bare landing page={page}>
        <CreateWalletLanding
          busy={busy}
          landingRate={landingRate}
          onCreate={() => preBoot.setCreate(true)}
          onLogIn={() => navigate("/enter", { replace: true })}
        />
      </InvitationChrome>
    </ShellRoot>
  )
}

function LinkToLanding({ fragment }: { fragment: string }) {
  useState(() => stashClaimLink(tabStash, fragment))
  return <Navigate to="/" replace />
}
