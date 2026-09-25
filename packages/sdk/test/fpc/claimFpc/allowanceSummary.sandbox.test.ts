/**
 * `get_subscription_summary` on a deployed ClaimFPC, read through `readClaimFpcAllowance`: no
 * subscription, an opened allowance with its renewal time, a spent allowance on a rail that never
 * renews, and the fallback read on an instance whose artifact lacks the utility. The renewal boundary
 * itself is pinned by the `notes.nr` unit tests, which share the entrypoints' refill predicate.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import {
  type ClaimFpcRailPolicy,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
} from "../../../src/feePaymentMethod/index.js"
import {
  CLAIM_FPC_SUMMARY_FUNCTION,
  readClaimFpcAllowance,
} from "../../../src/services/claimFpcAllowance.js"
import { TIMEOUT } from "../../utils/index.js"
import { makeNameClaimWitness, nameClaimGate } from "../../utils/claimFpcFixture.js"
import { BOOTSTRAP_PK, NAME_HASH, railMaxTx, s, setupClaimFpcSuite } from "./suite.js"

describe("ClaimFPC: allowance summary (e2e)", () => {
  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: true })
  }, TIMEOUT)

  const read = (rail: ClaimFpcRailPolicy, artifact: ContractArtifact = s.fpc.fpcArtifact) =>
    readClaimFpcAllowance(s.wallet, s.fpc.fpcAddress, artifact, s.user.getAddress(), rail.railId)

  const subscribe = async (rail: ClaimFpcRailPolicy) => {
    const user = s.user.getAddress()
    const { witness } = await makeNameClaimWitness(user, NAME_HASH, BOOTSTRAP_PK)
    const payload = await buildClaimSubscribePayload({
      fpcAddress: s.fpc.fpcAddress,
      fpcArtifact: s.fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user,
      innerCalls: [(await s.token.methods.noop().request()).calls[0]!],
      gate: nameClaimGate(witness),
    })
    await s.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
      fee: claimFpcSponsoredFee(rail.policy, []),
    })
  }

  it(
    "reports no subscription before the first batch",
    async () => {
      const allowance = await read(s.sponsoredRail)
      expect(allowance).toMatchObject({ source: "summary", subscribed: false, spendable: false })
      expect(allowance).not.toHaveProperty("renewsAt")
    },
    TIMEOUT,
  )

  it(
    "reports the opened allowance and when it renews, in chain time at the read's anchor",
    async () => {
      await subscribe(s.sponsoredRail)
      const allowance = await read(s.sponsoredRail)
      const opened = railMaxTx(s.fpc, s.sponsoredRail) - 1
      expect(allowance).toMatchObject({
        source: "summary",
        subscribed: true,
        uses: opened,
        nextUses: opened,
        spendable: true,
        available: opened,
      })
      if (allowance.source !== "summary") throw new Error("expected the summary read")
      expect(allowance.refillPeriod).toBeGreaterThan(0)
      // The window opened at the subscribe's anchor, which is no later than this read's anchor.
      expect(allowance.renewsAt! - allowance.refillPeriod).toBeLessThanOrEqual(
        allowance.anchor.timestamp,
      )
      expect(allowance.renewsAt!).toBeGreaterThan(allowance.anchor.timestamp)
    },
    TIMEOUT,
  )

  it(
    "reports a spent allowance on a rail that never renews, with no renewal time",
    async () => {
      await subscribe(s.singleShotRail)
      const allowance = await read(s.singleShotRail)
      expect(allowance).toMatchObject({
        source: "summary",
        subscribed: true,
        uses: 0,
        refillPeriod: 0,
        spendable: false,
        available: 0,
      })
      expect(allowance).not.toHaveProperty("renewsAt")
    },
    TIMEOUT,
  )

  it(
    "falls back to the older utilities when the instance's artifact has no summary",
    async () => {
      const legacyArtifact = {
        ...s.fpc.fpcArtifact,
        functions: s.fpc.fpcArtifact.functions.filter(
          (fn) => fn.name !== CLAIM_FPC_SUMMARY_FUNCTION,
        ),
      }
      const allowance = await read(s.sponsoredRail, legacyArtifact)
      expect(allowance).toEqual({
        source: "legacy",
        subscribed: true,
        uses: railMaxTx(s.fpc, s.sponsoredRail) - 1,
        maxTx: railMaxTx(s.fpc, s.sponsoredRail),
        refillPeriod: expect.any(Number),
      })
    },
    TIMEOUT,
  )
})
