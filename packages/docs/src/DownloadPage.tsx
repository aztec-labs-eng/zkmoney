import { useEffect, useState } from "react"
import { type PlatformKey } from "./releases"
import { detectPlatform } from "./platform"
import { Downloads } from "./sections/Downloads"
import { Hero } from "./sections/Hero"
import { SmallPrint } from "./sections/SmallPrint"
import { Verify } from "./sections/Verify"

/**
 * The download page. The server render knows no platform and offers every build; the browser
 * then picks the visitor's, after hydration, so both renders match.
 */
export function DownloadPage() {
  const [detected, setDetected] = useState<PlatformKey | null>(null)
  useEffect(() => setDetected(detectPlatform()), [])

  return (
    <div className="dlw-page">
      <div className="dlw-bg" aria-hidden="true">
        <div className="dlw-bg__glow" />
      </div>
      <main className="dlw-main">
        <Hero />
        <Downloads detected={detected} />
        <Verify detected={detected} />
        <SmallPrint />
      </main>
    </div>
  )
}
