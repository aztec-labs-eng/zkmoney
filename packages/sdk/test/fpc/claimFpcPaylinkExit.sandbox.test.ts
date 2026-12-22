/**
 * Paylink vouchers end to end on the real token: the creator hands one use of their allowance to the
 * link in the create batch, and a wallet holding nothing but the link -- no account, no subscription,
 * no registration -- burns the escrow to an Ethereum address through the voucher rail, enclave-signed.
 *
 * Prerequisites: pnpm sandbox:up (aztec local network, anvil, the enclave).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { FunctionSelector } from "@aztec-labs/stdlib/abi"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { predictSIPA, type SipaDeployArgs } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  type RegistrationIntent,
} from "@obsidion/l1-contracts/intent.js"
import { extractL1Operations } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import type { AuthKeyEntry } from "@obsidion/l1-contracts/account.js"
import { keccak256, toBytes, toHex, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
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
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { deriveAccountSecretKey } from "../../src/obsidion/alpha/account/accountSecretKey.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../../src/services/claimFpc/claimSponsor.js"
import { PaylinkService, type PaylinkParams } from "../../src/services/paylink/PaylinkService.js"
import {
  BroadcasterContract,
  SipaSelfResolver,
  buildSipaSweepBroadcasts,
  epochDay,
  fetchSipaEvents,
  getBroadcasterArtifact,
} from "../../src/index.js"
import {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
} from "../../src/services/paylink/claim/paylinkVoucher.js"
import { backupKeyEntry } from "../../src/services/passkeyRotation.js"
import { TokenService } from "../../src/services/token/TokenService.js"
import {
  TIMEOUT,
  GOOGLE_CLIENT_ID,
  restoreFetch,
  getChainTimestamp,
  waitForPaylinkDepositMined,
  additionalWallet,
} from "../utils/index.js"
import { generateZkJwtFixtureForCaller } from "../utils/jwt/generateZkJwtFixture.js"
import { standInHandover } from "../utils/oxide/handover.js"
import {
  fixtureVkeyHash,
  registerFixtureRegistryEntries,
  toZkProofClaimInput,
  type ZkJwtFixture,
} from "../utils/jwt/zkJwtFixtureHelpers.js"
import { OidcKeyRegistryServer } from "../../src/services/oidc/OidcKeyRegistryServer.js"
import {
  paylinkL1Caller,
  type PaylinkL1Proof,
} from "../../src/services/paylink/claim/paylinkL1Claim.js"
import { stablecoinUserPayload } from "../../src/services/withdrawal/plainWithdrawal.js"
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
} from "../utils/claimFpc/claimFpcFixture.js"
import { withRecordedSends } from "../utils/claimFpc/claimFpcGasRecorder.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { readEscrowL1Claim } from "../utils/paylink/paylinkL1Claim.js"
import { finalizePaylinkWithdrawal } from "../utils/paylink/finalizePaylinkWithdrawal.js"
import { HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"

const L1_RECIPIENT = EthAddress.fromString("0x2222222222222222222222222222222222222222")
const PAYLINK_AMOUNT = 10n ** 18n
const BOOTSTRAP_PK = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("voucher")))
// The creator's open-rail uses: a vouchered create spends two, the create and the use it gifts.
const VOUCHERED_CREATES = 7
const CREATOR_RAIL_USES = 1 + 2 * VOUCHERED_CREATES + 1 + 1 // + subscribe, plain create, exit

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
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: CREATOR_RAIL_USES }), voucherRailSpec()]),
    )
    openRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)

    // The creator subscribes with the account call alone on the NameClaim gate: fixture plumbing,
    // not a shipped shape, so not recorded.
    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    const authorizeCall = (
      await accountContract.methods.authorize_intents!(padIntentHashes([])).request()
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
    paylinkService = new PaylinkService(wallet, user, userTokenService, contractService, teeSigner)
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
          }.deposit,link_locator.announce,claim_fpc.gift_voucher,oxide_token.publish_da]`,
          create,
        )
      : await create()
    await waitForPaylinkDepositMined(sandbox.node, params)
    return params
  }

  /** A wallet over a fresh PXE holding no account at all: what a recipient without zk.money has. */
  const linkHolder = () => additionalWallet(sandbox, `pxe-holder-${Date.now()}`)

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
      proverTip?: bigint
      zkProof?: PaylinkL1Proof
      /** Receives the finalization requests the burn reports before the node takes it. */
      onRequests?: (requests: readonly Hex[] | undefined) => void
    } = {},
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
        ...(opts.onRequests && {
          onTxHash: async (_hash: string, tx: { finalizationRequests?: readonly Hex[] }) =>
            opts.onRequests!(tx.finalizationRequests),
        }),
      })
    return opts.flavor ? withRecordedSends(holder, opts.flavor, run) : run()
  }

  it(
    "gifts the link a voucher on create, which a wallet holding only the link spends on an exit to Ethereum",
    async () => {
      const params = await createLink(true)
      expect(params.escrowTagSecret).toBeUndefined()

      const holder = await linkHolder()
      expect(await usesOf(holder, params)).toBe(1)

      let requests: readonly Hex[] | undefined
      const result = await exit(holder, params, {
        flavor:
          "sponsor[paylink_direct.claim_to_l1,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
        onRequests: (reported) => (requests = reported),
      })
      const published = await readEscrowL1Claim(
        sandbox,
        TxHash.fromString(result.txHash),
        params,
        holder,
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

      // The request the burn reported releases it, with no wallet and no link keys.
      expect(requests).toHaveLength(1)
      await finalizePaylinkWithdrawal(
        sandbox,
        result.txHash as Hex,
        requests![0]!,
        L1_RECIPIENT.toString() as Hex,
        PAYLINK_AMOUNT - HARNESS_WITHDRAWAL_FEE - WITHDRAW_RELAYER_TIP,
      )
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
        deriveAccountSecretKey(secret),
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
      const direct = (withdrawal: bigint, proverTip = 0n, terms = params.terms!) =>
        escrow.methods.claim_with_withdrawal!(
          fresh.getAddress(),
          withdrawal,
          L1_RECIPIENT,
          Fr.ZERO,
          proverTip,
          emptyTransferMeta(),
          terms,
        ).simulate({ from: user.getAddress(), additionalScopes: [escrow.address] })
      await expect(direct(SLICE, 0n, Fr.random())).rejects.toThrow(
        /link terms do not match the escrow/,
      )
      await expect(direct(0n)).rejects.toThrow(/withdrawal required/)
      await expect(direct(PAYLINK_AMOUNT)).rejects.toThrow(/withdrawal must leave a payout/)
      await expect(direct(SLICE, SLICE + 1n)).rejects.toThrow(/prover tip exceeds amount/)

      const txHash = await withRecordedSends(
        holder,
        "sponsor[paylink_direct.claim_with_withdrawal,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
        () => split(SLICE),
      )

      expect(await freshTokens.getBalance()).toBe(PAYLINK_AMOUNT - SLICE)
      // The escrow is the burn's `from`, so the token delivers the recovery events to it.
      const published = await readEscrowL1Claim(sandbox, TxHash.fromString(txHash), params, holder)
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

  /**
   * What a transaction puts in front of everyone: its effects, and the public calls the node holds
   * with their calldata (where a broadcast's L1 operation lives), decoded.
   */
  async function publicFootprint(txHash: string, broadcaster: AztecAddress) {
    const hash = TxHash.fromString(txHash)
    const effect = (await sandbox.node.getTxEffect(hash))!.data
    const tx = (await sandbox.node.getTxByHash(hash))!
    const calls = tx.getPublicCallRequestsWithCalldata()
    const operations = extractL1Operations(
      tx,
      await FunctionSelector.fromSignature("l1_operation_event()"),
      broadcaster,
    )
    return {
      noteHashes: effect.noteHashes.length,
      nullifiers: effect.nullifiers.length,
      l2ToL1Msgs: effect.l2ToL1Msgs.length,
      publicDataWrites: effect.publicDataWrites.length,
      privateLogs: effect.privateLogs.length,
      publicLogs: effect.publicLogs.map((log) => log.contractAddress.toString()),
      publicCalls: calls.map(({ request }) => ({
        to: request.contractAddress.toString(),
        from: request.msgSender.toString(),
      })),
      operations: operations
        .map((op) => `${op.target}:${op.payoutToken}:${op.condition.kind}`)
        .sort(),
      publicFields: [
        ...calls.flatMap(({ calldata }) => calldata),
        ...effect.publicLogs.flatMap((log) => log.fields),
        ...effect.publicDataWrites.flatMap((write) => [write.leafSlot, write.value]),
      ].map((field) => field.toString()),
      // Each call's calldata and each log's fields, private logs included (a withdrawal's is plain
      // text a relayer reads), as the bytes a broadcast packs 31 to a field, so a value an L1
      // operation carries reads back whole wherever it straddles two fields.
      packedBytes: [
        ...calls.map(({ calldata }) => calldata),
        ...effect.publicLogs.map((log) => log.fields),
        ...effect.privateLogs.map((log) => log.fields),
      ].map((fields) => fields.map((f) => f.toBuffer().subarray(1).toString("hex")).join("")),
    }
  }

  /** Byte-aligned occurrences of `needle` (hex, no 0x) in a footprint's packed bytes. */
  function publicHits(fp: { packedBytes: string[] }, needle: string): number {
    const target = needle.toLowerCase()
    let hits = 0
    for (const bytes of fp.packedBytes) {
      for (let at = bytes.indexOf(target); at !== -1; at = bytes.indexOf(target, at + 1)) {
        if (at % 2 === 0) hits++
      }
    }
    return hits
  }

  it(
    "carries the registration SIPA's broadcast in the voucher claim batch, publishing nothing the two separate txs do not",
    async () => {
      const holder = await linkHolder()
      const provider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const secret = Fr.random()
      const fresh = await holder.createObsidionAccount(secret, provider)
      await holder.registerContract(
        await fresh.getContractInstance(),
        await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest),
        deriveAccountSecretKey(secret),
      )
      await ensureContractRegisteredInPXE(holder.pxe, sandbox.node, tokenAddress, () =>
        sandbox.contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
      )
      const broadcasterAddress = AztecAddress.fromStringUnsafe(
        sandbox.withdrawal.tuple!.l2Broadcaster!,
      )
      const broadcasterArtifact = await getBroadcasterArtifact()
      await holder.registerContract(
        (await sandbox.node.getContract(broadcasterAddress))!,
        broadcasterArtifact,
      )
      const broadcaster = BroadcasterContract.at(broadcasterAddress, broadcasterArtifact, holder)
      const freshTokens = await TokenService.create(holder, fresh, tokenAddress, sandbox.teeSigner)
      const svc = new PaylinkService(
        holder,
        fresh,
        freshTokens,
        sandbox.contractService,
        sandbox.teeSigner,
      )

      // Each SIPA is single-use: the separate broadcast and the batched one publish one apiece. Both
      // are registration SIPAs as a ticket signup derives them, whose intent carries the account's
      // record, and both are published as the wallet's registration broadcast publishes them.
      const { l1Deployment, publicClient, relayerWallet } = sandbox.oxideStack
      const resolver = new SipaSelfResolver({
        stealthScalar: Fr.random().toBigInt(),
        selfSipaKey: Fr.random(),
      })
      const day = epochDay(await getChainTimestamp(sandbox.node))
      const deadline = BigInt(await getChainTimestamp(sandbox.node)) + 86_400n
      const bootstrap = privateKeyToAccount(generatePrivateKey())
      const sign = (what: string) => bootstrap.sign({ hash: keccak256(toBytes(what)) })
      const l1Account = () => privateKeyToAccount(generatePrivateKey()).address
      const [operationExecutor, depositSubsidy] = [l1Account(), l1Account()]
      const registrationSipa = async (nonce: number) => {
        const resolution = await resolver.resolve(
          fresh.getAddress(),
          day,
          nonce,
          EthAddress.fromString(relayerWallet.account!.address),
        )
        const owner = l1Account()
        const sealed = standInHandover(owner)
        const intent: RegistrationIntent = {
          owner,
          nameHash: keccak256(toBytes(`voucher-batch-${nonce}`)),
          record: {
            l2Address: fresh.getAddress().toString() as Hex,
            rollupVersion: sandbox.rollupVersion,
            sharedSecretCommitment: sealed.sharedSecretCommitment,
            resolverOperator: l1Account(),
          },
          fee: 5n * 10n ** 17n,
          recipientCommitment: resolution.recipientHash.toString() as Hex,
          namePortalRecipient: toHex(fpc.fpcAddress.toBuffer(), { size: 32 }),
        }
        const intentData = encodeRegistrationIntentData(intent)
        const sipaArgs: SipaDeployArgs = {
          implementation: l1Deployment.registrationSIPAImplementation,
          intentHash: keccak256(intentData),
          recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
          resweepable: false,
        }
        const sipaAddress = await predictSIPA(
          publicClient,
          l1Deployment.registrationSIPAFactory,
          sipaArgs,
        )
        return {
          sipaAddress,
          sipaArgs,
          intentData,
          messageSecret: resolution.messageSecret,
          handover: sealed.handover,
        }
      }
      type RegistrationSipa = Awaited<ReturnType<typeof registrationSipa>>
      const publish = async (sipa: RegistrationSipa, backup?: AuthKeyEntry) =>
        buildSipaSweepBroadcasts(sandbox.tokenContract, broadcaster, {
          recipient: fresh.getAddress(),
          sharedSecretSalt: sipa.messageSecret,
          resweepable: false,
          intentHash: sipa.sipaArgs.intentHash,
          sipa: sipa.sipaAddress,
          deployed: false,
          sipaFactory: l1Deployment.registrationSIPAFactory,
          intent: SipaIntent.Registration,
          deployArgs: sipa.sipaArgs,
          intentData: sipa.intentData,
          proofs: encodeRegistrationProofs({
            consentSig: await sign("consent"),
            bootstrap: bootstrap.address,
            domainAuth: { nonce: 1n, deadline, signature: await sign("domain") },
            signedTerms: {
              fee: 5n * 10n ** 17n,
              minDeposit: 0n,
              nonce: 1n,
              deadline,
              signature: await sign("terms"),
            },
            r1Install: {
              keys: [
                {
                  key: { qx: keccak256(toBytes("qx")), qy: keccak256(toBytes("qy")) },
                  metadata: toHex("voucher-batch-credential"),
                },
                ...(backup ? [backup] : []),
              ],
              signature: await sign("install"),
            },
            handover: sipa.handover,
          }),
          operationExecutor,
          chainId: 31337n,
          routes: [
            { token: l1Deployment.testToken, portal: l1Deployment.tokenPortal, depositSubsidy },
          ],
        })
      const SLICE = 5n * 10n ** 17n + WITHDRAW_RELAYER_TIP
      const burnTo = (sipa: RegistrationSipa) => ({
        l1Recipient: EthAddress.fromString(sipa.sipaAddress),
        amount: SLICE,
        proverTip: 0n,
        withdrawal: sandbox.withdrawal,
      })
      const separate = await registrationSipa(4242)
      const batched = await registrationSipa(4243)

      // Today: the broadcast rides the account's own one-shot rail, then the claim burns to it.
      const { witness } = await makeNameClaimWitness(
        fresh.getAddress(),
        toBytes(keccak256(toBytes("voucher-batch"))),
        // Its own L1 account: the gate takes one subscription per identity.
        generatePrivateKey(),
      )
      await registerSponsorFpc(holder, sponsorOn(openRail))
      const publishCalls = await Promise.all(
        (await publish(separate)).map(async (call) => (await call.request()).calls[0]!),
      )
      const broadcastOnly = (await holder.sendTx(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: openRail.railId,
          policy: openRail.policy,
          user: fresh.getAddress(),
          innerCalls: publishCalls,
          gate: nameClaimGate(witness),
        }),
        {
          from: NO_FROM,
          sendMessagesAs: fresh.getAddress(),
          additionalScopes: [fresh.getAddress()],
          fee: claimFpcSponsoredFee(openRail.policy, publishCalls),
        },
      )) as { receipt: { txHash: TxHash } }
      const claimOnly = await svc.claimSponsoredPaylink(
        await createLink(true),
        sponsorOn(voucherRail),
        { voucher: { railId: voucherRail.railId, withdraw: burnTo(separate) } },
      )

      // Batched: one voucher tx claims, burns the slice and publishes the address it burns to.
      const params = await createLink(true)
      const batchedCalls = await publish(batched)
      const merged = await withRecordedSends(
        holder,
        "sponsor[paylink_direct.claim_with_withdrawal,oxide_token.notify_sipa_recipient,broadcaster.broadcast_l1_operation_2k,broadcaster.broadcast_l1_operation_2k,oxide_token.publish_da]",
        () =>
          svc.claimSponsoredPaylink(params, sponsorOn(voucherRail), {
            voucher: { railId: voucherRail.railId, withdraw: burnTo(batched) },
            broadcasts: batchedCalls,
          }),
      )

      // With a backup passkey the registration's operation outgrows 2k: the merged claim carries the
      // sweep in the 4k tier, still 5 calls. A 32-byte credential id, as most passkeys have.
      const backup = backupKeyEntry({
        pubkey: { qx: keccak256(toBytes("backup-qx")), qy: keccak256(toBytes("backup-qy")) },
        credentialId: toHex(new Uint8Array(32).fill(7)),
        envelope: toHex(new Uint8Array(62).fill(9)),
      })
      const withBackup = await registrationSipa(4244)
      const backupCalls = await publish(withBackup, backup)
      const broadcastNames = await Promise.all(
        backupCalls.map(async (call) => (await call.request()).calls[0]!.name),
      )
      expect(broadcastNames).toContain("broadcast_l1_operation_4k")
      await withRecordedSends(
        holder,
        `sponsor[paylink_direct.claim_with_withdrawal,${broadcastNames
          .map((n) => (n.startsWith("broadcast") ? `broadcaster.${n}` : `oxide_token.${n}`))
          .join(",")},oxide_token.publish_da]`,
        async () =>
          svc.claimSponsoredPaylink(await createLink(true), sponsorOn(voucherRail), {
            voucher: { railId: voucherRail.railId, withdraw: burnTo(withBackup) },
            broadcasts: backupCalls,
          }),
      )

      expect(await freshTokens.getBalance()).toBe(3n * (PAYLINK_AMOUNT - SLICE))
      const [burn] = await readEscrowL1Claim(sandbox, TxHash.fromString(merged), params, holder)
      expect(burn!.amount).toBe(SLICE)
      expect(burn!.recipient.toString().toLowerCase()).toBe(batched.sipaAddress.toLowerCase())
      expect(burn!.signedByEnclave).toBe(true)
      // The account discovers its SIPA event as it would from the separate broadcast.
      const salts = (await fetchSipaEvents(holder, tokenAddress, fresh.getAddress())).map((e) =>
        e.sharedSecretSalt.toString(),
      )
      expect(salts).toContain(separate.messageSecret.toString())
      expect(salts).toContain(batched.messageSecret.toString())

      const a = await publicFootprint(claimOnly, broadcasterAddress)
      const b = await publicFootprint(broadcastOnly.receipt.txHash.toString(), broadcasterAddress)
      const c = await publicFootprint(merged, broadcasterAddress)
      const account = fresh.getAddress().toBuffer().toString("hex")
      const sipaOf = (sipa: RegistrationSipa) => sipa.sipaAddress.slice(2)
      const hits = {
        account: [a, b, c].map((fp) => publicHits(fp, account)),
        separateSipa: [a, b, c].map((fp) => publicHits(fp, sipaOf(separate))),
        batchedSipa: [a, b, c].map((fp) => publicHits(fp, sipaOf(batched))),
      }
      const summary = (fp: typeof a) => ({ ...fp, packedBytes: undefined, publicFields: undefined })
      console.log(
        "[voucher-batch] footprints",
        JSON.stringify({
          claimOnly: summary(a),
          broadcastOnly: summary(b),
          merged: summary(c),
          hits,
        }),
      )

      // The claim's own effects plus the broadcast's, and nothing else: no second fee payment, no
      // subscription, no account call. The broadcast's `SIPA` event is one private log and one
      // nullifier (aztec-nr pushes a private event's randomized commitment as one), as it is in
      // the separate broadcast, whose other nullifiers are its tx's and its subscribe gate's.
      expect(c.noteHashes).toBe(a.noteHashes)
      expect(c.nullifiers).toBe(a.nullifiers + 1)
      expect(b.nullifiers).toBe(3)
      expect(c.l2ToL1Msgs).toBe(a.l2ToL1Msgs)
      expect(c.publicDataWrites).toBe(a.publicDataWrites)
      expect(c.privateLogs).toBe(a.privateLogs + 1)
      expect(c.publicLogs).toEqual([...a.publicLogs, ...b.publicLogs])
      expect(c.operations).toEqual([...a.operations, ...b.operations].sort())
      // Every public call is the Broadcaster's call to itself, as in both separate txs.
      const broadcasterCall = {
        to: broadcasterAddress.toString(),
        from: broadcasterAddress.toString(),
      }
      for (const fp of [a, b, c])
        expect(
          fp.publicCalls.every(
            (call) => call.to === broadcasterCall.to && call.from === broadcasterCall.from,
          ),
        ).toBe(true)
      expect(c.publicCalls).toHaveLength(a.publicCalls.length + b.publicCalls.length)
      // No public field is the account's address.
      const accountField = fresh.getAddress().toField().toString()
      for (const fp of [a, b, c]) expect(fp.publicFields).not.toContain(accountField)
      // A registration record names the account, so its sweep's L1 calldata carries the account's L2
      // address: the separate broadcast publishes it, and the merged batch publishes it the same way,
      // beside the escrow claim. The claim alone never names the account, but its withdrawal's DA log
      // names the SIPA it burns to, and the broadcast's condition names it too: anyone joins the two
      // separate txs by that address.
      expect(hits.account).toEqual([0, hits.account[1], hits.account[1]])
      expect(hits.account[1]).toBeGreaterThan(0)
      expect(hits.separateSipa[0]).toBeGreaterThan(0)
      expect(hits.separateSipa[1]).toBeGreaterThan(0)
      expect(hits.batchedSipa[2]).toBe(hits.separateSipa[0]! + hits.separateSipa[1]!)
    },
    TIMEOUT * 4,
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
        deriveAccountSecretKey(secret),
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

  it("gifts and redeems an email voucher, then supports an unvouchered registered email exit", async () => {
    const caller = await paylinkL1Caller({
      executor: EthAddress.fromString(sandbox.withdrawal.tuple!.stablecoinWithdrawalExecutor!),
      userPayload: stablecoinUserPayload(L1_RECIPIENT),
    })
    emailFixture = await generateZkJwtFixtureForCaller(caller.toString(), { persist: false })
    const registryServer = new OidcKeyRegistryServer(
      sandbox.wallet as never,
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
    const [published] = await readEscrowL1Claim(
      sandbox,
      TxHash.fromString(result.txHash),
      params,
      holder,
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
    const [registeredWithdrawal] = await readEscrowL1Claim(
      sandbox,
      TxHash.fromString(burn.txHash),
      registered,
    )
    expect(registeredWithdrawal!.recipient.equals(L1_RECIPIENT)).toBe(true)
  }, 1_200_000)

  afterAll(() => restoreFetch())
})
