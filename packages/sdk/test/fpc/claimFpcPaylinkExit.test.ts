/**
 * Paylink vouchers end to end on the real token: the creator hands one use of their allowance to the
 * link in the create batch, and a wallet holding nothing but the link -- no account, no subscription,
 * no registration -- burns the escrow to an Ethereum address through the voucher rail, enclave-signed.
 *
 * Prerequisites: pnpm sandbox:up (aztec local network, anvil, the enclave).
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { PaylinkService, type PaylinkParams } from "../../src/services/PaylinkService.js"
import {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
} from "../../src/services/paylink/paylinkVoucher.js"
import { TokenService } from "../../src/services/TokenService.js"
import { TIMEOUT, getChainTimestamp, waitForPaylinkDepositMined } from "../utils/index.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
  getClaimFPCArtifact,
  giftLeafEntry,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
  TEST_RAIL_VOUCHER,
  voucherRailSpec,
} from "../utils/claimFpcFixture.js"
import { withRecordedSends } from "../utils/claimFpcGasRecorder.js"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
import { readPublishedL1Claim } from "../utils/paylinkL1Claim.js"

const L1_RECIPIENT = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const PAYLINK_AMOUNT = 10n ** 18n
const BOOTSTRAP_PK = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("voucher")))

describe("ClaimFPC vouchers: a paylink exits to L1 with no account behind it (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let openRail: ClaimFpcRailPolicy
  let voucherRail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let paylinkService: PaylinkService
  let tokenAddress: AztecAddress

  const sponsorOn = (rail: ClaimFpcRailPolicy): ClaimSponsorContext => ({
    fpcAddress: fpc.fpcAddress,
    fpcArtifact: fpc.fpcArtifact,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  })

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet, tokenContract, teeSigner, contractService } = sandbox
    tokenAddress = tokenContract.address

    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    user = await wallet.createObsidionAccount(Fr.random(), provider)
    await sandbox.fundPrivateBalance({ amount: PAYLINK_AMOUNT * 10n, recipient: user.getAddress() })
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    const accountWitness = await classWitnessFor(await user.getContractInstance())

    // Two rails, both the shipped open policy with its gift leaf. The open rail's allowance covers
    // the subscribe, a vouchered create (two uses) and a plain create.
    const giftLeaf = await giftLeafEntry(await getClaimFPCArtifact())
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([
        openRailSpec({ maxTx: 6, extraEntries: [giftLeaf] }),
        voucherRailSpec({ extraEntries: [giftLeaf] }),
      ]),
    )
    openRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)

    // The creator subscribes with a setup-only batch on the NameClaim gate: fixture plumbing, not a
    // shipped shape, so not recorded.
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    const [pubKeyX, pubKeyY] = await provider.getPubkeys()
    const setupCall = (
      await accountContract.methods
        .entrypoint_setup_intents_only(
          padIntentHashes([]),
          Array.from(pubKeyX),
          Array.from(pubKeyY),
        )
        .request()
    ).calls[0]!
    const payload = await buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: openRail.railId,
      policy: openRail.policy,
      user: user.getAddress(),
      innerCalls: [setupCall],
      classWitnesses: [accountWitness],
      combinedAuthWitness: await provider.createAuthWit(await computeIntentsOnlySignatureHash([])),
      gate: nameClaimGate(witness),
    })
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [user.getAddress()],
      fee: claimFpcSponsoredFee(openRail.policy, []),
    })

    const userTokenService = await TokenService.create(wallet, user, tokenAddress, teeSigner)
    paylinkService = new PaylinkService(
      wallet,
      user,
      userTokenService,
      contractService,
      undefined,
      teeSigner,
    )
  }, TIMEOUT * 2)

  /** The creator's sponsored create, with or without the voucher riding it. */
  async function createLink(voucher: boolean): Promise<PaylinkParams> {
    const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
    const create = () =>
      paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenAddress,
          window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: until },
          masterSecret: Fr.random(),
          ...(voucher ? { voucher: { railId: voucherRail.railId } } : {}),
        },
        sponsorOn(openRail),
      )
    // Only the vouchered shape is new to the table; the plain create is claimFpcOxideTee's row.
    const params = voucher
      ? await withRecordedSends(
          sandbox.wallet,
          "sponsor[authorize_intents,paylink_direct.deposit,claim_fpc.gift_voucher,oxide_token.publish_da]",
          create,
        )
      : await create()
    await waitForPaylinkDepositMined(sandbox.node, params)
    return params
  }

  /** A wallet over a fresh PXE holding no account at all: what a recipient without zk.money has. */
  async function linkHolder(): Promise<ObsidionWalletTest> {
    return ObsidionWalletTest.create(sandbox.node, { dataDirectory: `pxe-holder-${Date.now()}` })
  }

  const usesOf = (holder: ObsidionWalletTest, params: PaylinkParams) =>
    paylinkVoucherUses(
      { wallet: holder, contractService: sandbox.contractService, sponsor: sponsorOn(voucherRail) },
      params,
    )

  function exit(
    holder: ObsidionWalletTest,
    params: PaylinkParams,
    opts: { flavor?: string; processorTip?: bigint } = {},
  ) {
    const run = () =>
      exitPaylinkWithVoucher({
        wallet: holder,
        contractService: sandbox.contractService,
        sponsor: sponsorOn(voucherRail),
        params,
        tokenAddress,
        signer: sandbox.teeSigner,
        l1Recipient: L1_RECIPIENT,
        ...(opts.processorTip !== undefined ? { processorTip: opts.processorTip } : {}),
      })
    return opts.flavor ? withRecordedSends(holder, opts.flavor, run) : run()
  }

  it(
    "gifts the link a voucher on create, which a wallet holding only the link spends on an exit to Ethereum",
    async () => {
      const params = await createLink(true)
      expect(params.escrowTagSecret).toBeDefined()

      const holder = await linkHolder()
      expect(await usesOf(holder, params)).toBe(1)

      const result = await exit(holder, params, {
        flavor: "sponsor[paylink_direct.claim_to_l1,oxide_token.publish_da]",
      })
      const published = await readPublishedL1Claim(
        sandbox.node,
        TxHash.fromString(result.txHash),
        tokenAddress,
        sandbox.teeSigner,
      )
      expect(published).toHaveLength(1)
      const withdrawal = published[0]!
      expect(withdrawal.l1Recipient.toString().toLowerCase()).toBe(
        L1_RECIPIENT.toString().toLowerCase(),
      )
      expect(withdrawal.amount).toBe(PAYLINK_AMOUNT)
      expect(withdrawal.processorTip).toBe(WITHDRAW_PROCESSOR_TIP)
      expect(withdrawal.proverTip).toBe(0n)
      expect(withdrawal.signedByEnclave).toBe(true)

      expect(
        await paylinkService.isPaylinkClaimed(
          DEFAULT_CONTRACTS.paylinkDirect,
          params.initHash,
          params.secret,
          params.taggingPublicKey,
        ),
      ).toBe(true)
      // The voucher is spent with the escrow; nothing is left to pay a second attempt.
      expect(await usesOf(holder, params)).toBe(0)
      await expect(exit(holder, params)).rejects.toThrow()
    },
    TIMEOUT * 3,
  )

  it(
    "refuses an exit for a link that carries no voucher, and one whose tips would eat the escrow",
    async () => {
      const params = await createLink(false)
      const holder = await linkHolder()
      expect(await usesOf(holder, params)).toBe(0)
      await expect(exit(holder, params)).rejects.toThrow(/No active subscription/i)
      // Refused before anything is built or proven.
      await expect(exit(holder, params, { processorTip: PAYLINK_AMOUNT })).rejects.toThrow(/tips/)
    },
    TIMEOUT * 2,
  )
})
