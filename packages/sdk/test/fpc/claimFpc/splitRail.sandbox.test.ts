/**
 * ClaimFPC e2e: the shared-pot escrow's whole lifecycle sponsored under the OPEN rail — setup, fund,
 * distribute, claim_payout, and the post-expiry refund — through one user's subscription.
 *
 * One of the ClaimFPC files that run side by side against one sandbox; see ./suite.ts.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { TestTokenContract, DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT, getChainTimestamp } from "../../utils/index.js"
import {
  derivePaylinkKeys,
  registerPaylinkContractWithKeys,
} from "../../../src/services/paylink/paylinkKeys.js"
import {
  buildDistributeSignatures,
  derivePotSigningPubkey,
  padSplitSignerPubkeys,
  signPotProposal,
} from "../../../src/services/paylink/potSigning.js"
import { MAX_SPLIT_MEMBERS } from "../../../src/services/paylink/processors/SplitPaylinkProcessor.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  makeNameClaimWitness,
  nameClaimGate,
} from "../../utils/claimFpcFixture.js"
import { emptyTransferMeta } from "@obsidion/core/constants"
import {
  BOOTSTRAP_PK,
  NAME_HASH,
  TRANSFER_AMOUNT,
  buildAuthorizeIntentsCall,
  buildSponsoredTransfer,
  s,
  setupClaimFpcSuite,
} from "./suite.js"

describe("ClaimFPC: the shared-pot lifecycle under the OPEN rail (e2e)", () => {
  let wallet: ObsidionWalletTest
  let recipient: AztecAddress
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let token: TestTokenContract
  let fpc: ClaimFPCFixture
  let accountContract: Contract
  let accountWitness: ClassWitnessInput
  let sponsoredRail: ClaimFpcRailPolicy
  let splitArtifact: ContractArtifact

  beforeAll(async () => {
    await setupClaimFpcSuite({ fourRailFpc: true })
    ;({
      wallet,
      recipient,
      user,
      userAuthProvider,
      token,
      fpc,
      accountContract,
      accountWitness,
      sponsoredRail,
    } = s)
    splitArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkSplit)

    // The subscription every sponsored pot call below spends: the open rail's allowance of 10
    // covers this subscribe and the lifecycle's seven txs.
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    const { call, intentHash, combinedWitness } = await buildSponsoredTransfer(
      user,
      userAuthProvider,
      1,
    )
    const payload = await buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: sponsoredRail.railId,
      policy: sponsoredRail.policy,
      user: user.getAddress(),
      innerCalls: [await buildAuthorizeIntentsCall(intentHash), call],
      classWitnesses: [accountWitness, undefined],
      intentHashes: [intentHash],
      combinedAuthWitness: combinedWitness,
      gate: nameClaimGate(witness),
    })
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [user.getAddress()],
      fee: claimFpcSponsoredFee(sponsoredRail.policy, []),
    })
  }, TIMEOUT * 2)

  it(
    "sponsors the SPLIT link lifecycle under the OPEN entry (setup, fund, distribute, claim_payout, refund)",
    async () => {
      const POT_AMOUNT = TRANSFER_AMOUNT
      // Roster: the user (creator, slot 0) plus a passive second member; threshold 1 so the
      // creator's off-chain signature pays out.
      const members = [user.getAddress(), recipient]
      const paddedMembers = [...members]
      while (paddedMembers.length < 10) paddedMembers.push(AztecAddress.ZERO)
      const userMaster = Fr.random()
      const { x: pkX, y: pkY } = padSplitSignerPubkeys([
        await derivePotSigningPubkey(userMaster),
        await derivePotSigningPubkey(Fr.random()),
      ])
      const roster = [paddedMembers, pkX, pkY] as const
      const amounts = [POT_AMOUNT, ...Array.from({ length: 9 }, () => 0n)]
      const signedDistribute = async (potAddress: AztecAddress) => {
        const { signature } = await signPotProposal({
          masterSecret: userMaster,
          potAddress,
          chainId: user.getChainId(),
          version: user.getVersion(),
          amounts: amounts.slice(0, 2),
        })
        return buildDistributeSignatures(2, [{ memberIndex: 0, signature }])
      }

      const makeEscrow = async () => {
        const keys = await derivePaylinkKeys({
          secretKey: Fr.random(),
          taggingSecret: Fr.random(),
        })
        const instance = await getContractInstanceFromInstantiationParams(splitArtifact, {
          salt: new Fr(0n),
          publicKeys: keys.publicKeys,
        })
        await registerPaylinkContractWithKeys({
          wallet,
          instance,
          artifact: splitArtifact,
          keyMaterial: keys,
        })
        await wallet.registerSender(instance.address)
        return {
          instance,
          escrow: Contract.at(instance.address, splitArtifact, wallet),
          witness: await classWitnessFor(instance),
        }
      }

      // A split call authorized BY the member: msg_sender is the FPC, so the escrow consumes
      // the member's authwit over the fresh-nonce'd call intent (caller = the FPC).
      const sponsorSplitCall = async (
        target: Awaited<ReturnType<typeof makeEscrow>>,
        interaction: ReturnType<Contract["methods"][string]>,
        opts?: { callAuthwit?: boolean; pullAmount?: bigint; pullNonce?: Fr },
      ) => {
        const intentHashes: Fr[] = []
        if (opts?.callAuthwit !== false) {
          intentHashes.push(
            await computeAuthWitMessageHash(
              { caller: fpc.fpcAddress, action: interaction },
              { chainId: user.getChainId(), version: user.getVersion() },
            ),
          )
        }
        if (opts?.pullAmount !== undefined) {
          // The pull intent hashes over the same `transfer_nonce` the fund call carries.
          const pull = token.methods.transfer(
            user.getAddress(),
            target.instance.address,
            opts.pullAmount,
            emptyTransferMeta(),
            opts.pullNonce ?? 0,
          )
          intentHashes.push(
            await computeAuthWitMessageHash(
              { caller: target.instance.address, action: pull },
              { chainId: user.getChainId(), version: user.getVersion() },
            ),
          )
        }
        // setup takes no authwit; give authorize_intents a unique dummy intent so the
        // intents-hash slot's init nullifier never collides across txs.
        if (intentHashes.length === 0) intentHashes.push(Fr.random())
        const combinedWitness = await userAuthProvider.createAuthWit(
          await computeIntentsOnlySignatureHash(intentHashes),
        )
        const authCall = (
          await accountContract.methods.authorize_intents(padIntentHashes(intentHashes)).request()
        ).calls[0]!
        const innerCalls = [authCall, (await interaction.request()).calls[0]!]
        const payload = await buildClaimSponsorPayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: sponsoredRail.railId,
          policy: sponsoredRail.policy,
          user: user.getAddress(),
          innerCalls,
          classWitnesses: [accountWitness, target.witness],
          intentHashes,
          combinedAuthWitness: combinedWitness,
        })
        await wallet.sendTx(payload, {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress(), target.instance.address],
          fee: claimFpcSponsoredFee(sponsoredRail.policy, innerCalls),
        })
      }

      // ── Link A: the full pay-out path ──
      const untilA = BigInt((await getChainTimestamp(wallet.node)) + 86400)
      const linkA = await makeEscrow()
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.setup(...roster, 2, 0, 1, untilA, token.address),
        { callAuthwit: false },
      )
      const nonceA = Fr.random()
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.fund(...roster, user.getAddress(), POT_AMOUNT, Fr.random(), nonceA),
        { pullAmount: POT_AMOUNT, pullNonce: nonceA },
      )
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.distribute(
          ...roster,
          user.getAddress(),
          amounts,
          // Only the user (slot 0) funded above.
          [true, ...Array.from({ length: MAX_SPLIT_MEMBERS - 1 }, () => false)],
          await signedDistribute(linkA.instance.address),
          Fr.random(),
        ),
      )
      const balanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      await sponsorSplitCall(
        linkA,
        linkA.escrow.methods.claim_payout(...roster, user.getAddress(), Fr.random()),
      )
      const balanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      expect(BigInt(balanceAfter) - BigInt(balanceBefore)).toBe(POT_AMOUNT)

      // ── Link B: the post-expiry reclaim path. The short expiry has elapsed by the time the
      // refund proves (each sponsored tx above takes seconds of wall clock). ──
      const untilB = BigInt((await getChainTimestamp(wallet.node)) + 2)
      const linkB = await makeEscrow()
      await sponsorSplitCall(
        linkB,
        linkB.escrow.methods.setup(...roster, 2, 0, 1, untilB, token.address),
        { callAuthwit: false },
      )
      const nonceB = Fr.random()
      await sponsorSplitCall(
        linkB,
        linkB.escrow.methods.fund(...roster, user.getAddress(), POT_AMOUNT, Fr.random(), nonceB),
        { pullAmount: POT_AMOUNT, pullNonce: nonceB },
      )
      const refundBalanceBefore = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      await sponsorSplitCall(
        linkB,
        linkB.escrow.methods.refund(...roster, user.getAddress(), Fr.random()),
      )
      const refundBalanceAfter = (
        await token.methods.balance_of(user.getAddress()).simulate({ from: user.getAddress() })
      ).result
      expect(BigInt(refundBalanceAfter) - BigInt(refundBalanceBefore)).toBe(POT_AMOUNT)
    },
    TIMEOUT,
  )
})
