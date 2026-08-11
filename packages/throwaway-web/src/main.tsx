import { StrictMode, useEffect, useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import "./styles.css"

type Screen = "landing" | "verified"

const landingAlt =
  "zk.money waitlist landing page with coin artwork, private payments headline, and join waitlist button."

const verifiedAlt =
  "zk.money verified waitlist page showing a user tag, queue position, social share card, and share button."

function readScreenFromHash(): Screen {
  return window.location.hash === "#verified" ? "verified" : "landing"
}

function App() {
  const [screen, setScreen] = useState<Screen>(() => readScreenFromHash())

  useEffect(() => {
    const onHashChange = () => setScreen(readScreenFromHash())
    window.addEventListener("hashchange", onHashChange)
    return () => window.removeEventListener("hashchange", onHashChange)
  }, [])

  const frame = useMemo(
    () =>
      screen === "verified"
        ? {
            src: "/design/verified.png",
            alt: verifiedAlt,
            controls: <VerifiedControls />,
          }
        : {
            src: "/design/landing.png",
            alt: landingAlt,
            controls: <LandingControls />,
          },
    [screen],
  )

  return (
    <main className="page" aria-label="zk.money waitlist Figma implementation">
      <section className="stage" data-screen={screen}>
        <img className="stage__frame" src={frame.src} alt={frame.alt} draggable={false} />
        {frame.controls}
      </section>
    </main>
  )
}

function LandingControls() {
  return (
    <a
      className="hotspot hotspot--join"
      href="#verified"
      aria-label="Join waitlist with X and continue to verified tag screen"
    />
  )
}

function VerifiedControls() {
  const shareUrl = new URL("https://twitter.com/intent/tweet")
  shareUrl.searchParams.set(
    "text",
    "I joined the zk.money waitlist. Claim your private payments tag.",
  )
  shareUrl.searchParams.set("url", "https://invite.zk.money/?username=honktheg00se")

  return (
    <>
      <a className="hotspot hotspot--share" href={shareUrl.toString()} aria-label="Share on X" />
      <a className="hotspot hotspot--skip" href="#landing" aria-label="Skip and return to landing" />
    </>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
