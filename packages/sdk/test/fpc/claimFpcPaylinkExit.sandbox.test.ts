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
  SIPABroadcasterContract,
  ensureContractRegisteredInPXE,
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
} from "@obsidion/contracts"
import { GOLDEN_TICKET_PROVER_TIP, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { encodeWithdrawalBroadcast } from "@oxide/l1-contracts"
import {
  L1OperationConditionKind,
  extractL1Operations,
  l1OperationEventSelector,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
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
import type { PaylinkL1Proof } from "../../src/services/paylink/paylinkL1Claim.js"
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
/** Stands in for a registration SIPA: the exit only names its destination. */
const REGISTRATION_SIPA = EthAddress.fromString("0x3333333333333333333333333333333333333333")
/** The release operation's calldata only names it; no relayer runs against this fixture. */
const SUBSIDY_MANAGER = "0x4444444444444444444444444444444444444444"
const PAYLINK_AMOUNT = 10n ** 18n
/** A golden-ticket link: above the threshold and the registration's minimum with both tips. */
const TICKET_AMOUNT = 3n * 10n ** 18n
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
  let broadcaster: SIPABroadcasterContract
  /** The sandbox deployment as an l1-operation one: releases are discovered from broadcasts. */
  let releaseTuple: OxideEnvTuple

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
    // Every link below comes out of this balance, the two 3-token ticket links included.
    await sandbox.fundPrivateBalance({ amount: PAYLINK_AMOUNT * 20n, recipient: user.getAddress() })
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

    broadcaster = (
      await SIPABroadcasterContract.deploy(wallet, await getSipaBroadcasterArtifact()).send!({
        from: sandbox.accounts[0]!.getAddress(),
        fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod },
      })
    ).contract
    releaseTuple = {
      ...sandbox.withdrawal.tuple!,
      withdrawalProtocol: "l1-operation",
      l2SipaBroadcaster: broadcaster.address.toString(),
      withdrawalSubsidyManager: SUBSIDY_MANAGER,
    } as OxideEnvTuple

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
  async function createLink(
    voucher: boolean,
    email = false,
    amount = PAYLINK_AMOUNT,
  ): Promise<PaylinkParams> {
    const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
    const create = () =>
      paylinkService.createSponsoredPaylink(
        {
          amount,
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
    opts: {
      flavor?: string
      processorTip?: bigint
      proverTip?: bigint
      expectedAmount?: bigint
      zkProof?: PaylinkL1Proof
      l1Recipient?: EthAddress
      /** Exit under the l1-operation protocol: the release broadcast rides the batch. */
      release?: boolean
    } = {},
  ) {
    const run = () =>
      exitPaylinkWithVoucher({
        wallet: holder,
        contractService: sandbox.contractService,
        withdrawal: opts.release ? { tuple: releaseTuple } : sandbox.withdrawal,
        sponsor: sponsorOn(voucherRail),
        params,
        tokenAddress,
        signer: sandbox.teeSigner,
        l1Recipient: opts.l1Recipient ?? L1_RECIPIENT,
        zkProof: opts.zkProof,
        ...(opts.processorTip !== undefined ? { processorTip: opts.processorTip } : {}),
        ...(opts.proverTip !== undefined ? { proverTip: opts.proverTip } : {}),
        ...(opts.expectedAmount !== undefined ? { expectedAmount: opts.expectedAmount } : {}),
      })
    return opts.flavor ? withRecordedSends(holder, opts.flavor, run) : run()
  }

  /**
   * What the relayer's syncer reads off an exit under the l1-operation protocol: one release
   * operation for this deployment's pool, paying out in its token, gated on the burn's message
   * reaching the Outbox.
   */
  async function expectOneRelease(txHash: string) {
    const hash = TxHash.fromString(txHash)
    const effect = await sandbox.node.getTxEffect(hash)
    expect(
      effect!.data.publicLogs.filter((log) => log.contractAddress.equals(broadcaster.address)),
    ).toHaveLength(1)
    const tx = await sandbox.node.getTxByHash(hash)
    expect(tx).toBeDefined()
    const operations = extractL1Operations(tx!, await l1OperationEventSelector())
    expect(operations).toHaveLength(1)
    const [release] = operations
    expect(release!.target.toString().toLowerCase()).toBe(releaseTuple.pool!.toLowerCase())
    expect(release!.payoutToken.toString().toLowerCase()).toBe(releaseTuple.token.toLowerCase())
    expect(release!.condition.kind).toBe(L1OperationConditionKind.MessageInOutbox)
    expect(`0x${release!.calldata.toString("hex")}`).toBe(
      encodeWithdrawalBroadcast(
        EthAddress.fromString(releaseTuple.portal),
        EthAddress.fromString(SUBSIDY_MANAGER),
      ),
    )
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

      expect(await paylinkService.isPaylinkClaimed(params)).toBe(true)
      // The voucher is spent with the escrow; nothing is left to pay a second attempt.
      expect(await usesOf(holder, params)).toBe(0)
      await expect(exit(holder, params)).rejects.toThrow()
    },
    TIMEOUT * 3,
  )

  it(
    "funds a registration: the whole escrow exits to the SIPA with both tips and its release broadcast, in three calls on the voucher",
    async () => {
      const params = await createLink(true, false, TICKET_AMOUNT)
      const holder = await linkHolder()
      expect(await usesOf(holder, params)).toBe(1)

      // The wallet prices the exit off the note it read; the exit refuses any other escrow.
      await expect(
        exit(holder, params, { release: true, expectedAmount: TICKET_AMOUNT + 1n }),
      ).rejects.toThrow(/balance changed/)
      expect(await usesOf(holder, params)).toBe(1)

      // No account call rides the batch: [claim_to_l1, broadcast_l1_operation_2k, publish_da].
      const result = await exit(holder, params, {
        release: true,
        l1Recipient: REGISTRATION_SIPA,
        processorTip: WITHDRAW_PROCESSOR_TIP,
        proverTip: GOLDEN_TICKET_PROVER_TIP,
        expectedAmount: TICKET_AMOUNT,
        flavor:
          "sponsor[paylink_direct.claim_to_l1,sipa_broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
      })
      expect(result.amount).toBe(TICKET_AMOUNT)
      expect(result.processorTip).toBe(WITHDRAW_PROCESSOR_TIP)
      expect(result.proverTip).toBe(GOLDEN_TICKET_PROVER_TIP)

      const published = await readPublishedL1Claim(
        sandbox.node,
        TxHash.fromString(result.txHash),
        tokenAddress,
        sandbox.teeSigner,
      )
      expect(published).toHaveLength(1)
      const withdrawal = published[0]!
      expect(withdrawal.l1Recipient.equals(REGISTRATION_SIPA)).toBe(true)
      expect(withdrawal.amount).toBe(TICKET_AMOUNT)
      expect(withdrawal.processorTip).toBe(WITHDRAW_PROCESSOR_TIP)
      expect(withdrawal.proverTip).toBe(GOLDEN_TICKET_PROVER_TIP)
      expect(withdrawal.signedByEnclave).toBe(true)
      await expectOneRelease(result.txHash)

      expect(await paylinkService.isPaylinkClaimed(params)).toBe(true)
      expect(await usesOf(holder, params)).toBe(0)
      // The SIPA receives the escrow less the tips and the portal's cut (zero on this fixture).
      await finalizePaylinkWithdrawal(
        sandbox,
        result.txHash as Hex,
        REGISTRATION_SIPA.toString(),
        TICKET_AMOUNT - WITHDRAW_PROCESSOR_TIP - GOLDEN_TICKET_PROVER_TIP,
      )
    },
    TIMEOUT * 4,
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
      // What a registration SIPA needs: the sweep fee plus the tips the portal deducts.
      const SLICE = 5n * 10n ** 17n + WITHDRAW_PROCESSOR_TIP

      const txHash = await withRecordedSends(
        holder,
        "sponsor[authorize_intents,paylink_direct.claim,oxide_token.withdraw,oxide_token.publish_da]",
        () =>
          svc.claimSponsoredPaylink(params, sponsorOn(voucherRail), {
            voucher: {
              railId: voucherRail.railId,
              withdraw: {
                l1Recipient: L1_RECIPIENT,
                amount: SLICE,
                processorTip: WITHDRAW_PROCESSOR_TIP,
                proverTip: 0n,
              },
            },
          }),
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
      expect(published[0]!.l1Recipient.toString().toLowerCase()).toBe(
        L1_RECIPIENT.toString().toLowerCase(),
      )
      expect(await usesOf(holder, params)).toBe(0)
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
      await expect(exit(holder, params, { processorTip: PAYLINK_AMOUNT })).rejects.toThrow(/tips/)
    },
    TIMEOUT * 2,
  )

  it("gifts and redeems an email voucher, then supports an unvouchered registered email exit", async () => {
    emailFixture = await generateZkJwtFixtureForCaller(L1_RECIPIENT.toString(), { persist: false })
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
    ).rejects.toThrow(/destination/)
    expect(await usesOf(holder, params)).toBe(1)
    const result = await exit(holder, params, {
      zkProof,
      flavor: "sponsor[paylink_email.claim_to_l1,oxide_token.publish_da]",
    })
    const [published] = await readPublishedL1Claim(
      sandbox.node,
      TxHash.fromString(result.txHash),
      tokenAddress,
      sandbox.teeSigner,
    )
    expect(published!.l1Recipient.equals(L1_RECIPIENT)).toBe(true)
    expect(published!.signedByEnclave).toBe(true)
    expect(await usesOf(holder, params)).toBe(0)
    await expect(exit(holder, params, { zkProof })).rejects.toThrow()

    // An email ticket's registration exit: the same proof, bound to the destination, with the
    // release broadcast riding the batch and the registration's prover tip.
    const ticket = await createLink(true, true, TICKET_AMOUNT)
    const ticketExit = await exit(holder, ticket, {
      zkProof,
      release: true,
      proverTip: GOLDEN_TICKET_PROVER_TIP,
      expectedAmount: TICKET_AMOUNT,
      flavor:
        "sponsor[paylink_email.claim_to_l1,sipa_broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
    })
    const [ticketWithdrawal] = await readPublishedL1Claim(
      sandbox.node,
      TxHash.fromString(ticketExit.txHash),
      tokenAddress,
      sandbox.teeSigner,
    )
    expect(ticketWithdrawal!.l1Recipient.equals(L1_RECIPIENT)).toBe(true)
    expect(ticketWithdrawal!.amount).toBe(TICKET_AMOUNT)
    expect(ticketWithdrawal!.proverTip).toBe(GOLDEN_TICKET_PROVER_TIP)
    expect(ticketWithdrawal!.signedByEnclave).toBe(true)
    await expectOneRelease(ticketExit.txHash)

    const registered = await createLink(false, true)
    const burn = await withRecordedSends(
      sandbox.wallet,
      "sponsor[authorize_intents,paylink_email.claim_to_l1,oxide_token.publish_da]",
      () =>
        paylinkService.claimSponsoredPaylinkToL1(
          registered,
          L1_RECIPIENT,
          { processorTip: WITHDRAW_PROCESSOR_TIP, proverTip: 0n, withdrawal: sandbox.withdrawal },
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
    expect(registeredWithdrawal!.l1Recipient.equals(L1_RECIPIENT)).toBe(true)
    await finalizePaylinkWithdrawal(
      sandbox,
      result.txHash as Hex,
      L1_RECIPIENT.toString(),
      PAYLINK_AMOUNT - WITHDRAW_PROCESSOR_TIP,
    )
    await finalizePaylinkWithdrawal(
      sandbox,
      burn.txHash as Hex,
      L1_RECIPIENT.toString(),
      PAYLINK_AMOUNT - WITHDRAW_PROCESSOR_TIP,
    )
  }, 1_200_000)

  afterAll(() => restoreFetch())
})
