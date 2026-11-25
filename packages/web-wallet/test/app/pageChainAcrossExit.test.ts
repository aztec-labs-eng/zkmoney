// @vitest-environment node
/** The page's Across escrow factory, over the profile's exit its composition root hands the chain. */
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  DEMO_ACROSS_EXIT,
  DEMO_OXIDE_DEPLOYMENT,
  DEMO_OXIDE_TUPLE,
} from "../../src/dev/demoFixtures"
import type { WebWalletConfig } from "../../src/config/env"
import { testPageChain } from "../support/pageChain"
import { testChain } from "../support/query"

const address = (byte: string) => `0x${byte.repeat(20)}` as const
const config = {
  oxideProfile: { manifestUrl: "https://oxide.example/page-reads.json", portal: address("a1") },
  network: Network.TESTNET,
  l1RpcUrl: "http://l1.test",
} as unknown as WebWalletConfig

describe("createPageChain", () => {
  it("pays a pinned bridge's escrow factory from the Across exit, and a left deployment's from its own entry", async () => {
    const across = {
      apiUrl: "https://across.example",
      chains: [],
      oxide: { exit: DEMO_ACROSS_EXIT.id },
    }
    const primed = { tuple: DEMO_OXIDE_TUPLE, deployment: DEMO_OXIDE_DEPLOYMENT }
    const reads = testPageChain({ ...config, features: { across } }, testChain(), primed)
    const left = {
      ...DEMO_OXIDE_TUPLE,
      bridgeId: "brg-dai-retired",
      acrossBridgeEscrowFactory: address("fe"),
    }
    expect(await reads.acrossEscrowFactory(DEMO_OXIDE_TUPLE)).toBe(
      DEMO_ACROSS_EXIT.contracts.acrossBridgeEscrowFactory,
    )
    expect(await reads.acrossEscrowFactory(left)).toBe(left.acrossBridgeEscrowFactory)
    const noExit = testPageChain({ ...config, features: {} }, testChain(), primed)
    expect(await noExit.acrossEscrowFactory(DEMO_OXIDE_TUPLE)).toBeUndefined()
  })
})
