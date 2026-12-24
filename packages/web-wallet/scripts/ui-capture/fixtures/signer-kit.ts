import * as actual from "../../../../front-core/src/engine/session/session"
import { DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { verifyFixture } from "./verify-fixture"
export * from "@obsidion/front-core/headless"

type Kit = Awaited<ReturnType<typeof actual.signerKitOf>>

// The demo builds no wallet or account service; the request reads only the account's address.
const demoKit = {
  wallet: {},
  contractService: {},
  account: { getAddress: () => DEMO_L2_ADDRESS },
} as unknown as Kit

/** The signer the verify flow's request reads, which the demo's session cannot build. */
export const signerKitOf: typeof actual.signerKitOf = (session, signal) =>
  verifyFixture() ? Promise.resolve(demoKit) : actual.signerKitOf(session, signal)
