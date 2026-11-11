/**
 * A pot on the real token, every call ClaimFPC-sponsored, between two wallets with their own PXEs.
 * Alice opens the pot and joins it. Bob finds it from the pot's secret alone and joins with his
 * invite. Alice proposes a payment, Bob approves it and Alice runs it. Bob then approves and runs a
 * second in one tx. Once the pot expires Bob closes it down and both take their refunds.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../../src/services/claimFpc/claimSponsor.js"
import { TokenService } from "../../src/services/token/TokenService.js"
import { PotService, type Pot, type PotState } from "../../src/services/pot/PotService.js"
import {
  potLinkInvitee,
  potRefund,
  type PotConfig,
  type PotProposal,
} from "../../src/services/pot/potRules.js"
import { SANDBOX_URL, TIMEOUT, getChainTimestamp } from "../utils/index.js"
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
import {
  l1DepositAndClaimPrivateBalance,
  setupOxideTokenSandbox,
} from "../utils/oxide/oxideTokenSandbox.js"

const UNIT = 10n ** 18n
const FUNDS = 20n * UNIT
const LIFETIME_SECONDS = 3600

interface Member {
  account: ObsidionAccount
  wallet: ObsidionWalletTest
  tokens: TokenService
  pots: PotService
}

describe("pot (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let sponsor: ClaimSponsorContext
  let alice: Member
  let bob: Member
  let vendor: AztecAddress
  let config: PotConfig
  const secret = Fr.random()
  const invites = [Fr.random(), Fr.random()]
  const pot: Record<"alice" | "bob", Pot> = {} as never

  /** An account of `wallet`, subscribed to the rail and holding FUNDS. */
  async function member(wallet: ObsidionWalletTest, name: string, bootstrapPk: Hex) {
    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    const account = await wallet.createObsidionAccount(Fr.random(), provider)
    const user = account.getAddress()
    await registerSponsorFpc(wallet, sponsor)
    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const authorize = (
      await Contract.at(user, accountArtifact, wallet).methods.authorize_intents!(
        padIntentHashes([]),
      ).request()
    ).calls[0]!
    const { witness } = await makeNameClaimWitness(
      user,
      toBytes(keccak256(toBytes(name))),
      bootstrapPk,
    )
    await wallet.sendTx(
      await buildClaimSubscribePayload({
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact: sponsor.fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        user,
        innerCalls: [authorize],
        classWitnesses: [await classWitnessFor(await account.getContractInstance())],
        combinedAuthWitness: await provider.createAuthWit(
          await computeIntentsOnlyAuthWitHash(
            user,
            { chainId: account.getChainId(), version: account.getVersion() },
            [],
          ),
        ),
        gate: nameClaimGate(witness),
      }),
      {
        from: NO_FROM,
        sendMessagesAs: user,
        additionalScopes: [user],
        fee: claimFpcSponsoredFee(sponsor.policy, []),
      },
    )
    const tokens = await TokenService.create(
      wallet,
      account,
      sandbox.tokenContract.address,
      sandbox.teeSigner,
    )
    await tokens.getTokenContract()
    await l1DepositAndClaimPrivateBalance({
      oxideStack: sandbox.oxideStack,
      wallet,
      recipient: user,
      amount: FUNDS,
      sharedSecretFr: Fr.random(),
      tokenContract: sandbox.tokenContract,
    })
    const pots = new PotService({
      wallet,
      contractService: sandbox.contractService,
      tokenService: tokens,
      account,
      teeSigner: sandbox.teeSigner,
    })
    return { account, wallet, tokens, pots }
  }

  const balance = ({ tokens }: Member) => tokens.getBalance()

  const shares = (state: PotState, who: Member) =>
    state.members.find(({ account }) => account.equals(who.account.getAddress()))?.shares

  /** The chain's time, moved forward past `timestamp`. */
  async function warpPast(timestamp: bigint) {
    const res = await fetch(SANDBOX_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "nodeDebug_warpL2TimeAtLeastTo",
        params: [Number(timestamp) + 1],
      }),
    })
    const body = (await res.json()) as { error?: { message?: string } }
    if (body.error) throw new Error(`nodeDebug_warpL2TimeAtLeastTo: ${body.error.message}`)
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const fpc = await setupClaimFPC(
      sandbox.wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 40 })]),
    )
    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    sponsor = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    }
    const bobWallet = await ObsidionWalletTest.create(
      sandbox.node,
      { dataDirectory: `pxe-pot-bob-${Date.now()}` },
      undefined,
      { contractService: () => sandbox.contractService },
    )
    alice = await member(
      sandbox.wallet,
      "pot-alice",
      "0x6c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318",
    )
    bob = await member(
      bobWallet,
      "pot-bob",
      "0x8d0d3a9cb31f6a3d8ab7f3e0ad48c47b8d74f1d6a6a0c5e2b9b1d2c3e4f50617",
    )
    vendor = await AztecAddress.random()
    config = {
      token: sandbox.tokenContract.address,
      transferCap: 1000n * UNIT,
      minContribution: UNIT,
      threshold: 2,
      maxMembers: 2,
      expiresAt: BigInt((await getChainTimestamp(sandbox.node)) + LIFETIME_SECONDS),
    }
  }, TIMEOUT * 2)

  it(
    "opens a pot and seats its creator",
    async () => {
      pot.alice = await alice.pots.pot(secret)
      const invitees = await Promise.all(invites.map(potLinkInvitee))
      await alice.pots.open(pot.alice, config, invitees, sponsor)
      await alice.pots.join(pot.alice, invites[0]!, 5n * UNIT, "pot-alice", sponsor)

      const state = await alice.pots.read(pot.alice)
      expect(state.config).toEqual(config)
      expect(state.invitees.map(String)).toEqual(invitees.map(String))
      expect(state.members).toHaveLength(1)
      expect(shares(state, alice)).toBe(5n * UNIT)
      expect(state.members[0]!.tag).toBe("pot-alice")
      expect(await balance(alice)).toBe(FUNDS - 5n * UNIT)
    },
    TIMEOUT,
  )

  it(
    "lets an invitee in another PXE find the pot from its secret and join it",
    async () => {
      pot.bob = await bob.pots.pot(secret)
      expect(pot.bob.instance.address).toEqual(pot.alice.instance.address)
      expect(shares(await bob.pots.read(pot.bob), alice)).toBe(5n * UNIT)

      await bob.pots.join(pot.bob, invites[1]!, 3n * UNIT, "pot-bob", sponsor)
      await alice.pots.contribute(pot.alice, 2n * UNIT, "pot-alice", sponsor)

      const state = await alice.pots.read(pot.alice)
      expect(shares(state, alice)).toBe(7n * UNIT)
      expect(shares(state, bob)).toBe(3n * UNIT)
      expect(state.members.find((m) => m.tag === "pot-bob")).toBeDefined()
    },
    TIMEOUT,
  )

  it(
    "pays a proposal once a second member approves it",
    async () => {
      const proposal: PotProposal = {
        salt: Fr.random(),
        validUntil: config.expiresAt,
        recipient: vendor,
        amount: 4n * UNIT,
        label: "Vendor bill",
      }
      await alice.pots.propose(pot.alice, proposal, sponsor)
      const seen = (await bob.pots.read(pot.bob)).proposals
      expect(seen).toHaveLength(1)
      expect(seen[0]!.label).toBe("Vendor bill")
      expect(seen[0]!.approvers.map(String)).toEqual([alice.account.getAddress().toString()])

      await bob.pots.approve(pot.bob, seen[0]!.hash, sponsor)
      const approved = (await alice.pots.read(pot.alice)).proposals[0]!
      expect(approved.approvers).toHaveLength(2)

      await alice.pots.execute(pot.alice, approved, approved.approvers, sponsor)
      const state = await bob.pots.read(pot.bob)
      expect(state.paid).toBe(4n * UNIT)
      expect(state.proposals[0]!.executed).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "pays a proposal in the tx of its last approval",
    async () => {
      const proposal: PotProposal = {
        salt: Fr.random(),
        validUntil: config.expiresAt,
        recipient: vendor,
        amount: UNIT,
        label: "",
      }
      await alice.pots.propose(pot.alice, proposal, sponsor)
      const seen = (await bob.pots.read(pot.bob)).proposals[1]!

      await bob.pots.approveAndExecute(pot.bob, proposal, seen.approvers, sponsor)
      const state = await alice.pots.read(pot.alice)
      expect(state.paid).toBe(5n * UNIT)
      expect(state.proposals[1]!.executed).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "refunds every member their part of what is left once the pot expires",
    async () => {
      await warpPast(config.expiresAt)
      await bob.pots.closeDown(pot.bob, sponsor)
      const closed = await bob.pots.read(pot.bob)
      // 10 shares paid in, 5 paid out.
      expect(closed.refunds).toEqual({ shares: 10n * UNIT, balance: 5n * UNIT })

      const bobBefore = await balance(bob)
      await bob.pots.refund(pot.bob, bob.account.getAddress(), sponsor)
      await bob.pots.refund(pot.bob, alice.account.getAddress(), sponsor)
      expect((await balance(bob)) - bobBefore).toBe(potRefund(3n * UNIT, 10n * UNIT, 5n * UNIT))

      const state = await alice.pots.read(pot.alice)
      expect(state.refunded).toHaveLength(2)
      expect(shares(state, alice)).toBe(0n)
      expect(await balance(alice)).toBe(
        FUNDS - 7n * UNIT + potRefund(7n * UNIT, 10n * UNIT, 5n * UNIT),
      )
    },
    TIMEOUT,
  )
})
