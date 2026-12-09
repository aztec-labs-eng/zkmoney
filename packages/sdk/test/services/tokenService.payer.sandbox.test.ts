/**
 * A sponsored send whose fee note belongs to another account of the same wallet: the payer holds
 * the ClaimFPC subscription, the acting account holds the tokens and signs the intent. The batch
 * spends the payer's note, the payer signs nothing, and the acting account stays unsubscribed. A
 * request's short link publishes on the payer's note the same way.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  Network,
  NodeContractServiceStorage,
} from "@obsidion/contracts"
import { emptyTransferMeta } from "@obsidion/core/constants"
import {
  buildClaimSponsorPayload,
  type ClaimFpcRailPolicy,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { AlphaAuthProvider } from "../../src/obsidion/alpha/auth/AlphaAuthProvider.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TokenService } from "../../src/services/token/TokenService.js"
import { PaylinkService } from "../../src/services/paylink/PaylinkService.js"
import { buildSponsoredTeeOperation } from "../../src/services/tee/sponsoredTeeOperation.js"
import { readClaimFpcAllowance } from "../../src/services/claimFpc/claimFpcAllowance.js"
import {
  type ClaimSponsorContext,
  hasClaimFpcSubscription,
} from "../../src/services/claimFpc/claimSponsor.js"
import { sponsoredAccounts } from "../../src/services/claimFpc/sponsoredAccounts.js"
import {
  findLinkPayloads,
  linkAnnounceInteraction,
  LinkKind,
  randomLinkKey,
} from "../../src/services/paylink/link/linkLocator.js"
import { getChainTimestamp, TIMEOUT, waitForPaylinkDepositMined } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { sandboxTokenImmutables } from "../utils/oxide/sandboxTokenImmutables.js"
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
} from "../utils/claimFpc/claimFpcFixture.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-payer")))
const AMOUNT = 10n ** 18n

describe("sponsored send paid by another account's note", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let payer: ObsidionAccount
  let payerSecret: Fr
  let payerSigns: EcdsaK256AlphaAuthProvider
  let acting: ObsidionAccount
  let actingSecret: Fr
  let actingSigns: EcdsaK256AlphaAuthProvider
  let sponsor: ClaimSponsorContext

  const signer = () =>
    new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer())

  /** The payer's key as another device holds it: the set it signs for, and no way to sign. */
  const neverSigns = (over: AlphaAuthProvider): AlphaAuthProvider => ({
    getPubkeys: () => over.getPubkeys(),
    getPasskeySet: () => over.getPasskeySet(),
    createAuthWit: () => Promise.reject(new Error("the payer signs nothing on this device")),
  })

  const payerUses = async () =>
    (
      await readClaimFpcAllowance(
        sandbox.wallet,
        fpc.fpcAddress,
        fpc.fpcArtifact,
        payer.getAddress(),
        rail.railId,
      )
    ).uses

  const fund = async (account: ObsidionAccount) => {
    const sent = await sandbox.tokenService.sendToken(
      account.getAddress(),
      (AMOUNT * 10n).toString(),
      {
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await sent.txPromise
  }

  const balanceOf = async (account: ObsidionAccount) =>
    BigInt(
      (
        await sandbox.tokenContract.methods.balance_of!(account.getAddress()).simulate({
          from: account.getAddress(),
        })
      ).result,
    )

  const subscribed = (account: ObsidionAccount) =>
    hasClaimFpcSubscription(
      sandbox.wallet,
      fpc.fpcAddress,
      fpc.fpcArtifact,
      account.getAddress(),
      rail.railId,
    )

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox
    payerSigns = signer()
    payerSecret = Fr.random()
    payer = await wallet.createObsidionAccount(payerSecret, payerSigns)
    actingSigns = signer()
    actingSecret = Fr.random()
    acting = await wallet.createObsidionAccount(actingSecret, actingSigns)
    await fund(payer)
    await fund(acting)

    const config = await makeTestClaimFpcConfig([openRailSpec({ maxTx: 8 })])
    fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      config,
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    sponsor = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }

    // The payer subscribes with a send of its own: the first-send shape, subscribe folded in.
    const { wallet: w, node, tokenContract, teeSigner } = sandbox
    const from = payer.getAddress()
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(from, accountArtifact, w)
    const transfer = tokenContract.methods.transfer!(
      from,
      sandbox.accounts[1]!.getAddress(),
      AMOUNT,
      emptyTransferMeta(),
      0,
    )
    const intent = await computeAuthWitMessageHash(
      { caller: fpc.fpcAddress, action: transfer },
      { chainId: payer.getChainId(), version: payer.getVersion() },
    )
    const accountCall = (
      await accountContract.methods.authorize_intents!(padIntentHashes([intent])).request()
    ).calls[0]!
    const { witness } = await makeNameClaimWitness(from, NAME_HASH, BOOTSTRAP_PK)
    const op = await buildSponsoredTeeOperation(
      { wallet: w, node },
      {
        ...sponsor,
        user: from,
        tokenContract: tokenContract as unknown as Contract,
        signer: teeSigner,
        operations: [
          {
            kind: "transfer",
            from,
            to: sandbox.accounts[1]!.getAddress(),
            amount: AMOUNT,
            authwitNonce: new Fr(0n),
          },
        ],
        buildOperationCall: (o, capsules) => {
          if (o.kind !== "transfer") throw new Error(o.kind)
          return tokenContract.methods.transfer!(
            o.from,
            o.to,
            o.amount,
            emptyTransferMeta(),
            o.authwitNonce ?? 0,
          ).with({ capsules })
        },
        resolveSpendMetadata: await payer.makeSpendMetadataResolver(),
        resolveDepositSpendMetadata: await payer.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: [undefined],
        accountCall: {
          call: accountCall,
          classWitness: await classWitnessFor(await payer.getContractInstance()),
        },
        intentHashes: [intent],
        combinedAuthWitness: await payerSigns.createAuthWit(
          await computeIntentsOnlyAuthWitHash(
            from,
            { chainId: payer.getChainId(), version: payer.getVersion() },
            [intent],
          ),
        ),
        gate: nameClaimGate(witness),
      },
    )
    await w.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: from,
      additionalScopes: [from, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
    })
    expect(await subscribed(payer)).toBe(true)
    expect(await subscribed(acting)).toBe(false)
  }, TIMEOUT)

  it(
    "spends the payer's note for the acting account's transfer",
    async () => {
      const recipient = sandbox.accounts[1]!.getAddress()
      const before = {
        acting: await balanceOf(acting),
        payer: await balanceOf(payer),
        uses: (
          await readClaimFpcAllowance(
            sandbox.wallet,
            fpc.fpcAddress,
            fpc.fpcArtifact,
            payer.getAddress(),
            rail.railId,
          )
        ).uses,
      }

      const sent = await sandbox.tokenService.sendTokenSponsored(
        recipient,
        AMOUNT.toString(),
        { ...sponsor, payer: payer.getAddress() },
        { userAccount: acting, useRawAmount: true },
      )
      expect(sent.txHash).toBeTruthy()

      expect(await balanceOf(acting)).toBe(before.acting - AMOUNT)
      expect(await balanceOf(payer)).toBe(before.payer)
      const after = await readClaimFpcAllowance(
        sandbox.wallet,
        fpc.fpcAddress,
        fpc.fpcArtifact,
        payer.getAddress(),
        rail.railId,
      )
      expect(after.uses).toBe(before.uses - 1)
      expect(await subscribed(acting)).toBe(false)
    },
    TIMEOUT,
  )

  it(
    "sends from a fresh PXE that holds the payer's key without its signer",
    async () => {
      // The device opened with the backup key: the payer's note is read and nullified with the
      // master key, and only the acting account signs.
      const storage = new NodeContractServiceStorage(Network.SANDBOX)
      await storage.setContractAddress(DEFAULT_CONTRACTS.oxideToken, sandbox.tokenContract.address)
      const fresh = await ObsidionWalletTest.create(
        sandbox.node,
        { dataDirectory: `pxe-payer-fresh-${Date.now()}` },
        undefined,
        {
          contractService: (node, pxe) =>
            new ContractService(storage, node, pxe, Network.SANDBOX, {
              source: "local-ledger",
              oxideEnvProfile: null,
            }),
          tokenImmutables: sandboxTokenImmutables,
        },
      )
      const payerHere = await fresh.createObsidionAccount(payerSecret, neverSigns(payerSigns))
      expect(payerHere.getAddress().toString()).toBe(payer.getAddress().toString())
      const actingHere = await fresh.createObsidionAccount(actingSecret, actingSigns)
      await fresh.registerContract(
        (await sandbox.node.getContract(fpc.fpcAddress))!,
        fpc.fpcArtifact,
      )
      await fresh.registerContract(
        (await sandbox.node.getContract(sandbox.tokenContract.address))!,
        sandbox.tokenContract.artifact,
      )
      await fresh.pxe.sync()
      const service = await TokenService.create(
        fresh,
        actingHere,
        sandbox.tokenContract.address,
        sandbox.teeSigner,
      )
      const before = { acting: await balanceOf(acting), uses: await payerUses() }
      const sent = await service.sendTokenSponsored(
        sandbox.accounts[1]!.getAddress(),
        AMOUNT.toString(),
        { ...sponsor, payer: payer.getAddress() },
        { userAccount: actingHere, useRawAmount: true },
      )
      expect(sent.txHash).toBeTruthy()
      await sandbox.wallet.pxe.sync()
      expect(await balanceOf(acting)).toBe(before.acting - AMOUNT)
      expect(await payerUses()).toBe(before.uses - 1)
    },
    TIMEOUT * 3,
  )

  it(
    "creates and cancels a paylink on the payer's note",
    async () => {
      const tokens = await TokenService.create(
        sandbox.wallet,
        acting,
        sandbox.tokenContract.address,
        sandbox.teeSigner,
      )
      const paylinks = new PaylinkService(
        sandbox.wallet,
        acting,
        tokens,
        sandbox.contractService,
        sandbox.teeSigner,
      )
      const paid = { ...sponsor, payer: payer.getAddress() }
      const before = { acting: await balanceOf(acting), uses: await payerUses() }
      // The link opens far ahead, so only the sender's refund can spend it.
      const now = BigInt(await getChainTimestamp(sandbox.node))
      const params = await paylinks.createSponsoredPaylink(
        {
          amount: AMOUNT,
          token: sandbox.tokenContract.address,
          window: {
            fromClaimable: now + 3600n,
            untilClaimable: now + 7200n,
            refundableUntil: now + 7200n,
          },
          masterSecret: Fr.random(),
        },
        paid,
      )
      await waitForPaylinkDepositMined(sandbox.node, params)
      expect(await balanceOf(acting)).toBe(before.acting - AMOUNT)

      expect(await paylinks.refundSponsoredPaylink(params, paid)).toBeTruthy()
      expect(await balanceOf(acting)).toBe(before.acting)
      expect(await payerUses()).toBe(before.uses - 2)
      expect(await subscribed(acting)).toBe(false)
    },
    TIMEOUT * 2,
  )

  it(
    "publishes a request's short link on the payer's note",
    async () => {
      // The announce as the wallet's announceLink sends it: one sponsored call that no passkey signs.
      const key = randomLinkKey()
      const packet = "a request from a wallet with a backup passkey"
      const innerCalls = (
        await (
          await linkAnnounceInteraction(
            sandbox.wallet,
            sandbox.contractService,
            LinkKind.Request,
            key,
            new TextEncoder().encode(packet),
          )
        ).request()
      ).calls
      const announce = async (paying: ReturnType<typeof sponsoredAccounts>) =>
        sandbox.wallet.sendTx(
          await buildClaimSponsorPayload({
            fpcAddress: fpc.fpcAddress,
            fpcArtifact: fpc.fpcArtifact,
            railId: rail.railId,
            policy: rail.policy,
            ...paying.args,
            innerCalls,
            classWitnesses: [],
          }),
          {
            from: NO_FROM,
            sendMessagesAs: acting.getAddress(),
            additionalScopes: paying.scopes,
            fee: claimFpcSponsoredFee(rail.policy, innerCalls),
          },
        )
      const published = async () =>
        (
          await findLinkPayloads(sandbox.node, sandbox.contractService, LinkKind.Request, key.seed)
        ).map((found) => new TextDecoder().decode(found.bytes))

      // Named as its own payer, the acting account has no note to spend.
      await expect(announce(sponsoredAccounts(sponsor, acting.getAddress()))).rejects.toThrow(
        /No active subscription/,
      )
      expect(await published()).toEqual([])

      const before = await payerUses()
      await announce(
        sponsoredAccounts({ ...sponsor, payer: payer.getAddress() }, acting.getAddress()),
      )
      expect(await published()).toEqual([packet])
      expect(await payerUses()).toBe(before - 1)
      expect(await subscribed(acting)).toBe(false)
    },
    TIMEOUT,
  )
})
