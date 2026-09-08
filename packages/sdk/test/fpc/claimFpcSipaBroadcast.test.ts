/**
 * ClaimFPC subscription-gated SIPA self-broadcast e2e, against a live sandbox + Anvil:
 *
 *  1. The user self-resolves a SIPA (SipaSelfResolver: own stealth key × resolver pubkey ECDH).
 *  2. `SIPABroadcaster.broadcast_sipa_*` is a whitelisted batched call, so a FIRST-EVER broadcast
 *     rides `subscribe` on the open rail: ONE tx consumes the NamePortal's L1->L2 message (the
 *     shipped open rail's gate), mints the rail's subscription, initializes the account and
 *     publishes the deposit address. Later ones ride `sponsor`, spending one use.
 *  2b. The STRICT rail beside it sponsors the registration broadcast and nothing else: its policy
 *     commits the broadcast payload tiers and nothing else, and its one use never refills.
 *  3. Either way there is no user signature over the broadcast itself — eligibility is the
 *     dispatching entrypoint's SubscriptionNote — and the minted SIPANote is self-tagged
 *     (sendMessagesAs = user), so it is discoverable.
 *  4. The L1 leg: predict the SIPA via the SIPAFactory (the deposit intent's CREATE2 preimage),
 *     fund it with the portal's underlying token, then act as the relayer (deploy clone + sweep →
 *     Pool.tippedDeposit → portal → inbox) and record the deposit with store_deposit — balance
 *     reflects the swept amount.
 *  6. Every send is METERED (CLAIMFPC_GAS_REPORT=1): a broadcast enqueues a public call, so
 *     its rows are what the gas inventory prices the strict rail and the wallet's declared limits
 *     from.
 *  5. Re-broadcasting a resolution is allowed (the broadcaster keeps no nullifier); discovery
 *     dedups the identical notes downstream.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, BaseAccount } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import type { FunctionCall } from "@aztec/stdlib/abi"
import type { AuthWitness } from "@aztec/stdlib/auth-witness"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { secp256k1 } from "@noble/curves/secp256k1"
import { keccak256, parseUnits, toBytes, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  deployDepositFeeStore,
  deployDepositSubsidyManager,
  encodeDeploySIPA,
  encodeSweep,
} from "@oxide/l1-contracts"
import { SIPA_INTENT_BROADCAST_TIERS } from "@oxide/oxide-lib/intent_payload.js"
import { SIPABroadcasterContract, getHardcodedArtifact } from "@obsidion/contracts"
import {
  SELF_BROADCAST_RESWEEPABLE,
  SipaSelfResolver,
  buildSipaBroadcast,
  epochDay,
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  readDepositFee,
  readDepositMessageKey,
  readSweepEvents,
  type SelfResolvedSipa,
  type SipaK1Point,
} from "../../src/index.js"
import {
  KIND_BY_ADDRESS,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcCallGas,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { DEFAULT_CONTRACTS, L1_RPC_URL } from "@obsidion/core/constants"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../utils/oxideTokenSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import { withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpcShapes.js"
import {
  TEST_MAX_FEE_PER_GAS,
  TEST_RAIL_REGISTRATION_BROADCAST,
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  makeTestRegistrant,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
  type TestRegistrant,
} from "../utils/claimFpcFixture.js"

const NONCE = 4242
const DEPOSIT_AMOUNT = 50n * 10n ** 18n
const BOOTSTRAP_PK = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("sipa-broadcast")))
/**
 * Setup needs its own budget, well above the shared per-test `TIMEOUT`: the sandbox accounts and
 * the L1 SIPA periphery all land in one hook.
 */
const SETUP_TIMEOUT = 900_000

describe("ClaimFPC: subscription-gated SIPA self-broadcast (e2e)", () => {
  let sandbox: OxideTokenSandbox
  let admin: BaseAccount
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let broadcaster: SIPABroadcasterContract
  let fpc: ClaimFPCFixture
  let sponsoredRail: ClaimFpcRailPolicy
  let strictRail: ClaimFpcRailPolicy
  let resolver: SipaSelfResolver
  let day: number
  /** The first self-resolved deposit address: what the `subscribe`-carried broadcast publishes. */
  let resolved: SelfResolvedSipa
  let sipaFactory: Address
  let pool: Address
  let feeStore: Address
  let subsidyManager: Address
  let fpcContract: Contract
  // What the FIRST tx bundles alongside the broadcast: the NamePortal message's witness and the
  // account's own setup call, plus its ByClass witness and the one passkey assertion it needs.
  let messageLeafIndex: bigint
  let registrant: TestRegistrant
  let setupCall: FunctionCall
  let accountWitness: ClassWitnessInput
  let setupIntents: Fr[]
  let setupAuthWit: AuthWitness
  /** A second one, so a `sponsor`-carried broadcast has a fresh (single-use) address. */
  let secondResolved: SelfResolvedSipa

  /** Self-resolve `(day, nonce)` into the deposit intent and its SIPAFactory prediction — the shape
   * a broadcast publishes and the relayer sweeps. */
  function resolveSipa(nonce: number): Promise<SelfResolvedSipa> {
    return resolver.resolveAddress({
      user: user.getAddress(),
      day,
      nonce,
      publicClient: sandbox.oxideStack.publicClient,
      sipaFactory,
      depositPool: pool,
      depositFeeStore: feeStore,
      rollupVersion: sandbox.rollupVersion,
    })
  }

  /** The broadcast as a batched call, for whichever entrypoint carries it — the generic intent
   * broadcast, matched by the open rail's `ByAny` entry or the strict rail's `BY_ADDRESS` leaf. */
  async function broadcastCall(sipa: SelfResolvedSipa) {
    const interaction = buildSipaBroadcast(broadcaster, {
      recipient: user.getAddress(),
      sharedSecretSalt: sipa.resolution.messageSecret,
      implementation: EthAddress.fromString(sipa.sipaArgs.implementation),
      recoveryAddress: sipa.resolution.recoveryAddress,
      depositPool: EthAddress.fromString(pool),
      depositFeeStore: EthAddress.fromString(feeStore),
      resweepable: SELF_BROADCAST_RESWEEPABLE,
      intent: sipa.intent,
    })
    return (await interaction.request()).calls[0]!
  }

  /** A `sponsor` batch carrying just the broadcast — no account call, no authwit, no signature. */
  async function sponsoredBroadcast(
    sipa = resolved,
    rail = sponsoredRail,
  ): Promise<ExecutionPayload> {
    return buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      policy: rail.policy,
      user: user.getAddress(),
      innerCalls: [await broadcastCall(sipa)],
    })
  }

  const LONE_BROADCAST = "sponsor[sipa_broadcaster.broadcast_sipa]"

  function sendBroadcast(
    payload: ExecutionPayload,
    gasFlavor = LONE_BROADCAST,
    rail = sponsoredRail,
  ) {
    // The flavor names the batch shape, so it both keys the measurement and (under a per-call
    // policy) sizes the declared limits; every send here without one carries the lone broadcast.
    const opts = {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [user.getAddress()],
      fee: sponsoredFeeFor(rail.policy, gasFlavor),
    }
    return sandbox.wallet.sendTx(payload, withClaimFpcGasRecord(gasFlavor, payload, opts))
  }

  function subscriptionUses(rail = sponsoredRail) {
    return fpcContract.methods.get_subscription_uses!(user.getAddress(), rail.railId)
      .simulate({ from: user.getAddress() })
      .then((r) => Number((r as { result: bigint }).result))
  }

  /** The allowance the deployed config gives a rail. */
  function railMaxTx(rail: ClaimFpcRailPolicy): number {
    return fpc.config.rails[rail.railId]!.max_tx
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    admin = sandbox.accounts[0]!
    const { wallet, node, sponsoredFeePaymentMethod } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)

    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())

    // L2: fresh SIPABroadcaster.
    const broadcasterArtifact = await getSipaBroadcasterArtifact()
    const deployed = await SIPABroadcasterContract.deploy(wallet, broadcasterArtifact).send({
      from: admin.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    broadcaster = deployed.contract
    const broadcasterInstance = await node.getContract(broadcaster.address)
    await wallet.registerContract(broadcasterInstance!, broadcasterArtifact)

    // L1: the SIPA periphery around the already-deployed portal + token. Reuse the stack's
    // SIPAFactory rather than deploying a second one — the Pool binds one factory immutably and
    // admits deposits only from the SIPAs it deployed, so a SIPA from any other factory is rejected
    // with `Pool__CallerNotSIPA`.
    const { relayerWallet, l1Deployment } = sandbox.oxideStack
    const relayerAddress = relayerWallet.account!.address
    sipaFactory = l1Deployment.sipaFactory
    const extendedClient = createExtendedL1Client(
      [L1_RPC_URL.LOCAL],
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      foundry,
    )
    const ownerEth = EthAddress.fromString(relayerAddress)
    const portalEth = EthAddress.fromString(l1Deployment.tokenPortal)
    feeStore = (await deployDepositFeeStore(extendedClient)).toString() as Address
    const priceFeed = (
      await deployL1Contract(extendedClient, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
        8,
        3000_00000000n,
      ])
    ).address
    subsidyManager = (
      await deployDepositSubsidyManager(extendedClient, ownerEth, portalEth, priceFeed)
    ).toString() as Address
    // The portal harness already deployed the reward Pool and registered the portal on it.
    pool = l1Deployment.pool

    // Self-resolve twice: each address is single-use, so the `subscribe`-carried broadcast and the
    // `sponsor`-carried one need one apiece.
    const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(Fr.random().toBigInt()).toAffine()
    const resolverPub: SipaK1Point = { x: resolverPoint.x, y: resolverPoint.y }
    const userStealthPrivateKey = Fr.random().toBigInt()
    resolver = new SipaSelfResolver(userStealthPrivateKey, resolverPub)
    day = epochDay(await getChainTimestamp(node))
    resolved = await resolveSipa(NONCE)
    secondResolved = await resolveSipa(NONCE + 1)

    // Two rails, as the shipped deployment has them: the strict one sponsors the registration
    // broadcast alone, single-shot; the open one sponsors the product's flows, including the
    // account setup call this suite batches beside a broadcast.
    //
    // The strict rail commits one entry per payload tier, off oxide's own tier list, because the
    // client picks the tier from the payload and a selector the policy does not carry is not
    // sponsorable. Each is priced from the inventory, which budgets the tiers alike.
    const broadcastEntries = await Promise.all(
      SIPA_INTENT_BROADCAST_TIERS.map(async (tier) => {
        const sipaGas = claimFpcCallGas({ name: tier.method })
        return {
          kind: KIND_BY_ADDRESS,
          target: broadcaster.address.toField(),
          selector: (await broadcaster.methods[tier.method]!.selector()).toField(),
          max_fee: (BigInt(sipaGas.daGas) + BigInt(sipaGas.l2Gas)) * TEST_MAX_FEE_PER_GAS,
        }
      }),
    )
    fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([
        {
          name: TEST_RAIL_REGISTRATION_BROADCAST,
          gate: "nameClaim",
          entries: broadcastEntries,
          maxTx: 1,
          refillPeriodSeconds: 0n,
        },
        openRailSpec({ gate: "registration", maxTx: 10 }),
      ]),
    )
    sponsoredRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    strictRail = fixtureRail(fpc, TEST_RAIL_REGISTRATION_BROADCAST)
    fpcContract = Contract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)

    // The portal's attestation for this user's L1 account, standing in for oxide's NamePortal: the
    // anvil EOA the fixture config pins as the sender puts it in the Inbox, and the rollup imports
    // it.
    const nodeInfo = await node.getNodeInfo()
    registrant = makeTestRegistrant()
    const message = await sendRegistrationMessage(
      testL1Client(testNamePortalAccount()),
      nodeInfo.l1ContractAddresses.inboxAddress.toString() as Hex,
      fpc.fpcAddress,
      registrant,
      { rollupVersion: nodeInfo.rollupVersion },
    )
    await waitForSandboxL1ToL2Message(wallet, admin, message.messageHash, {
      timeoutSeconds: 120,
      feePaymentMethod: sponsoredFeePaymentMethod,
    })
    messageLeafIndex = message.leafIndex

    // Prepared, NOT sent: the first test's single tx is what subscribes. No execution intents ride
    // a broadcast batch, so the setup call authorizes none.
    const intents: Fr[] = []
    const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
    setupCall = (
      await accountContract.methods.entrypoint_setup_intents_only!(
        padIntentHashes(intents),
        Array.from(pubKeyX),
        Array.from(pubKeyY),
      ).request()
    ).calls[0]!
    setupIntents = intents
    setupAuthWit = await userAuthProvider.createAuthWit(
      await computeIntentsOnlySignatureHash(intents),
    )
  }, SETUP_TIMEOUT)

  it(
    "subscribes, initializes the account and broadcasts a self-resolved SIPA in ONE tx",
    async () => {
      // What the browser's first-ever Receive sends. The user's ONLY signature is the setup
      // assertion, the account enabling its own passkey; the broadcast itself is signature-free.
      await sendBroadcast(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: sponsoredRail.railId,
          policy: sponsoredRail.policy,
          user: user.getAddress(),
          innerCalls: [setupCall, await broadcastCall(resolved)],
          // Only the account call carries one; the broadcast matches the `ByAny` entry, no witness.
          classWitnesses: [accountWitness],
          intentHashes: setupIntents,
          combinedAuthWitness: setupAuthWit,
          gate: await registrationGate(user.getAddress(), registrant, {
            leafIndex: messageLeafIndex,
          }),
        }),
        "subscribe[registration,account_setup,sipa_broadcaster.broadcast_sipa]",
      )

      expect(await user.getIsInitialized()).toBe(true)
      const notes = await fetchSipaNotes(
        SIPABroadcasterContract.at(
          broadcaster.address,
          await getSipaBroadcasterArtifact(),
          sandbox.wallet,
        ),
        user.getAddress(),
      )
      expect(notes.map((n) => n.sharedSecretSalt.toString())).toContain(
        resolved.resolution.messageSecret.toString(),
      )
      // The subscribe minted the rail's allowance less its own tx, and the broadcast riding that
      // same tx consumed nothing further — one tx, one use, not two.
      expect(await subscriptionUses()).toBe(railMaxTx(sponsoredRail) - 1)
    },
    TIMEOUT,
  )

  it(
    "carries a later broadcast on `sponsor`, spending one subscription use",
    async () => {
      await sendBroadcast(await sponsoredBroadcast(secondResolved))

      const notes = await fetchSipaNotes(
        SIPABroadcasterContract.at(
          broadcaster.address,
          await getSipaBroadcasterArtifact(),
          sandbox.wallet,
        ),
        user.getAddress(),
      )
      expect(notes.map((n) => n.sharedSecretSalt.toString())).toContain(
        secondResolved.resolution.messageSecret.toString(),
      )
      expect(await subscriptionUses()).toBe(railMaxTx(sponsoredRail) - 2)
    },
    TIMEOUT,
  )

  it(
    "sponsors a registration broadcast on the strict rail and nothing else",
    async () => {
      // What the strict rail exists for: one tx, one call, the deposit-address broadcast. A third
      // address keeps it independent of the open-rail broadcasts above.
      const strictSipa = await resolveSipa(NONCE + 2)
      const { witness } = await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)

      await sendBroadcast(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: strictRail.railId,
          policy: strictRail.policy,
          user: user.getAddress(),
          innerCalls: [await broadcastCall(strictSipa)],
          gate: nameClaimGate(witness),
        }),
        "subscribe[nameClaim,sipa_broadcaster.broadcast_sipa]",
        strictRail,
      )

      // The account setup call the open rail dispatches has no leaf on this rail, so the batch
      // cannot even be assembled — the client's mirror of the circuit's `call not whitelisted`
      // (config.nr pins the circuit's own refusal).
      await expect(
        buildClaimSponsorPayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: strictRail.railId,
          policy: strictRail.policy,
          user: user.getAddress(),
          innerCalls: [setupCall, await broadcastCall(strictSipa)],
          classWitnesses: [accountWitness],
        }),
      ).rejects.toThrow(/policy has no entry/i)

      // Single-shot: the subscribe spent the rail's only use and it never refills.
      expect(await subscriptionUses(strictRail)).toBe(0)
      await expect(
        sendBroadcast(await sponsoredBroadcast(strictSipa, strictRail), LONE_BROADCAST, strictRail),
      ).rejects.toThrow(/allowance exhausted/i)
    },
    TIMEOUT,
  )

  it(
    "profiles: per-circuit gate counts",
    async () => {
      // Simulation-only (skipProofGeneration): consumes no nullifiers, safe alongside the
      // real broadcasts in this suite.
      const payload = await sponsoredBroadcast()
      const profile = await sandbox.wallet.profileTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        profileMode: "gates",
        skipProofGeneration: true,
      })

      const steps = profile.executionSteps.map((s) => ({
        fn: s.functionName,
        gates: s.gateCount ?? 0,
      }))
      const total = steps.reduce((acc, s) => acc + s.gates, 0)
      console.table(steps)
      console.log(`[sipa-profile] total gates: ${total}`)

      expect(steps.length).toBeGreaterThan(0)
      expect(total).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  it(
    "allows re-broadcasting the same resolution; discovery dedups the identical notes",
    async () => {
      // The broadcaster keeps no nullifier, so a re-broadcast of an already-published address
      // succeeds (this is what un-wedges a client whose publish landed but whose cache stamp
      // didn't). The cost is the sender's own subscription use; downstream, syncSipaDeposits
      // dedups notes by shared secret and the deposit store is keyed by address.
      await sendBroadcast(await sponsoredBroadcast())

      const notes = await fetchSipaNotes(
        SIPABroadcasterContract.at(
          broadcaster.address,
          await getSipaBroadcasterArtifact(),
          sandbox.wallet,
        ),
        user.getAddress(),
      )
      expect(
        notes.filter(
          (n) => n.sharedSecretSalt.toString() === resolved.resolution.messageSecret.toString(),
        ),
      ).toHaveLength(2)
    },
    TIMEOUT,
  )

  it(
    "funds the predicted SIPA, sweeps as the relayer, and the deposit becomes claimable",
    async () => {
      const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
      const relayerAddress = relayerWallet.account!.address

      // The address the broadcast published: the deposit intent's CREATE2 preimage at the factory.
      const sipa = resolved.sipaAddress

      // The "sender" funds the counterfactual address with the portal's underlying token.
      await mintTestTokens(
        relayerWallet,
        publicClient,
        l1Deployment.testToken,
        sipa,
        DEPOSIT_AMOUNT,
      )

      // The "relayer" deploys the clone and sweeps — the same two calls its multicall batches.
      // Both receipts are asserted: `waitForTransactionReceipt` resolves on a REVERTED tx too, and
      // a sweep sent to an address that never got its clone is a no-op call that also succeeds — so
      // without these, every L1-side failure lands as an unexplained "no Sweep events".
      const deployHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: sipaFactory,
        data: encodeDeploySIPA(resolved.sipaArgs),
      })
      const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash })
      expect(deployReceipt.status).toBe("success")
      // The clone has to land at the address the sender funded, or the deposit is stranded.
      expect(await publicClient.getCode({ address: sipa })).toBeTruthy()

      const sweepHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: sipa,
        data: encodeSweep({
          token: l1Deployment.testToken,
          relayer: relayerAddress,
          subsidyManager,
          intentData: resolved.intent.intentData,
          proofs: resolved.intent.proofs,
        }),
      })
      const sweepReceipt = await publicClient.waitForTransactionReceipt({ hash: sweepHash })
      expect(sweepReceipt.status).toBe("success")

      // Read with no explicit bounds, deliberately: this is the shape every caller uses, and it is
      // what caught `readSweepEvents` bounding its scan by a CACHED head — one block behind the
      // sweep just mined, so the range excluded it and the deposit was invisible.
      const sweeps = await readSweepEvents(publicClient, sipa)
      expect(sweeps).toHaveLength(1)
      expect(sweeps[0]!.blockNumber).toBe(sweepReceipt.blockNumber)
      // The pool forwards amount minus the DepositFeeStore's fee (paid to the relayer).
      const fee = await readDepositFee(publicClient, feeStore, l1Deployment.testToken)
      expect(sweeps[0]!.amount).toBe(DEPOSIT_AMOUNT - fee)

      const messageKey = await readDepositMessageKey(
        publicClient,
        l1Deployment.tokenPortal,
        sweeps[0]!.txHash,
        sweeps[0]!.index,
      )
      expect(messageKey).not.toBeNull()
      await waitForSandboxL1ToL2Message(sandbox.wallet, admin, messageKey!, {
        timeoutSeconds: 300,
        feePaymentMethod: sandbox.sponsoredFeePaymentMethod,
      })

      const balanceBefore = await sandbox.tokenService.getBalance(user)
      await sandbox.tokenContract
        .withWallet(sandbox.wallet)
        .methods.store_deposit(
          new Fr(sweeps[0]!.index),
          sweeps[0]!.amount,
          user.getAddress(),
          resolved.resolution.messageSecret,
        )
        .simulate({ from: user.getAddress() })
      const balanceAfter = await sandbox.tokenService.getBalance(user)
      expect(balanceAfter - balanceBefore).toBe(sweeps[0]!.amount)

      // Spend it: the user has no real notes, so this transfer claims the deposit on-chain
      // (consumes the L1→L2 message) as it goes — lazy claiming, no explicit claim tx.
      const transferHuman = "10"
      const transferAmount = parseUnits(transferHuman, sandbox.tokenDecimals)
      const adminBalanceBefore = await sandbox.tokenService.getBalance(admin)
      const transfer = await sandbox.tokenService.sendToken(admin.getAddress(), transferHuman, {
        userAccount: user,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
      })
      const result = await transfer.txPromise
      expect(result.receipt.blockNumber).toBeDefined()

      expect(await sandbox.tokenService.getBalance(user)).toBe(balanceAfter - transferAmount)
      expect(await sandbox.tokenService.getBalance(admin)).toBe(adminBalanceBefore + transferAmount)
    },
    TIMEOUT,
  )
})
