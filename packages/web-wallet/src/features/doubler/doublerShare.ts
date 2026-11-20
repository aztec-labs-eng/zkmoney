/** Passing a game's link on: the share sheet where the browser has one, the clipboard otherwise. */
import { bestEffort } from "@obsidion/front-core"

/** A failure, a dismissed sheet included, is logged and never thrown. */
export async function shareDoublerLink(data: { title: string; text: string; url: string }) {
  await bestEffort(
    "unknown",
    (async () => {
      if (navigator.share) await navigator.share(data)
      else await navigator.clipboard.writeText(data.url)
    })(),
  )
}

/** Whether the link reached the clipboard; a failure is logged. */
export async function copyDoublerLink(url: string): Promise<boolean> {
  const copied = await bestEffort(
    "unknown",
    navigator.clipboard.writeText(url).then(() => true),
  )
  return copied === true
}
