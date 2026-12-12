import { lazy, Suspense } from "react"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"

/** The Card tab's code, and with it the Vault artifact, loads when the route opens (NFR 39). */
const CardScreen = lazy(() => import("./CardScreen"))

export function CardRoute() {
  return (
    <Suspense fallback={<BootSplash />}>
      <CardScreen />
    </Suspense>
  )
}
