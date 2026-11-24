import "./donateCard.css"
import { walletOrigin } from "./cardConfig"
import type { CardSource } from "./cardSource"
import { parseDollars } from "./donateAmount"
import { mountDonateCard } from "./donateCard"

function start(root: HTMLElement): void {
  const params = new URLSearchParams(location.search)
  const code = params.get("d") ?? ""
  const fixture =
    import.meta.env.DEV || import.meta.env.VITE_XCARD_FIXTURES === "true"
      ? params.get("demo") === "1"
        ? "demo"
        : params.get("fixture")
      : null

  const source = (): Promise<CardSource> => {
    if (fixture) return import("./devFixture").then(({ fixtureSource }) => fixtureSource(fixture))
    return import("./cardSource").then(({ cardSource }) => cardSource(import.meta.env, code))
  }

  // The card is drawn at 480×480 and scaled to the frame X gives it.
  const fit = () =>
    document.documentElement.style.setProperty(
      "--scale",
      String(Math.min(innerWidth, innerHeight) / 480),
    )
  addEventListener("resize", fit)
  fit()

  const motion = matchMedia("(prefers-reduced-motion: reduce)")
  mountDonateCard({
    root,
    code,
    amount: parseDollars(params.get("amount")),
    walletOrigin: walletOrigin(import.meta.env),
    source,
    openTab: (url) => {
      const tab = window.open(url, "_blank")
      if (!tab) return false
      tab.opener = null
      return true
    },
    every: (ms, run) => setInterval(run, ms),
    reducedMotion: () => motion.matches,
    frame: (step) => requestAnimationFrame(step),
    refreshMs: fixture === "demo" ? 3_000 : undefined,
  })
}

const root = document.getElementById("card")
if (root) start(root)
