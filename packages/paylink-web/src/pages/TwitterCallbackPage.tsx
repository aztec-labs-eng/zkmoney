/**
 * Twitter OAuth callback page.
 *
 * Twitter redirects to this page after the user authorizes the app.
 * Extracts the oauth_verifier from the URL and sends it back to the
 * opener via BroadcastChannel (works even with COOP: same-origin).
 */
import { useEffect } from "react"

export default function TwitterCallbackPage() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const oauthVerifier = params.get("oauth_verifier")

    if (oauthVerifier) {
      const channel = new BroadcastChannel("twitter-oauth")
      channel.postMessage({ oauthVerifier })
      channel.close()
    }

    // Close popup after a short delay to ensure message is sent
    setTimeout(() => window.close(), 500)
  }, [])

  return (
    <div className="min-h-screen bg-[#0A0A0A] flex items-center justify-center">
      <p className="text-white/60 text-sm">Completing sign-in...</p>
    </div>
  )
}
