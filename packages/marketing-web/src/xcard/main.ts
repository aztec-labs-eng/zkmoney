import "./donateCard.css"
import { donationFromQuery } from "@obsidion/sdk/donation"
import { tierApex } from "../tier"
import { xBrowser } from "../xBrowser"
import { parseDollars } from "./donateAmount"
import { mountDonateCard } from "./donateCard"

const params = new URLSearchParams(location.search)
const tier = tierApex(location.hostname)
const profileUrl = `https://cdn.${tier}/profiles/v6/current.json`

const fit = () =>
  document.documentElement.style.setProperty(
    "--scale",
    String(Math.min(innerWidth, innerHeight) / 480),
  )
addEventListener("resize", fit)
fit()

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
