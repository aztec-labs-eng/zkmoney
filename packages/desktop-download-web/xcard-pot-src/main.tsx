// The #2797 pot card on its own, for a host X can frame. The share page passes the pot link as `?f=`.
import { createRoot } from "react-dom/client"
import PotCardBoot from "../src/potCardBoot"

const f = new URLSearchParams(location.search).get("f")
if (f && !location.hash) history.replaceState(null, "", `${location.pathname}${location.search}#${f}`)

createRoot(document.getElementById("root")!).render(
  <PotCardBoot walletOrigin="https://wallet-pr-2797.staging.zk.money" />,
)
