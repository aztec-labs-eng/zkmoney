/**
 * ClaimFPC e2e: how a rail's configuration binds, each case on an FPC of its own: an exhausted
 * allowance and its refill, a gate selector that is not a gate, a declared fee above the per-batch
 * budget, and a per-call policy. The subscription nullifier is siloed per instance, so the user needs
 * no subscription elsewhere.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { NO_FROM, BaseAccount } from "@aztec-labs/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { FunctionCall, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { ExecutionPayload, type TxHash } from "@aztec-labs/stdlib/tx"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { keccak256, toBytes, type Hex } from "viem"
import {
  TestTokenContract,
  ClaimFPCContract,
  ContractService,
  DEFAULT_CONTRACTS,
  Network,
  NodeContractServiceStorage,
  claimFpcOverheadGas,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import type { PXE } from "@aztec-labs/pxe/server"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { OidcKeyRegistryServer } from "../../../src/services/OidcKeyRegistryServer.js"
import { GOOGLE_CLIENT_ID, restoreFetch } from "../../utils/index.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
} from "../../utils/zkJwtFixtureHelpers.js"
import { generateZkJwtFixtureForCaller } from "../../utils/generateZkJwtFixture.js"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH,
  type ClaimFpcMeasuredTx,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcCallGas,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  TIMEOUT,
  deployTestToken,
  getChainTimestamp,
  mintTokensToPrivate,
} from "../../utils/index.js"
import { setupTest } from "../../utils/helper.js"
import { waitForSandboxL1ToL2Message } from "../../../src/utils/helper.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../../src/services/paylink/paylinkKeys.js"
import {
  TEST_CLAIM_FPC_PASSWORD,
  TEST_MAX_FEE_PER_GAS,
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  byAnyEntry,
  classWitnessFor,
  fixtureRail,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  makeTestRegistrant,
  noGate,
  openRailSpec,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
  TEST_RAIL_VOUCHER,
  type TestRegistrant,
  voucherRailSpec,
} from "../../utils/claimFpcFixture.js"
import { withClaimFpcGasCapture, withClaimFpcGasRecord } from "../../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../../utils/claimFpcShapes.js"
import { emptyTransferMeta } from "@obsidion/core/constants"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  deliverRegistrationMessage,
  freshFundedUser,
  intentsAuthWitHash,
  railMaxTx,
  repointContractService,
  s,
  setupClaimFpcSuite,
  transferInteraction,
} from "./suite.js"

describe("ClaimFPC: rail-scoped sponsorship (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let recipient: AztecAddress
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let paylinkArtifact: ContractArtifact
  let emailArtifact: ContractArtifact
  let accountArtifact: ContractArtifact
  let accountContract: Contract
  let accountWitness: ClassWitnessInput
  let sponsoredRail: ClaimFpcRailPolicy
  let singleShotRail: ClaimFpcRailPolicy
  let messageRail: ClaimFpcRailPolicy
  let messageRailAlt: ClaimFpcRailPolicy
  let contractService: ContractService
  let inboxAddress: Hex
  let rollupVersion: number
  let portalL1: ReturnType<typeof testL1Client>

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: false })
    ;({
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      recipient,
      user,
      userAuthProvider,
      token,
      fpc,
      fpcContract,
      paylinkArtifact,
      emailArtifact,
      accountArtifact,
      accountContract,
      accountWitness,
      sponsoredRail,
      singleShotRail,
      messageRail,
      messageRailAlt,
      contractService,
      inboxAddress,
      rollupVersion,
      portalL1,
    } = s)
  }, TIMEOUT)

  it(
    "sponsor: an exhausted allowance refuses, then refills after the refill period",
    async () => {
      // Tiny second FPC: allowance 2 (subscribe consumes 1), short refill window.
      // The SAME user re-subscribes here -- the subscription nullifier is siloed
      // per FPC instance -- with the same open policy so the transfer stays sponsorable.
      // The window must outlast the three sends before the refusal: files running beside this
      // one mine blocks too, and each block moves the chain clock one 72s slot.
      const REFILL_SECONDS = 1800
      const fpc2 = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          openRailSpec({ maxTx: 2, refillPeriodSeconds: BigInt(REFILL_SECONDS) }),
        ]),
      )
      const fpc2Rail = fixtureRail(fpc2, TEST_RAIL_REGISTERED)
      const fpc2Contract = ClaimFPCContract.at(fpc2.fpcAddress, fpc2.fpcArtifact, wallet)
      const sendOpts = {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        // Every send below — the subscribe included — carries [authorize_intents, transfer].
        fee: claimFpcSponsoredFee(fpc2Rail.policy, [
          { name: "authorize_intents" },
          { name: "transfer" },
        ]),
      }

      const sponsorOnce = async (nonce: number) => {
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          nonce,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        return buildClaimSponsorPayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          railId: fpc2Rail.railId,
          policy: fpc2Rail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
        })
      }

      // Subscribe (first use: allowance 2 -> 1).
      {
        const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
        const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
          user,
          userAuthProvider,
          30,
          TRANSFER_AMOUNT,
          fpc2.fpcAddress,
        )
        const payload = await buildClaimSubscribePayload({
          fpcAddress: fpc2.fpcAddress,
          fpcArtifact: fpc2.fpcArtifact,
          railId: fpc2Rail.railId,
          policy: fpc2Rail.policy,
          user: user.getAddress(),
          innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
          classWitnesses: [accountWitness, undefined],
          intentHashes: [intentHash],
          combinedAuthWitness: combinedWitness,
          gate: nameClaimGate(witness),
        })
        await wallet.sendTx(payload, sendOpts)
      }

      // Second use exhausts the allowance (uses 1 -> 0)...
      await wallet.sendTx(await sponsorOnce(31), sendOpts)
      // ...so the next sponsor refuses.
      await expect(wallet.sendTx(await sponsorOnce(32), sendOpts)).rejects.toThrow(
        /allowance exhausted/i,
      )

      // Advance chain time past the window (the sandbox clock warps per block;
      // each mint mines one). Bounded so a stuck clock fails loudly.
      const start = await getChainTimestamp(wallet.node)
      for (let i = 0; i < 40; i++) {
        if ((await getChainTimestamp(wallet.node)) >= start + REFILL_SECONDS) break
        await mintTokensToPrivate(token, wallet, recipient, 1n, {
          from: admin.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
      }
      expect(await getChainTimestamp(wallet.node)).toBeGreaterThanOrEqual(start + REFILL_SECONDS)

      // The refill grants a fresh allowance (2 -> this use leaves 1).
      await wallet.sendTx(await sponsorOnce(33), sendOpts)
      const uses = await fpc2Contract.methods
        .get_subscription_uses(user.getAddress(), fpc2Rail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(fpc2, fpc2Rail) - 1)
    },
    TIMEOUT * 3,
  )

  it(
    "refuses a rail whose gate selector is not one of the contract's gates",
    async () => {
      // A rail is only as good as its configured selector: `subscribe` dispatches whatever the
      // config names, and anything that is not a gate cannot produce a receipt.
      const notAGate = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 2 })])
      notAGate.config.rails[0]!.gate_selector = new Fr(0xdeadbeefn)
      const brokenFpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, notAGate)
      const brokenRail = fixtureRail(brokenFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      await expect(
        (async () => {
          const payload = await buildClaimSubscribePayload({
            fpcAddress: brokenFpc.fpcAddress,
            fpcArtifact: brokenFpc.fpcArtifact,
            railId: brokenRail.railId,
            policy: brokenRail.policy,
            user: user.getAddress(),
            innerCalls: [(await token.methods.noop().request()).calls[0]!],
            gate: nameClaimGate(witness),
          })
          return wallet.sendTx(payload, {
            from: NO_FROM,
            sendMessagesAs: user.getAddress(),
            additionalScopes: [user.getAddress()],
            fee: claimFpcSponsoredFee(brokenRail.policy, []),
          })
        })(),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "rejects a declared fee above the ByAny entry's per-batch budget",
    async () => {
      // A near-zero `ByAny` budget: the flat declaration (the caps at the wallet's priced
      // fee-per-gas) cannot fit inside it, so the private fee assert refuses before proving.
      const tinyFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig(
          [
            {
              name: TEST_RAIL_REGISTERED,
              gate: "nameClaim",
              entries: [{ ...byAnyEntry(), max_fee: 1n }],
              maxTx: 2,
            },
          ],
          { maxFeePerGas: 1n },
        ),
      )
      const tinyRail = fixtureRail(tinyFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const payload = await buildClaimSubscribePayload({
        fpcAddress: tinyFpc.fpcAddress,
        fpcArtifact: tinyFpc.fpcArtifact,
        railId: tinyRail.railId,
        policy: tinyRail.policy,
        user: user.getAddress(),
        innerCalls: [(await token.methods.noop().request()).calls[0]!],
        gate: nameClaimGate(witness),
      })
      await expect(
        wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: claimFpcSponsoredFee(tinyRail.policy, []),
        }),
      ).rejects.toThrow(/Gas settings exceed whitelist max_fee/i)
    },
    TIMEOUT,
  )

  it(
    "sponsors a per-call policy's committed calls and refuses anything else",
    async () => {
      // The whitelist shape, end to end, on its own FPC (the subscription nullifier is siloed per
      // instance, so the same user can subscribe again). Entries are budgeted the way the deploy
      // budgets them — the sdk's inventory gas at the config's fee-per-gas — so this pins the
      // client's inventory declaration against the circuit's summed ceiling; the flat caps that an
      // open policy would use never enter.
      const pricedInventory = (name: string) => {
        const gas = claimFpcCallGas({ name })
        return (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * TEST_MAX_FEE_PER_GAS
      }
      const perCallFpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([
          {
            name: TEST_RAIL_REGISTERED,
            gate: "nameClaim",
            entries: [
              {
                kind: KIND_BY_ADDRESS,
                target: token.address.toField(),
                selector: (await token.methods.transfer.selector()).toField(),
                max_fee: pricedInventory("transfer"),
              },
              {
                kind: KIND_BY_CLASS,
                target: accountWitness.classId,
                selector: (await accountContract.methods.authorize_intents!.selector()).toField(),
                max_fee: pricedInventory("authorize_intents"),
              },
            ],
            maxTx: 2,
          },
        ]),
      )
      const perCallRail = fixtureRail(perCallFpc, TEST_RAIL_REGISTERED)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
      const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
        user,
        userAuthProvider,
        40,
        TRANSFER_AMOUNT,
        perCallFpc.fpcAddress,
      )
      const innerCalls = [await buildAuthorizeIntentsCall(intentHash), call]
      const payload = await buildClaimSubscribePayload({
        fpcAddress: perCallFpc.fpcAddress,
        fpcArtifact: perCallFpc.fpcArtifact,
        railId: perCallRail.railId,
        policy: perCallRail.policy,
        user: user.getAddress(),
        innerCalls,
        classWitnesses: [accountWitness, undefined],
        intentHashes: [intentHash],
        combinedAuthWitness: combinedWitness,
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(perCallRail.policy, innerCalls),
      })
      const uses = await ClaimFPCContract.at(perCallFpc.fpcAddress, perCallFpc.fpcArtifact, wallet)
        .methods.get_subscription_uses(user.getAddress(), perCallRail.railId)
        .simulate({ from: user.getAddress() })
      expect(Number(uses.result)).toBe(railMaxTx(perCallFpc, perCallRail) - 1)

      // Nothing else dispatches: the call has no committed entry, so the builder refuses before
      // simulation — the circuit refuses the same call with `call not whitelisted`.
      await expect(
        buildClaimSponsorPayload({
          fpcAddress: perCallFpc.fpcAddress,
          fpcArtifact: perCallFpc.fpcArtifact,
          railId: perCallRail.railId,
          policy: perCallRail.policy,
          user: user.getAddress(),
          innerCalls: [
            (await token.methods.mint_to_private(user.getAddress(), 1n).request()).calls[0]!,
          ],
        }),
      ).rejects.toThrow(/policy has no entry/i)
    },
    TIMEOUT,
  )
})
