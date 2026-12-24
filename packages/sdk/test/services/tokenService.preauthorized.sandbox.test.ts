/**
 * Sends an earlier signature covers: one signature authorizes a batch of intents, and a later
 * sponsored transfer or withdrawal whose intent is in that batch goes out with no signature at all,
 * by the intents note the first batch wrote. A batch signed ahead but written by no transaction yet
 * rides its first send with the stored signature. A withdrawal over the network's maximum for one
 * message leaves this way, as several withdrawals under one signature.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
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
  type PreauthorizedIntents,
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
import { readL1Claim } from "../utils/paylink/paylinkL1Claim.js"

const BOOTSTRAP_PK = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("grego-preauthorized")))
const L1_RECIPIENT = EthAddress.fromString(`0x${"11".repeat(20)}`)
/**
 * More than the file sends, so none is refused for want of one. The account opens with one token
 * for each.
 */
const SPONSORED_USES = 20

const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n)

describe("sponsored sends", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let sponsor: ClaimSponsorContext
  let acting: ObsidionAccount
  /** One token, in base units. */
  let one: bigint
  /** The most one withdrawal message may carry. */
  let cap: bigint
  /** Whether the account's key answers a prompt; off outside a case's own signature. */
  let signing = true
  /** Signatures asked of the account's key. */
  let prompted = 0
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
      one,
      sponsor,
      nonce,
    )

  const sendCovered = (nonce: Fr, preauthorized: PreauthorizedIntents) =>
    sandbox.tokenService.sendTokenSponsored(recipient(), one.toString(), sponsor, {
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
    {
      amount = prepared.planned.operation.amount,
      sponsor: under = sponsor,
      preauthorized,
    }: {
      amount?: bigint
      sponsor?: ClaimSponsorContext
      preauthorized?: PreauthorizedIntents
    } = {},
  ) =>
    sandbox.tokenService.exitToL1PrivateSponsored(L1_RECIPIENT, amount.toString(), under, {
      userAccount: acting,
      useRawAmount: true,
      prepared,
      preauthorized,
    })

  /** Runs `send` with the account's key answering prompts, which it does not after. */
  const prompting = async <T>(send: () => Promise<T>) => {
    signing = true
    try {
      return await send()
    } finally {
      signing = false
    }
  }

  /** One signature over `intents`. */
  const signAhead = (intents: Fr[]) =>
    prompting(async () =>
      signIntents(
        acting.getAuthProvider(),
        acting.getAddress(),
        await chainInfoFields(sandbox.wallet),
        intents,
      ),
    )

  /**
   * Withdraws `amounts` as the wallet does: it prepares them all, signs once for all of them, and
   * sends one after another, the first with the signature. It returns only the mined transactions,
   * so a case reads what left from the chain.
   */
  const withdraw = async (amounts: bigint[]) => {
    const prepared = await prepareExits(amounts)
    const intents = prepared.map(({ intent }) => intent)
    const witness = await signAhead(intents)
    const mined: TxHash[] = []
    for (const [index, part] of prepared.entries()) {
      const preauthorized = index === 0 ? { intents, witness } : { intents }
      mined.push(TxHash.fromString((await sendPrepared(part, { preauthorized })).txHash))
    }
    return mined
  }

  /** Adds `total` to the account's balance, in deposits the portal takes. */
  const fund = async (total: bigint) => {
    for (let left = total; left > 0n; left -= cap) {
      await sandbox.fundPrivateBalance({
        recipient: acting.getAddress(),
        amount: left < cap ? left : cap,
      })
    }
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    const { wallet, node, tokenContract, teeSigner } = sandbox
    one = 10n ** BigInt(sandbox.tokenDecimals)
    cap = await sandbox.oxideStack.l1Deployment.portal.getTxAmountCap()
    const key = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    const prompts: AlphaAuthProvider = {
      getPubkeys: () => key.getPubkeys(),
      getPasskeySet: () => key.getPasskeySet(),
      createAuthWit: (hash) => {
        prompted += 1
        return signing ? key.createAuthWit(hash) : Promise.reject(new Error("no prompt here"))
      },
    }
    acting = await wallet.createObsidionAccount(Fr.random(), prompts)
    const funded = await sandbox.tokenService.sendToken(
      acting.getAddress(),
      (one * BigInt(SPONSORED_USES)).toString(),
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
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: SPONSORED_USES })]),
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
            amount: one,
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

  describe("a send an earlier signature covers", () => {
    it(
      "moves a covered transfer with no prompt, once",
      async () => {
        const before = await balanceOf(acting)
        await sendCovered(later.first, { intents: firstBatch })
        expect(await balanceOf(acting)).toBe(before - one)
        // Consumed: the token's authwit nullifier refuses the same intent again.
        await expect(sendCovered(later.first, { intents: firstBatch })).rejects.toThrow()
        expect(await balanceOf(acting)).toBe(before - one)
      },
      TIMEOUT * 2,
    )

    it(
      "writes a batch signed ahead with its first send, which the next send of it reads",
      async () => {
        const ahead = { first: Fr.random(), second: Fr.random() }
        const batch = await Promise.all([intentOf(ahead.first), intentOf(ahead.second)])
        const witness = await signAhead(batch)
        const before = await balanceOf(acting)
        await sendCovered(ahead.first, { intents: batch, witness })
        await sendCovered(ahead.second, { intents: batch })
        expect(await balanceOf(acting)).toBe(before - 2n * one)
      },
      TIMEOUT * 2,
    )

    it(
      "sends four prepared withdrawals under one signature made before the first",
      async () => {
        const amounts = [one + 1n, one, one, one]
        const before = await balanceOf(acting)
        const mined = await withdraw(amounts)
        expect(new Set(mined.map(String)).size).toBe(amounts.length)
        const effects = await Promise.all(mined.map((txHash) => sandbox.node.getTxEffect(txHash)))
        const blocks = effects.map((effect) => Number(effect!.l2BlockNumber))
        expect(blocks).toEqual([...new Set(blocks)].sort((a, b) => a - b))
        expect(await balanceOf(acting)).toBe(before - sum(amounts))
      },
      TIMEOUT * 4,
    )

    it(
      "refuses a prepared withdrawal under another ClaimFPC or for another amount, with nothing sent",
      async () => {
        const before = await balanceOf(acting)
        const [part] = await prepareExits([one])
        const other = { ...sponsor, fpcAddress: recipient() }
        await expect(sendPrepared(part!, { sponsor: other })).rejects.toThrow(
          PreparedExitSponsorError,
        )
        await expect(sendPrepared(part!, { amount: one - 1n })).rejects.toThrow(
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

  describe("a withdrawal over the network's maximum", () => {
    it.each([
      { split: "the maximum and one token", amountsOf: () => [cap, one] },
      { split: "four equal amounts", amountsOf: () => Array<bigint>(4).fill(cap / 2n) },
    ])(
      "takes its total from the balance once and sends it all to the recipient, as $split",
      async ({ amountsOf }) => {
        const amounts = amountsOf()
        const total = sum(amounts)
        await fund(total)
        const before = await balanceOf(acting)
        const promptedBefore = prompted

        const mined = await withdraw(amounts)

        const withdrawals = (
          await Promise.all(
            mined.map((txHash) => readL1Claim(sandbox, txHash, acting.getAddress())),
          )
        ).flat()
        for (const { recipient: to, amount, signedByEnclave } of withdrawals) {
          expect(to).toEqual(L1_RECIPIENT)
          expect(amount).toBeGreaterThan(0n)
          expect(amount).toBeLessThanOrEqual(cap)
          expect(signedByEnclave).toBe(true)
        }
        // A withdrawal's amount is what it took from the balance, its fee and tips included.
        expect(sum(withdrawals.map(({ amount }) => amount))).toBe(total)
        expect(new Set(withdrawals.map(({ messageHash }) => messageHash.toString())).size).toBe(
          withdrawals.length,
        )
        expect(await balanceOf(acting)).toBe(before - total)
        expect(prompted - promptedBefore).toBe(1)
      },
      TIMEOUT * 4,
    )

    it(
      "is refused by the token as a single withdrawal, with nothing sent",
      async () => {
        const total = cap + 1n
        await fund(total)
        const before = await balanceOf(acting)
        const exit = prompting(() =>
          sandbox.tokenService.exitToL1PrivateSponsored(L1_RECIPIENT, total.toString(), sponsor, {
            userAccount: acting,
            useRawAmount: true,
            withdrawal: sandbox.withdrawal,
          }),
        )
        await expect(exit).rejects.toThrow("amount exceeds max note amount")
        expect(await balanceOf(acting)).toBe(before)
      },
      TIMEOUT * 2,
    )
  })
})
