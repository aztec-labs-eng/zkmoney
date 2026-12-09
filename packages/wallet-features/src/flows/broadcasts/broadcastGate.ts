import {
  broadcastDeferral,
  provingBusy,
  type Prover,
  type SipaBroadcastsDeps,
} from "@obsidion/front-core/headless"
import type { ObsidionWallet } from "@obsidion/sdk"
import { broadcastOperation } from "./broadcastOperation"

/**
 * Every SIPA broadcast this wallet owes is proven one at a time, after the user's own transaction:
 * local proving is single-flight, so an attempt never starts under another proof.
 */
export const broadcastGate = (
  proving: Prover,
  now: () => number,
): Required<Pick<SipaBroadcastsDeps<ObsidionWallet>, "runExclusive" | "busy" | "describe">> => ({
  // Checked in the same synchronous block that registers the proof, so a user flow raised during
  // the attempt's reads makes it wait instead of colliding with it.
  runExclusive: async (attempt) => {
    if (provingBusy(proving.state.get())) return broadcastDeferral(now())
    let result!: Awaited<ReturnType<typeof attempt>>
    await proving.runBackground(async () => {
      result = await attempt()
    })
    return result
  },
  busy: () => provingBusy(proving.state.get()),
  describe: broadcastOperation,
})
