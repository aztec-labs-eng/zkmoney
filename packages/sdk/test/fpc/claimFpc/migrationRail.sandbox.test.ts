/**
 * ClaimFPC e2e: the migration rail's gate. It admits the holder of a bootstrap key whose account
 * the domain owner claimed a name for by the cutoff, once per key and with no L1 message.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { ClaimFPCContract, type TestTokenContract } from "@obsidion/contracts"
import {
  type ClaimFpcRailPolicy,
  type MigrationWitness,
  buildClaimSubscribePayload,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { claimFpcRegistrationSubscribed } from "../../../src/services/migration/migrationBootstrap.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  AZTEC,
  TEST_MIGRATION_CLAIM_DEADLINE,
  TEST_RAIL_MIGRATION,
  type ClaimFPCFixture,
  fixtureRail,
  makeMigrationWitness,
  makeTestClaimFpcConfig,
  migrationGate,
  openRailSpec,
  setupClaimFPC,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { NAME_HASH, feeLimitOf, freshFundedUser, s, setupClaimFpcSuite, txHashOf } from "./suite.js"

const ALLOWANCE = 40n * AZTEC
const WEEK_SECONDS = 604_800n

describe("ClaimFPC: migration rail (e2e)", () => {
  let wallet: ObsidionWalletTest
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy

  /** `account` subscribing to the migration rail on `witness`, with one no-op call. */
  const subscribe = async (account: ObsidionAccount, witness: MigrationWitness) =>
    wallet.sendTx(
      await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: account.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
        gate: migrationGate(witness),
      }),
      {
        from: NO_FROM,
        sendMessagesAs: account.getAddress(),
        additionalScopes: [account.getAddress()],
      },
    )

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({ wallet, token } = s)
    fpc = await setupClaimFPC(
      wallet,
      s.admin,
      s.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([
        openRailSpec({
          name: TEST_RAIL_MIGRATION,
          gate: "migration",
          allowance: ALLOWANCE,
          refillPeriod: WEEK_SECONDS,
        }),
      ]),
    )
    rail = fixtureRail(fpc, TEST_RAIL_MIGRATION)
  }, TIMEOUT)

  it(
    "admits a key whose account was claimed by the cutoff, once",
    async () => {
      const bootstrapPk = generatePrivateKey()
      const { witness } = await makeMigrationWitness(NAME_HASH, bootstrapPk)
      const { account } = await freshFundedUser()
      // The wallet reads the rail's subscription from chain by the key alone.
      const subscribed = () =>
        claimFpcRegistrationSubscribed(wallet.node, fpc.fpcAddress, witness.keyWitness, rail.railId)
      expect(await subscribed()).toBe(false)

      const sent = await subscribe(account, witness)

      expect(await subscribed()).toBe(true)
      const { result } = await ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)
        .methods.get_allowance(account.getAddress(), rail.railId)
        .simulate({ from: account.getAddress() })
      expect(BigInt(result as bigint)).toBe(ALLOWANCE - (await feeLimitOf(txHashOf(sent))))

      // The rail's one-subscription nullifier keys on the key, so another claim over the same
      // account opens nothing more, even for another L2 address.
      const again = await makeMigrationWitness(NAME_HASH, bootstrapPk)
      await expect(subscribe((await freshFundedUser()).account, again.witness)).rejects.toThrow(
        /Existing nullifier/,
      )
    },
    TIMEOUT * 3,
  )

  it(
    "refuses a claim whose deadline is past the cutoff",
    async () => {
      const { witness } = await makeMigrationWitness(NAME_HASH, generatePrivateKey(), {
        deadline: TEST_MIGRATION_CLAIM_DEADLINE + 1n,
      })
      await expect(subscribe((await freshFundedUser()).account, witness)).rejects.toThrow(
        /claim is newer than the migration cutoff/,
      )
    },
    TIMEOUT,
  )

  it(
    "refuses a claim over an account the proven key does not derive",
    async () => {
      // The gate derives the account from the key, so a claim the domain owner signed for
      // another holder's account does not verify.
      const other = privateKeyToAccount(generatePrivateKey()).address
      const { witness } = await makeMigrationWitness(NAME_HASH, generatePrivateKey(), {
        signFor: other,
      })
      await expect(subscribe((await freshFundedUser()).account, witness)).rejects.toThrow(
        /invalid NameClaim signature/,
      )
    },
    TIMEOUT,
  )
})
