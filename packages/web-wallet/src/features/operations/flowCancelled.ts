import { isPasskeyCancelled } from "@obsidion/passkey-web"

/** The user stopped the flow before anything was sent: a closed passkey prompt, or a cancel. */
export function isFlowCancelled(err: unknown): boolean {
  return isPasskeyCancelled(err) || (err instanceof Error && err.message === "Cancelled")
}
