/**
 * Short links end to end: a sponsored create announces the paylink's locator log in the same batch
 * as its deposit, a wallet holding only the 16-byte seed finds the link on chain and spends it, the
 * creator's master-secret scan still finds the escrow, a self-paid create announces in its own tx,
 * a payload signed by any other key never opens a link, and a record split into parts publishes in
 * one tx and reads back at its newest complete version.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import {
  PaylinkService,
  type PaylinkInitParams,
  type PaylinkParams,
} from "../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../src/services/token/TokenService.js"
import {
  findLinkPayloads,
  type LinkKey,
  linkAnnounceInteraction,
  LinkKind,
  randomLinkKey,
} from "../../src/services/paylink/link/linkLocator.js"
import { latestLinkRecord, linkRecordPayloads } from "../../src/services/paylink/link/linkRecord.js"
import { PAYLINK_TERMS_REFUSAL } from "../../src/services/paylink/escrow/paylinkNoteData.js"
import { encodePaylinkInline } from "../../src/services/paylink/link/paylinkInlineCodec.js"
import { scanPaylinkEscrows } from "../../src/services/paylink/escrow/paylinkRecovery.js"
import { resolveShortPaylink } from "../../src/services/paylink/link/shortPaylink.js"
import {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
} from "../../src/services/paylink/claim/paylinkVoucher.js"
import { epochDay } from "../../src/index.js"
import { TIMEOUT, getChainTimestamp, waitForPaylinkDepositMined } from "../utils/index.js"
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
import { withClaimFpcGasRecord, withRecordedSends } from "../utils/claimFpc/claimFpcGasRecorder.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

const L1_RECIPIENT = EthAddress.fromString("0x3333333333333333333333333333333333333333")
const PAYLINK_AMOUNT = 10n ** 18n
const BOOTSTRAP_PK = "0x6c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("shortlink")))

describe("short links (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let openRail: ClaimFpcRailPolicy
  let voucherRail: ClaimFpcRailPolicy
  let user: ObsidionAccount
  let paylinkService: PaylinkService
  const masterSecret = Fr.random()
  let params: PaylinkParams

  const sponsorOn = (rail: ClaimFpcRailPolicy): ClaimSponsorContext => ({
    fpcAddress: fpc.fpcAddress,
    fpcArtifact: fpc.fpcArtifact,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  })

  /** The user's own sponsored announce of each payload in one tx, as the wallet sends a link. */
  async function announce(kind: LinkKind, key: LinkKey, ...payloads: Uint8Array[]) {
    const innerCalls = []
    for (const bytes of payloads) {
      const interaction = await linkAnnounceInteraction(
        sandbox.wallet,
        sandbox.contractService,
        kind,
        key,
        bytes,
      )
      innerCalls.push(...(await interaction.request()).calls)
    }
    const payload = await buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: openRail.railId,
      policy: openRail.policy,
      user: user.getAddress(),
      innerCalls,
      classWitnesses: [],
    })
    return sandbox.wallet.sendTx(
      payload,
      withClaimFpcGasRecord("sponsor[link_locator.announce]", payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(openRail.policy, innerCalls),
      }),
    )
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet, tokenContract, teeSigner, contractService } = sandbox

    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    user = await wallet.createObsidionAccount(Fr.random(), provider)
    await sandbox.fundPrivateBalance({ amount: PAYLINK_AMOUNT * 4n, recipient: user.getAddress() })
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    const accountWitness = await classWitnessFor(await user.getContractInstance())

    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 12 }), voucherRailSpec()]),
    )
    openRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)

    const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)
    const authorizeCall = (
      await accountContract.methods.authorize_intents!(padIntentHashes([])).request()
    ).calls[0]!
    await wallet.sendTx(
      await buildClaimSubscribePayload({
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
      }),
      {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(openRail.policy, []),
      },
    )

    paylinkService = new PaylinkService(
      wallet,
      user,
      await TokenService.create(wallet, user, tokenContract.address, teeSigner),
      contractService,
      undefined,
      teeSigner,
    )

    // The fullest create batch: account auth, deposit, announce, voucher, publish_da.
    const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
    const created = await withRecordedSends(
      wallet,
      "sponsor[authorize_intents,paylink_direct.deposit,link_locator.announce,claim_fpc.gift_voucher,oxide_token.publish_da]",
      () =>
        paylinkService.createSponsoredPaylink(
          {
            amount: PAYLINK_AMOUNT,
            token: tokenContract.address,
            window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: until },
            masterSecret,
            voucher: { railId: voucherRail.railId },
          },
          sponsorOn(openRail),
        ),
    )
    await waitForPaylinkDepositMined(sandbox.node, created)
    params = created
  }, TIMEOUT * 2)

  it(
    "lets a wallet holding only the seed find the link and spend it",
    async () => {
      expect(params.seed).toHaveLength(16)
      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        params.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(params))
      expect(resolved!.terms).toBeDefined()
      // A note other than the one the create deposited is refused.
      await expect(paylinkService.sync_note({ ...resolved!, terms: Fr.random() })).rejects.toThrow(
        PAYLINK_TERMS_REFUSAL,
      )

      const holder = await ObsidionWalletTest.create(
        sandbox.node,
        { dataDirectory: `pxe-short-${Date.now()}` },
        undefined,
        { contractService: () => sandbox.contractService },
      )
      const deps = {
        wallet: holder,
        contractService: sandbox.contractService,
        sponsor: sponsorOn(voucherRail),
      }
      expect(await paylinkVoucherUses(deps, resolved!)).toBe(1)
      const txHash = await exitPaylinkWithVoucher({
        ...deps,
        withdrawal: sandbox.withdrawal,
        params: resolved!,
        tokenAddress: sandbox.tokenContract.address,
        signer: sandbox.teeSigner,
        l1Recipient: L1_RECIPIENT,
      })
      expect(txHash).toBeTruthy()
    },
    TIMEOUT,
  )

  it(
    "finds the creator's escrow from the master secret",
    async () => {
      const day = epochDay(Math.floor(Date.now() / 1000))
      const hits = await scanPaylinkEscrows({
        node: sandbox.node,
        artifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
        flavor: DEFAULT_CONTRACTS.paylinkDirect,
        masterSecret,
        fromDay: day - 1,
        toDay: day + 1,
      })
      const hit = hits.find((h) => h.keys.secretKey.equals(params.secret))
      expect(hit?.keys.link?.seed).toEqual(params.seed)
    },
    TIMEOUT,
  )

  it(
    "announces a self-paid create in its own tx",
    async () => {
      const creator = sandbox.accounts[0]!
      await sandbox.wallet.setAccounts([creator])
      const service = new PaylinkService(
        sandbox.wallet,
        creator,
        sandbox.tokenService,
        sandbox.contractService,
        undefined,
        sandbox.teeSigner,
      )
      const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
      const created = await service.createPaylinkContract(
        {
          amount: PAYLINK_AMOUNT,
          hash: 0n,
          token: sandbox.tokenContract.address,
          window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: 0n },
          masterSecret: Fr.random(),
        } as PaylinkInitParams,
        DEFAULT_CONTRACTS.paylinkDirect,
        {
          resolveSpendMetadata: sandbox.resolveSpendMetadata,
          resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
        },
      )
      await waitForPaylinkDepositMined(sandbox.node, created)
      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        created.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(created))
    },
    TIMEOUT,
  )

  it(
    "publishes a request under a fresh key, and drops a payload any other key signed",
    async () => {
      const key = randomLinkKey()
      const read = async () =>
        (
          await findLinkPayloads(sandbox.node, sandbox.contractService, LinkKind.Request, key.seed)
        ).map((f) => new TextDecoder().decode(f.bytes))
      await announce(LinkKind.Request, key, new TextEncoder().encode("a synthetic request packet"))
      expect(await read()).toEqual(["a synthetic request packet"])

      // A link holder can announce under the tag, but cannot sign as the link's key.
      const forger = { secretKey: randomLinkKey().secretKey, seed: key.seed }
      await announce(LinkKind.Request, forger, new TextEncoder().encode("another payload"))
      expect(await read()).toEqual(["a synthetic request packet"])

      // Nor can one redirect a paylink.
      await announce(
        LinkKind.Paylink,
        { secretKey: randomLinkKey().secretKey, seed: params.seed! },
        new TextEncoder().encode("another escrow"),
      )
      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        params.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(params))
    },
    TIMEOUT,
  )

  it(
    "publishes a pay-details record's parts in one tx, and reads back its newest complete version",
    async () => {
      const key = randomLinkKey()
      const read = async () =>
        latestLinkRecord(
          await findLinkPayloads(
            sandbox.node,
            sandbox.contractService,
            LinkKind.PayDetails,
            key.seed,
          ),
        )
      const first = { version: 1, bytes: new Uint8Array(400).fill(7) }
      const parts = linkRecordPayloads(first)
      expect(parts.length).toBeGreaterThan(1)
      await announce(LinkKind.PayDetails, key, ...parts)
      expect(await read()).toEqual(first)

      const second = { version: 2, bytes: new TextEncoder().encode("the edited record") }
      await announce(LinkKind.PayDetails, key, ...linkRecordPayloads(second))
      expect(await read()).toEqual(second)

      // Announcing an older version again never rolls the record back.
      await announce(LinkKind.PayDetails, key, ...parts)
      expect(await read()).toEqual(second)
    },
    TIMEOUT,
  )
})
