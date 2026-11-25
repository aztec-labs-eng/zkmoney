import "./donateCard.css"
import { donationFromQuery } from "@obsidion/sdk/donation"
import { parseDollars } from "./donateAmount"
import { mountDonateCard } from "./donateCard"

const params = new URLSearchParams(location.search)
const link = donationFromQuery(params)
// The tier's wallet: wallet.zk.money from zk.money, wallet.staging.zk.money from staging.zk.money.
const apex = location.hostname.replace(/^www\./, "")
const tier = apex === "zk.money" || apex.endsWith(".zk.money")
const walletOrigin = `https://wallet.${tier ? apex : "zk.money"}`
// The development states, anywhere but production.
const fixture =
  apex === "zk.money" ? null : params.get("demo") === "1" ? "demo" : params.get("fixture")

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
  amount: parseDollars(params.get("amount")),
  walletOrigin,
  source: () =>
    fixture
      ? import("./devFixture").then(({ fixtureSource }) => fixtureSource(fixture))
      : import("./cardSource").then(({ cardSource }) => cardSource(import.meta.env, link)),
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
