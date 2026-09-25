/**
 * The wallet half of the sealed hand-off (see `sealed.ts` in `@obsidion/passkey-web`). The fragment
 * comes off the URL before anything else boots, so no router, analytics or error report sees it.
 * The key sits in a cookie only the campaign host can read, so a hidden frame of the campaign's
 * `handoff-key.html` reads it and posts it here; the exact sender origin is the proof the campaign
 * set it. The result lands where the bridge frame's write does, so the onboarding take is unchanged.
 */
import {
  isHandoffKeyMessage,
  HANDOFF_FRAGMENT_PARAM,
  openHandoff,
  validateBridgeMessage,
} from "@obsidion/passkey-web"
import { campaignOriginFrom } from "../config/campaignOrigin"
import { writeHandoffMaterial, type HandoffMaterial } from "../platform/storage/handoffMaterial"
import { materialFrom } from "./listener"

const KEY_PAGE = "/handoff-key.html"
/** A frame that never answers (blocked, offline) must not hold the boot for long. */
const KEY_WAIT_MS = 3_000

export function takeHandoffFragment(
  loc: Location = window.location,
  history: History = window.history,
): string | null {
  const sealed = new URLSearchParams(loc.hash.slice(1)).get(HANDOFF_FRAGMENT_PARAM)
  if (!sealed) return null
  history.replaceState(history.state, "", `${loc.pathname}${loc.search}`)
  return sealed
}

export type KeyFrameHost = {
  mount: (src: string) => { contentWindow: MessageEventSource | null; remove: () => void }
  addMessageListener: (listener: (event: MessageEvent) => void) => () => void
}

const browserHost = (): KeyFrameHost => ({
  mount: (src) => {
    const frame = document.createElement("iframe")
    frame.hidden = true
    frame.tabIndex = -1
    frame.setAttribute("aria-hidden", "true")
    frame.src = src
    document.body.appendChild(frame)
    return frame
  },
  addMessageListener: (listener) => {
    window.addEventListener("message", listener)
    return () => window.removeEventListener("message", listener)
  },
})

/** The key the campaign's frame posts, or null when it has none, is not the campaign, or is slow. */
export function keyFromCampaign(
  campaignOrigin: string,
  host: KeyFrameHost = browserHost(),
): Promise<string | null> {
  return new Promise((resolve) => {
    let frame: ReturnType<KeyFrameHost["mount"]> | undefined
    const done = (key: string | null) => {
      clearTimeout(timer)
      stop()
      frame?.remove()
      resolve(key)
    }
    const stop = host.addMessageListener((event) => {
      if (event.origin !== campaignOrigin || !frame || event.source !== frame.contentWindow) return
      if (isHandoffKeyMessage(event.data)) done(event.data.key)
    })
    const timer = setTimeout(() => done(null), KEY_WAIT_MS)
    frame = host.mount(`${campaignOrigin}${KEY_PAGE}`)
  })
}

export type FragmentEnv = { campaignUrl: string | undefined; rpId: string }

export async function receiveHandoffFragment(
  sealed: string,
  env: FragmentEnv,
  seams: {
    key?: (campaignOrigin: string) => Promise<string | null>
    write?: (material: HandoffMaterial) => Promise<void>
  } = {},
): Promise<boolean> {
  const campaignOrigin = campaignOriginFrom(env.campaignUrl)
  if (!campaignOrigin) return false
  const key = await (seams.key ?? keyFromCampaign)(campaignOrigin)
  if (!key) return false
  const verdict = validateBridgeMessage(await openHandoff(key, sealed), { rpId: env.rpId })
  if (!verdict.ok) return false
  await (seams.write ?? writeHandoffMaterial)(materialFrom(verdict.message))
  return true
}
