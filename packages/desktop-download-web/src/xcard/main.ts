import "./donateCard.css"
import { parseDollars } from "./donateAmount"
import { mountDonateCard } from "./donateCard"

const params = new URLSearchParams(location.search)
const code = params.get("d") ?? ""
const fixtures = import.meta.env.DEV || import.meta.env.VITE_XCARD_FIXTURES === "true"
const fixture = !fixtures ? null : params.get("demo") === "1" ? "demo" : params.get("fixture")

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
  root: document.getElementById("card")!,
  code,
  amount: parseDollars(params.get("amount")),
  walletOrigin: __XCARD_WALLET_ORIGIN__,
  source: () =>
    fixture
      ? import("./devFixture").then(({ fixtureSource }) => fixtureSource(fixture))
      : import("./cardSource").then(({ cardSource }) => cardSource(import.meta.env, code)),
  openTab: (url) => {
    const tab = window.open(url, "_blank")
    if (tab) tab.opener = null
    return tab !== null
  },
  every: (ms, run) => setInterval(run, ms),
  reducedMotion: () => motion.matches,
  frame: (step) => requestAnimationFrame(step),
  refreshMs: fixture === "demo" ? 3_000 : undefined,
})
