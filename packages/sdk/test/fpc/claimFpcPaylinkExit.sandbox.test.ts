/**
 * Paylink vouchers end to end on the real token: the creator hands one use of their allowance to the
 * link in the create batch, and a wallet holding nothing but the link -- no account, no subscription,
 * no registration -- burns the escrow to an Ethereum address through the voucher rail, enclave-signed.
 *
 * Prerequisites: pnpm sandbox:up (aztec local network, anvil, the enclave).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import {
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import { WITHDRAW_RELAYER_TIP, emptyTransferMeta } from "@obsidion/core/constants"
import {
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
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
import {
  TIMEOUT,
  GOOGLE_CLIENT_ID,
  restoreFetch,
  getChainTimestamp,
  waitForPaylinkDepositMined,
} from "../utils/index.js"
import { generateZkJwtFixtureForCaller } from "../utils/generateZkJwtFixture.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../utils/zkJwtFixtureHelpers.js"
import { OidcKeyRegistryServer } from "../../src/services/OidcKeyRegistryServer.js"
import { paylinkL1Caller, type PaylinkL1Proof } from "../../src/services/paylink/paylinkL1Claim.js"
import { plainUserPayload } from "../../src/services/plainWithdrawal.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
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
import { finalizePaylinkWithdrawal } from "../utils/finalizePaylinkWithdrawal.js"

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
  let emailFixture: ZkJwtFixture
  let registryAddress: AztecAddress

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

    // Both rails use the shipped BY_ANY policy, which includes gift_voucher.
    // Allowance covers the direct and email creation/claim cases below.
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 }), voucherRailSpec()]),
    )
    openRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)

    // The creator subscribes with the account call alone on the NameClaim gate: fixture plumbing,
    // not a shipped shape, so not recorded.
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    const authorizeCall = (
      await accountContract.methods.authorize_intents(padIntentHashes([])).request()
    ).calls[0]!
    const payload = await buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: openRail.railId,
      policy: openRail.policy,
      user: user.getAddress(),
      innerCalls: [authorizeCall],
      classWitnesses: [accountWitness],
      combinedAuthWitness: await provider.createAuthWit(
        await computeIntentsOnlyAuthWitHash(
          user.getAddress(),
          { chainId: user.getChainId(), version: user.getVersion() },
          [],
        ),
      ),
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
  async function createLink(voucher: boolean, email = false): Promise<PaylinkParams> {
    const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
    const create = () =>
      paylinkService.createSponsoredPaylink(
        {
          amount: PAYLINK_AMOUNT,
          token: tokenAddress,
          window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: until },
          masterSecret: Fr.random(),
          ...(email
            ? {
                email: {
                  address: "johnny@obsidion.xyz",
                  registryAddress,
                  vkeyHash: fixtureVkeyHash(emailFixture),
                },
              }
            : {}),
          ...(voucher ? { voucher: { railId: voucherRail.railId } } : {}),
        },
        sponsorOn(openRail),
      )
    // Only the vouchered shape is new to the table; the plain create is claimFpcOxideTee's row.
    const params = voucher
      ? await withRecordedSends(
          sandbox.wallet,
          `sponsor[authorize_intents,paylink_${
            email ? "email" : "direct"
          }.deposit,claim_fpc.gift_voucher,oxide_token.publish_da]`,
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
    opts: { flavor?: string; proverTip?: bigint; zkProof?: PaylinkL1Proof } = {},
  ) {
    const run = () =>
      exitPaylinkWithVoucher({
        wallet: holder,
        contractService: sandbox.contractService,
        withdrawal: sandbox.withdrawal,
        sponsor: sponsorOn(voucherRail),
        params,
        tokenAddress,
        signer: sandbox.teeSigner,
        l1Recipient: L1_RECIPIENT,
        zkProof: opts.zkProof,
        ...(opts.proverTip !== undefined ? { proverTip: opts.proverTip } : {}),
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
        flavor:
          "sponsor[paylink_direct.claim_to_l1,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
      })
      const published = await readPublishedL1Claim(
        sandbox.node,
        TxHash.fromString(result.txHash),
        tokenAddress,
        sandbox.teeSigner,
      )
      expect(published).toHaveLength(1)
      const withdrawal = published[0]!
      expect(withdrawal.recipient.toString().toLowerCase()).toBe(
        L1_RECIPIENT.toString().toLowerCase(),
      )
      expect(withdrawal.amount).toBe(PAYLINK_AMOUNT)
      expect(withdrawal.relayerTip).toBe(WITHDRAW_RELAYER_TIP)
      expect(withdrawal.proverTip).toBe(0n)
      expect(withdrawal.signedByEnclave).toBe(true)

      expect(await paylinkService.isPaylinkClaimed(params)).toBe(true)
      // The voucher is spent with the escrow; nothing is left to pay a second attempt.
      expect(await usesOf(holder, params)).toBe(0)
      await expect(exit(holder, params)).rejects.toThrow()
    },
    TIMEOUT * 3,
  )

  it(
    "claims into a fresh account and burns a slice to L1 in the same voucher batch",
    async () => {
      const params = await createLink(true)
      const holder = await linkHolder()
      const provider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const secret = Fr.random()
      const fresh = await holder.createObsidionAccount(secret, provider)
      await holder.registerContract(
        await fresh.getContractInstance(),
        await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest),
        secret,
      )

      await ensureContractRegisteredInPXE(holder.pxe, sandbox.node, tokenAddress, () =>
        sandbox.contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
      )
      const freshTokens = await TokenService.create(holder, fresh, tokenAddress, sandbox.teeSigner)
      const svc = new PaylinkService(
        holder,
        fresh,
        freshTokens,
        sandbox.contractService,
        undefined,
        sandbox.teeSigner,
      )
      // What a registration SIPA needs: the sweep fee plus the relayer tip the executor pays.
      const SLICE = 5n * 10n ** 17n + WITHDRAW_RELAYER_TIP
      const split = (amount: bigint, proverTip = 0n) =>
        svc.claimSponsoredPaylink(params, sponsorOn(voucherRail), {
          voucher: {
            railId: voucherRail.railId,
            withdraw: {
              l1Recipient: L1_RECIPIENT,
              amount,
              proverTip,
              withdrawal: sandbox.withdrawal,
            },
          },
        })

      // The escrow refuses a split that leaves either side empty, and the token a prover tip above
      // the slice. The SDK's payout plan refuses the first and last itself, so these simulate the
      // escrow call directly, as the creator.
      const { contract: escrow } = await paylinkService.reconstructPaylinkContract(params)
      const direct = (withdrawal: bigint, proverTip = 0n) =>
        escrow.methods.claim_with_withdrawal!(
          fresh.getAddress(),
          withdrawal,
          L1_RECIPIENT,
          Fr.ZERO,
          proverTip,
          emptyTransferMeta(),
        ).simulate({ from: user.getAddress(), additionalScopes: [escrow.address] })
      await expect(direct(0n)).rejects.toThrow(/withdrawal required/)
      await expect(direct(PAYLINK_AMOUNT)).rejects.toThrow(/withdrawal must leave a payout/)
      await expect(direct(SLICE, SLICE + 1n)).rejects.toThrow(/prover tip exceeds amount/)

      const txHash = await withRecordedSends(
        holder,
        "sponsor[paylink_direct.claim_with_withdrawal,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
        () => split(SLICE),
      )

      expect(await freshTokens.getBalance()).toBe(PAYLINK_AMOUNT - SLICE)
      const published = await readPublishedL1Claim(
        sandbox.node,
        TxHash.fromString(txHash),
        tokenAddress,
        sandbox.teeSigner,
      )
      expect(published).toHaveLength(1)
      expect(published[0]!.amount).toBe(SLICE)
      expect(published[0]!.recipient.toString().toLowerCase()).toBe(
        L1_RECIPIENT.toString().toLowerCase(),
      )
      expect(await usesOf(holder, params)).toBe(0)

      // The escrow is spent, not just its voucher: its nullifier is out and a payout on the creator's
      // own subscription finds no balance left.
      expect(await svc.isPaylinkClaimed(params)).toBe(true)
      await expect(
        paylinkService.claimSponsoredPaylinkToL1(
          params,
          L1_RECIPIENT,
          { proverTip: 0n, withdrawal: sandbox.withdrawal },
          sponsorOn(openRail),
        ),
      ).rejects.toThrow(/Balance too low/)
    },
    TIMEOUT * 3,
  )

  it(
    "pays an L2 claim into a fresh, unregistered account with the link's voucher",
    async () => {
      const params = await createLink(true)
      const holder = await linkHolder()
      const provider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      // What signup leaves behind: keys and an instance the PXE knows, nothing on chain. The
      // shared ContractService registers into the sandbox wallet's PXE, so the holder's is fed here.
      const secret = Fr.random()
      const fresh = await holder.createObsidionAccount(secret, provider)
      await holder.registerContract(
        await fresh.getContractInstance(),
        await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest),
        secret,
      )

      await ensureContractRegisteredInPXE(holder.pxe, sandbox.node, tokenAddress, () =>
        sandbox.contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
      )
      const freshTokens = await TokenService.create(holder, fresh, tokenAddress, sandbox.teeSigner)
      const svc = new PaylinkService(
        holder,
        fresh,
        freshTokens,
        sandbox.contractService,
        undefined,
        sandbox.teeSigner,
      )
      expect(await usesOf(holder, params)).toBe(1)

      await withRecordedSends(
        holder,
        "sponsor[authorize_intents,paylink_direct.claim,oxide_token.publish_da]",
        () =>
          svc.claimSponsoredPaylink(params, sponsorOn(voucherRail), {
            voucher: { railId: voucherRail.railId },
          }),
      )

      expect(await freshTokens.getBalance()).toBe(PAYLINK_AMOUNT)
      expect(await usesOf(holder, params)).toBe(0)
      await expect(
        svc.claimSponsoredPaylink(params, sponsorOn(voucherRail), {
          voucher: { railId: voucherRail.railId },
        }),
      ).rejects.toThrow()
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
      await expect(exit(holder, params, { proverTip: PAYLINK_AMOUNT })).rejects.toThrow(
        /relayer tip/,
      )
    },
    TIMEOUT * 2,
  )

  it("gifts and redeems an email voucher, then supports an unvouchered registered email exit", async () => {
    const caller = await paylinkL1Caller({
      executor: EthAddress.fromString(sandbox.withdrawal.tuple!.plainWithdrawalExecutor!),
      userPayload: plainUserPayload(L1_RECIPIENT),
    })
    emailFixture = await generateZkJwtFixtureForCaller(caller.toString(), { persist: false })
    const registryServer = new OidcKeyRegistryServer(
      sandbox.wallet,
      sandbox.accounts[0]!,
      Fr.random().toString(),
      sandbox.contractService,
    )
    const registry = await registryServer.deployOidcKeyRegistryAndInitialize(GOOGLE_CLIENT_ID)
    registryAddress = registry.address
    const registryArtifact = await sandbox.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    await registerFixtureRegistryEntries({
      registryServer,
      contractService: sandbox.contractService,
      wallet: sandbox.wallet,
      oidcKeyRegistryAddress: registryAddress,
      registryArtifact,
      deployerAccount: sandbox.accounts[0]!,
      fixture: emailFixture,
    })
    const { zkProof } = toZkProofClaimInput(emailFixture)
    const params = await createLink(true, true)
    const holder = await linkHolder()
    await holder.pxe.registerContractClass(registryArtifact)
    await holder.pxe.registerContract((await sandbox.node.getContract(registryAddress))!)
    expect(await usesOf(holder, params)).toBe(1)
    // Client-side rejection must leave both the voucher and escrow available.
    await expect(
      exit(holder, params, {
        zkProof: { ...zkProof, public_inputs: ["0x01", ...zkProof.public_inputs.slice(1)] },
      }),
    ).rejects.toThrow(/not bound to the withdrawal payout/)
    expect(await usesOf(holder, params)).toBe(1)
    const result = await exit(holder, params, {
      zkProof,
      flavor:
        "sponsor[paylink_email.claim_to_l1,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
    })
    const [published] = await readPublishedL1Claim(
      sandbox.node,
      TxHash.fromString(result.txHash),
      tokenAddress,
      sandbox.teeSigner,
    )
    expect(published!.recipient.equals(L1_RECIPIENT)).toBe(true)
    expect(published!.signedByEnclave).toBe(true)
    expect(await usesOf(holder, params)).toBe(0)
    await expect(exit(holder, params, { zkProof })).rejects.toThrow()

    const registered = await createLink(false, true)
    const burn = await withRecordedSends(
      sandbox.wallet,
      "sponsor[authorize_intents,paylink_email.claim_to_l1,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
      () =>
        paylinkService.claimSponsoredPaylinkToL1(
          registered,
          L1_RECIPIENT,
          { proverTip: 0n, withdrawal: sandbox.withdrawal },
          sponsorOn(openRail),
          { zkProof },
        ),
    )
    const [registeredWithdrawal] = await readPublishedL1Claim(
      sandbox.node,
      TxHash.fromString(burn.txHash),
      tokenAddress,
      sandbox.teeSigner,
    )
    expect(registeredWithdrawal!.recipient.equals(L1_RECIPIENT)).toBe(true)
    await finalizePaylinkWithdrawal(
      sandbox,
      result.txHash as Hex,
      L1_RECIPIENT.toString(),
      PAYLINK_AMOUNT - WITHDRAW_RELAYER_TIP,
    )
    await finalizePaylinkWithdrawal(
      sandbox,
      burn.txHash as Hex,
      L1_RECIPIENT.toString(),
      PAYLINK_AMOUNT - WITHDRAW_RELAYER_TIP,
    )
  }, 1_200_000)

  afterAll(() => restoreFetch())
})
