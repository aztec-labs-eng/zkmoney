// Acquisition CTA for visitors without the app. iOS-only today.
//
// Renders Apple's official "Download on the App Store" badge from
// /app-store-badge.svg. The badge is an Apple trademark / marketing asset and is
// NOT bundled here — download the official SVG from Apple's Marketing Resources
// and drop it in public/app-store-badge.svg (see README.md), used UNMODIFIED per
// Apple's guidelines. If the asset is absent the <img> alt text renders as a
// graceful text fallback.
//
// APP_STORE_URL is a pre-launch placeholder — swap for the real listing / an open
// TestFlight / a waitlist before launch.
const APP_STORE_URL = "https://apps.apple.com/app/obsidion"

export function DownloadCta() {
  return (
    <section className="download-cta">
      <a href={APP_STORE_URL} rel="noopener" aria-label="Download Obsidion on the App Store">
        <img className="app-store-badge" src="/app-store-badge.svg" alt="Download on the App Store" />
      </a>
      <p className="muted small">iOS only for now.</p>
    </section>
  )
}
