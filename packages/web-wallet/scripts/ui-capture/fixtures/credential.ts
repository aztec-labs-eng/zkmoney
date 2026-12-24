import * as actual from "../../../../front-core/src/engine/verified/verifiedCredential"
import { DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { credentialFixture } from "./credential-read"
export * from "../../../../front-core/src/engine/verified/verifiedCredential"

type Needs = Parameters<typeof actual.verifiedCredential>[1]

// The demo has no wallet or account service; only the credential read, replaced in
// `credential-read.ts`, reaches them.
const demoNeeds = {
  wallet: { ready: async () => ({}) },
  account: { ready: async () => ({ getAddress: () => DEMO_L2_ADDRESS }) },
} as unknown as Needs

/** The session's credential Query under the demo's services, whose read the fixture answers. */
export const verifiedCredential: typeof actual.verifiedCredential = (page, needs) =>
  actual.verifiedCredential(page, credentialFixture() ? demoNeeds : needs)
