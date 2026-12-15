/**
 * Parity for the wallet's own `PublicImmutable` reader (internal-docs/conventions/public-immutable-reads.md):
 * a configured ClaimFPC's config read straight from public storage equals what `get_config`
 * simulates. Fails when aztec-nr's storage layout and the reader drift apart.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { ClaimFPCContract } from "@obsidion/contracts"
import { readPublicImmutable } from "../../../src/utils/publicImmutable.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  makeTestClaimFpcConfig,
  openRailSpec,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { s, setupClaimFpcSuite } from "./suite.js"

describe("ClaimFPC config through the node", () => {
  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
  }, TIMEOUT)

  it(
    "reads what get_config returns, with no simulation",
    async () => {
      const fpc = await setupClaimFPC(
        s.wallet,
        s.admin,
        s.sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({})]),
      )
      const simulated = await ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, s.wallet)
        .methods.get_config()
        .simulate({ from: NO_FROM })

      const read = await readPublicImmutable(
        s.wallet.node,
        fpc.fpcAddress,
        fpc.fpcArtifact,
        "config",
        "get_config",
      )

      expect(read).toEqual(simulated.result)
    },
    TIMEOUT,
  )
})
