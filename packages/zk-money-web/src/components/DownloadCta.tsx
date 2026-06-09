// Acquisition CTA for visitors without the app. iOS-only today; the link target
// is a pre-launch placeholder — swap for the public App Store listing, an open
// TestFlight, or a waitlist before launch (plan: acquisition CTA fallback).
const APP_STORE_URL = "https://apps.apple.com/app/obsidion"

export function DownloadCta() {
  return (
    <section className="download-cta">
      <a className="cta" href={APP_STORE_URL} rel="noopener">
        Get Obsidion on the App Store
      </a>
      <p className="muted small">iOS only for now.</p>
    </section>
  )
}
