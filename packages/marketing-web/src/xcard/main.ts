import "./donateCard.css"
import { donationFromQuery } from "@obsidion/sdk/donation"
import { xBrowser } from "../xBrowser"
import { parseDollars } from "./donateAmount"
import { mountDonateCard } from "./donateCard"

const params = new URLSearchParams(location.search)
// The tier's wallet and config: wallet.zk.money and cdn.zk.money from zk.money, and the staging
// ones from staging.zk.money.
const apex = location.hostname.replace(/^www\./, "")
const tier = apex === "zk.money" || apex.endsWith(".zk.money") ? apex : "zk.money"
const profileUrl = `https://cdn.${tier}/profiles/v6/current.json`

// The card is drawn at 480×480 and scaled to the frame X gives it.
const fit = () =>
  document.documentElement.style.setProperty(
    "--scale",
    String(Math.min(innerWidth, innerHeight) / 480),
  )
addEventListener("resize", fit)
fit()

// Framed by another site, such as X: a tab opened from here keeps its sandbox, and the wallet
// won't load in one.
const framedElsewhere = (() => {
  if (window.top === window) return false
  try {
    return !window.top!.location.href
  } catch {
    return true
  }
})()

const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text, readOnly: true })
    document.body.append(area)
    area.select()
    try {
      return document.execCommand("copy")
    } catch {
      return false
    } finally {
      area.remove()
    }
  }
}

const motion = matchMedia("(prefers-reduced-motion: reduce)")
mountDonateCard({
  root: document.getElementById("card")!,
  link: donationFromQuery(params),
  amount: parseDollars(params.get("amount")),
  walletOrigin: `https://wallet.${tier}`,
  source: (link) =>
    import("./cardSource").then(({ cardSource }) =>
      cardSource(link, profileUrl, { l1RpcUrl: import.meta.env.VITE_L1_RPC_URL }),
    ),
  // X's own browser keeps a new tab inside X, so Donate goes straight to the wallet's page instead.
  openTab: xBrowser(navigator.userAgent)
    ? undefined
    : (url) => {
        const tab = window.open(url, "_blank")
        if (tab) tab.opener = null
        return tab !== null
      },
  copyText: framedElsewhere ? copyText : undefined,
  every: (ms, run) => setInterval(run, ms),
  reducedMotion: () => motion.matches,
  frame: (step) => requestAnimationFrame(step),
})
