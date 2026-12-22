import copy from "./pastUsers.copy"
import { REFRESH_MS, type PaylinkCount } from "./paylinks"

type View = PaylinkCount["state"] | "loading" | "ended"

export type OfferState = Exclude<View, "ended">

const SHOWN: Record<View, string[]> = {
  loading: ["offer"],
  left: ["offer", "count", "left"],
  claimed: ["claimed", "count"],
  ended: ["claimed"],
  unavailable: ["offer", "unavailable"],
}

export interface OfferOptions {
  root: HTMLElement
  read: () => Promise<PaylinkCount>
  every: (ms: number, run: () => void) => void
  hidden: () => boolean
  viewed: (offer: OfferState) => void
}

const format = (n: number) => n.toLocaleString("en-US")

export function mountOffer({ root, read, every, hidden, viewed }: OfferOptions): () => OfferState {
  const field = (name: string) => root.querySelector<HTMLElement>(`[data-${name}]`)!

  let shown: View = "loading"
  const offer = (): OfferState => (shown === "ended" ? "claimed" : shown)
  let reported = false
  const show = (view: View) => {
    shown = view
    for (const el of root.querySelectorAll<HTMLElement>("[data-when]"))
      el.hidden = !SHOWN[view].includes(el.dataset.when!)
  }

  const render = (count: PaylinkCount) => {
    if (count.state === "unavailable" && (shown === "claimed" || shown === "ended")) return
    if (count.state === "claimed" && count.total === 0) return show("ended")
    if (count.state !== "unavailable") {
      const remaining = count.state === "left" ? count.remaining : 0
      const claimed = count.total - remaining
      field("remaining").textContent = format(remaining)
      field("total").textContent = copy.of(format(count.total))
      field("bar").style.width = `${(claimed / count.total) * 100}%`
      field("claimed").textContent =
        count.state === "left"
          ? copy.claimedSoFar(format(claimed))
          : copy.allClaimed(format(count.total))
    }
    show(count.state)
  }

  let reading = false
  const refresh = async () => {
    if (reading || hidden()) return
    reading = true
    try {
      render(await read())
      if (!reported) viewed(offer())
      reported = true
    } finally {
      reading = false
    }
  }

  show("loading")
  void refresh()
  every(REFRESH_MS, refresh)
  root.ownerDocument.addEventListener("visibilitychange", refresh)
  return offer
}
