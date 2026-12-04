import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type PhoneStage, type PlatformZkPassport } from "@obsidion/front-core"
import type { CredentialProof } from "@obsidion/sdk"
import * as actual from "../../../src/platform/zkPassport"
import { pause } from "./control"
import { verifyFixture } from "./verify-fixture"
export * from "../../../src/platform/zkPassport"

const URL = "https://zkpassport.id/r?d=capture.invalid&t=fixture"
const PROOF: CredentialProof = { capsules: [] }
const STAGE: Partial<Record<string, PhoneStage>> = {
  received: "received",
  proving: "proving",
  proved: "proved",
}
const NEVER = new Promise<never>(() => {})

/** The browser's zkPassport request under a fixture: it sits where `?verifyFixture=` says. */
export const browserZkPassport: typeof actual.browserZkPassport = (network) => {
  const real = actual.browserZkPassport(network)
  const fake: PlatformZkPassport = {
    async open() {
      const name = verifyFixture()!
      if (name === "requesting") return NEVER
      await pause(400)
      const phone = memoryStore<PhoneStage | undefined>(STAGE[name])
      const proof = (async () => {
        if (name === "declined") {
          await pause()
          throw new WalletError("verified.scanDeclined")
        }
        if (name === "failed") {
          await pause()
          throw new WalletError("verified.scanFailed", "capture")
        }
        if (name === "issuing" || name === "sent" || name === "done") {
          await pause(600)
          phone.set("proved")
          return PROOF
        }
        return NEVER
      })()
      void proof.catch(() => undefined)
      return { url: URL, resume: "capture", phone: phone.readonly, proof }
    },
  }
  return { open: (request, signal) => (verifyFixture() ? fake : real).open(request, signal) }
}
