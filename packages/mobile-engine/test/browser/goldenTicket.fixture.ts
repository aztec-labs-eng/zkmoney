// The page's golden ticket prover in a real browser, for goldenTicket.browser.mjs, which proves
// through `window.ticket` and checks the proof as the account service does.
import { Barretenberg, UltraHonkVerifierBackend } from "@aztec-foundation/bb.js"
import { createPace } from "@obsidion/core/cadence"
import { GOLDEN_TICKET_VK_BASE64, Network } from "@obsidion/core/constants"
import { memoryStore, type Usage } from "@obsidion/front-core/headless"
import { mobilePlatform } from "../../src/platform/mobilePlatform"

const events: { name: string; props?: Record<string, unknown> }[] = []
const usage = {
  signupEvent: (name: string, props?: Record<string, unknown>) => events.push({ name, props }),
} as unknown as Usage
const platform = (nativeProver: boolean) =>
  mobilePlatform({
    network: Network.SANDBOX,
    databaseBackend: {} as never,
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => performance.now(),
    linkOrigin: location.origin,
    usage,
    origin: location.origin,
    nativeProver,
    signUps: { authenticatorFor: () => undefined },
  })

/** Whether bb.js holds its proving instance for the page now. */
function held(): boolean {
  try {
    Barretenberg.getSingleton()
    return true
  } catch {
    return false
  }
}

const ticket = {
  /**
   * Warms the prover of a page with or without the app's native prover and proves `inputs`
   * `proofs` times at once, saying whether bb.js held its proving instance once warm and after
   * the proofs. Then verifies each proof with the key core pins, on an instance of its own.
   */
  async prove(inputs: Record<string, unknown>, nativeProver: boolean, proofs: number) {
    const prover = platform(nativeProver).provers.goldenTicket
    await prover.warm()
    const warm = held()
    const results = await Promise.all(Array.from({ length: proofs }, () => prover.prove(inputs)))
    const kept = held()
    const api = await Barretenberg.new()
    try {
      const verifier = new UltraHonkVerifierBackend(api)
      const verificationKey = Uint8Array.from(atob(GOLDEN_TICKET_VK_BASE64), (c) => c.charCodeAt(0))
      const verified = await Promise.all(
        results.map(({ proof, publicInputs }) =>
          verifier.verifyProof({ proof, publicInputs, verificationKey }),
        ),
      )
      const publicInputs = results.map((r) => r.publicInputs)
      return { publicInputs, verified, held: { warm, kept }, events: events.splice(0) }
    } finally {
      await api.destroy()
    }
  },
}

Object.assign(window, { ticket })
