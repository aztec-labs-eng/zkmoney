/**
 * Sends an earlier signature covers: one signature authorizes a batch of intents, and a later
 * sponsored transfer or withdrawal whose intent is in that batch goes out with no signature at all,
 * by the intents note the first batch wrote. A batch signed ahead but written by no transaction yet
 * rides its first send with the stored signature.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AuthWitness } from "@aztec-labs/aztec.js/authorization"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { padIntentHashes } from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { AlphaAuthProvider } from "../../src/obsidion/alpha/auth/AlphaAuthProvider.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { buildSponsoredTeeOperation } from "../../src/services/tee/sponsoredTeeOperation.js"
import { buildTokenOperationCall } from "../../src/services/tee/tokenOperationCall.js"
import type { PreparedSponsoredExit } from "../../src/services/token/TokenService.js"
import { buildTransferMetaForSend } from "../../src/services/token/transferMeta.js"
import {
  type ClaimSponsorContext,
  PreparedExitSponsorError,
  chainInfoFields,
  signIntents,
} from "../../src/services/claimFpc/claimSponsor.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import {
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../utils/claimFpc/claimFpcFixture.js"

const BOOTSTRAP_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-preauthorized")))
const AMOUNT = 10n ** 18n
const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)

describe("sponsored sends an earlier signature covers", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let sponsor: ClaimSponsorContext
  let acting: ObsidionAccount
  /** Whether the account's key answers a prompt; off once a batch is signed. */
  let signing = true
  /** What the subscribing send's one signature covers: its own transfer and two later ones. */
  let firstBatch: Fr[]
  const later = { first: Fr.random(), second: Fr.random() }

  const balanceOf = async (account: ObsidionAccount) =>
    BigInt(
      (
        await sandbox.tokenContract.methods.balance_of!(account.getAddress()).simulate({
          from: account.getAddress(),
        })
      ).result,
    )

  const recipient = () => sandbox.accounts[1]!.getAddress()

  const intentOf = (nonce: Fr) =>
    sandbox.tokenService.sponsoredTransferIntent(
      acting.getAddress(),
      recipient(),
      AMOUNT,
      sponsor,
      nonce,
    )

  const sendCovered = (nonce: Fr, preauthorized: { intents: Fr[]; witness?: AuthWitness }) =>
    sandbox.tokenService.sendTokenSponsored(recipient(), AMOUNT.toString(), sponsor, {
      userAccount: acting,
      useRawAmount: true,
      authwitNonce: nonce,
      preauthorized,
    })

  const prepareExits = (amounts: bigint[]) =>
    sandbox.tokenService.prepareSponsoredExits(L1_RECIPIENT, amounts, sponsor, {
      userAccount: acting,
      withdrawal: { ...sandbox.withdrawal, stablecoin: { route: "DAI" } },
    })

  const sendPrepared = (
    prepared: PreparedSponsoredExit,
    options: {
      amount?: bigint
      sponsor?: ClaimSponsorContext
      preauthorized?: { intents: Fr[] }
      alsoAuthorize?: Fr[]
      onAuthorized?: () => Promise<void>
    } = {},
  ) => {
    const {
      amount = prepared.planned.operation.amount,
      sponsor: under = sponsor,
      ...rest
    } = options
    return sandbox.tokenService.exitToL1PrivateSponsored(L1_RECIPIENT, amount.toString(), under, {
      userAccount: acting,
      useRawAmount: true,
      prepared,
      ...rest,
    })
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet, node, tokenContract, teeSigner } = sandbox
    const key = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    const prompts: AlphaAuthProvider = {
      getPubkeys: () => key.getPubkeys(),
      getPasskeySet: () => key.getPasskeySet(),
      createAuthWit: (hash, options) =>
        signing ? key.createAuthWit(hash, options) : Promise.reject(new Error("no prompt here")),
    }
    acting = await wallet.createObsidionAccount(Fr.random(), prompts)
    const funded = await sandbox.tokenService.sendToken(
      acting.getAddress(),
      (AMOUNT * 10n).toString(),
      {
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await funded.txPromise

    const fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 8 })]),
    )
    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    sponsor = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }

    const from = acting.getAddress()
    const own = Fr.random()
    firstBatch = await Promise.all([intentOf(own), intentOf(later.first), intentOf(later.second)])
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountCall = (
      await Contract.at(from, accountArtifact, wallet).methods.authorize_intents!(
        padIntentHashes(firstBatch),
      ).request()
    ).calls[0]!
    const { witness } = await makeNameClaimWitness(from, NAME_HASH, BOOTSTRAP_PK)
    const op = await buildSponsoredTeeOperation(
      { wallet, node },
      {
        ...sponsor,
        user: from,
        tokenContract: tokenContract as unknown as Contract,
        signer: teeSigner,
        operations: [
          {
            kind: "transfer",
            from,
            to: recipient(),
            amount: AMOUNT,
            authwitNonce: own,
            meta: buildTransferMetaForSend({}),
          },
        ],
        buildOperationCall: (o, capsules) =>
          buildTokenOperationCall(tokenContract as unknown as Contract, o, capsules),
        resolveSpendMetadata: await acting.makeSpendMetadataResolver(),
        resolveDepositSpendMetadata: await acting.makeDepositSpendMetadataResolver(),
        operationClassWitnesses: [undefined],
        accountCall: {
          call: accountCall,
          classWitness: await classWitnessFor(await acting.getContractInstance()),
        },
        intentHashes: firstBatch,
        combinedAuthWitness: await signIntents(
          prompts,
          from,
          await chainInfoFields(wallet),
          firstBatch,
        ),
        gate: nameClaimGate(witness),
      },
    )
    await wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: from,
      additionalScopes: [from, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
    })
    signing = false
  }, TIMEOUT * 3)

  it(
    "moves a covered transfer with no prompt, once",
    async () => {
      const before = await balanceOf(acting)
      await sendCovered(later.first, { intents: firstBatch })
      expect(await balanceOf(acting)).toBe(before - AMOUNT)
      // Consumed: the token's authwit nullifier refuses the same intent again.
      await expect(sendCovered(later.first, { intents: firstBatch })).rejects.toThrow()
      expect(await balanceOf(acting)).toBe(before - AMOUNT)
    },
    TIMEOUT * 2,
  )

  it(
    "writes a batch signed ahead with its first send, which the next send of it reads",
    async () => {
      const ahead = { first: Fr.random(), second: Fr.random() }
      const batch = await Promise.all([intentOf(ahead.first), intentOf(ahead.second)])
      signing = true
      const witness = await signIntents(
        acting.getAuthProvider(),
        acting.getAddress(),
        await chainInfoFields(sandbox.wallet),
        batch,
      )
      signing = false
      const before = await balanceOf(acting)
      await sendCovered(ahead.first, { intents: batch, witness })
      await sendCovered(ahead.second, { intents: batch })
      expect(await balanceOf(acting)).toBe(before - 2n * AMOUNT)
    },
    TIMEOUT * 2,
  )

  it(
    "sends four prepared withdrawals under the first one's signature",
    async () => {
      const amounts = [AMOUNT + 1n, AMOUNT, AMOUNT, AMOUNT]
      const before = await balanceOf(acting)
      const [first, ...later] = await prepareExits(amounts)
      const intents = [first!, ...later].map(({ intent }) => intent)
      signing = true
      const mined = [
        await sendPrepared(first!, {
          alsoAuthorize: intents.slice(1),
          onAuthorized: async () => {
            signing = false
          },
        }),
      ]
      for (const part of later) {
        mined.push(await sendPrepared(part, { preauthorized: { intents } }))
      }
      expect(new Set(mined.map(({ txHash }) => txHash)).size).toBe(4)
      const blocks = mined.map(({ blockNumber }) => blockNumber)
      expect(blocks).toEqual([...new Set(blocks)].sort((a, b) => a - b))
      expect(await balanceOf(acting)).toBe(before - amounts.reduce((sum, amount) => sum + amount))
    },
    TIMEOUT * 4,
  )

  it(
    "refuses a prepared withdrawal under another ClaimFPC or for another amount, with nothing sent",
    async () => {
      const before = await balanceOf(acting)
      const [part] = await prepareExits([AMOUNT])
      const other = { ...sponsor, fpcAddress: recipient() }
      await expect(sendPrepared(part!, { sponsor: other })).rejects.toThrow(
        PreparedExitSponsorError,
      )
      await expect(sendPrepared(part!, { amount: AMOUNT - 1n })).rejects.toThrow(
        "prepared for another burn",
      )
      expect(await balanceOf(acting)).toBe(before)
    },
    TIMEOUT,
  )

  it(
    "refuses a send whose intent the batch does not cover, with nothing sent",
    async () => {
      const before = await balanceOf(acting)
      await expect(sendCovered(Fr.random(), { intents: firstBatch })).rejects.toThrow(
        "not one the earlier signature authorized",
      )
      expect(await balanceOf(acting)).toBe(before)
    },
    TIMEOUT,
  )
})
