/**
 * ClaimFPC proof-gated SIPA self-broadcast e2e, against a live sandbox + Anvil:
 *
 *  1. The user self-resolves a SIPA (SipaSelfResolver: own stealth key × resolver pubkey ECDH)
 *     and proves the derivation with the sipa_user_resolution circuit.
 *  2. `broadcast_sipa_with_proof` is a whitelisted (BY_SELF) batched call, so a FIRST-EVER
 *     broadcast rides `subscribe_with_name_claim`: ONE tx mints the subscription, initializes the
 *     account, and publishes the deposit address. Later ones ride `sponsor`, spending one use.
 *  3. Either way there is no user signature over the broadcast itself — eligibility is the proof —
 *     and the minted SIPANote is self-tagged (sendMessagesAs = user), so it is discoverable.
 *  4. The L1 leg: predict the SIPA via the Registry, fund it with the portal's underlying token,
 *     then act as the relayer (deploy clone + sweep → Pool.tippedDeposit → portal → inbox) and
 *     record the deposit with store_deposit — balance reflects the swept amount.
 *  5. Negative paths: replayed resolution, and a direct call bypassing the entrypoints.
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
  deployAccountRegistryAndSIPAFactory,
  deployDepositSubsidyManager,
  encodeDeploySIPAContract,
  encodeSweep,
  predictSIPA,
} from "@oxide/l1-contracts"
import { SIPABroadcasterContract, getHardcodedArtifact } from "@obsidion/contracts"
import {
  SELF_BROADCAST_RESWEEPABLE,
  SipaSelfResolver,
  epochDay,
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  k1PointLimbs,
  readDepositFee,
  readDepositMessageKey,
  readSweepEvents,
  type SipaK1Point,
} from "../../src/index.js"
import {
  KIND_BY_CLASS,
  KIND_BY_SELF,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaBroadcastCall,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
  sipaBroadcastSelector,
  type ClassWitnessInput,
} from "../../src/feePaymentMethod/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { DEFAULT_CONTRACTS, L1_RPC_URL } from "@obsidion/core/constants"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  setupAssertedTokenSandbox,
  type AssertedTokenSandbox,
} from "../utils/assertedTokenOxideSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import {
  generateSipaResolutionProof,
  type SipaResolutionProof,
} from "../utils/sipaResolutionProof.js"
import { withClaimFpcGasRecord } from "../utils/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpcShapes.js"

const MAX_FEE = 10n ** 21n
const NONCE = 4242
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address
const DEPOSIT_AMOUNT = 50n * 10n ** 18n
const BOOTSTRAP_PK = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("sipa-broadcast")))
/**
 * Setup needs its own budget, well above the shared per-test `TIMEOUT`: the sandbox accounts, the
 * L1 SIPA periphery and two resolution proofs all land in one hook.
 */
const SETUP_TIMEOUT = 900_000

describe("ClaimFPC: proof-gated SIPA self-broadcast (e2e)", () => {
  let sandbox: AssertedTokenSandbox
  let admin: BaseAccount
  let user: ObsidionAccount
  let userAuthProvider: EcdsaK256AlphaAuthProvider
  let broadcaster: SIPABroadcasterContract
  let fpc: ClaimFPCFixture
  let resolver: SipaSelfResolver
  let resolution: Awaited<ReturnType<SipaSelfResolver["resolve"]>>
  let proofBundle: SipaResolutionProof
  let registry: Address
  let pool: Address
  let feeStore: Address
  let subsidyManager: Address
  let fpcContract: Contract
  // What the FIRST tx bundles alongside the broadcast: the NameClaim eligibility witness and the
  // account's own setup call (plus its ByClass witness and the one passkey assertion it needs).
  let claimWitness: Awaited<ReturnType<typeof makeNameClaimWitness>>["witness"]
  let setupCall: FunctionCall
  let accountWitness: ClassWitnessInput
  let setupAuthWit: AuthWitness
  /** A second resolution + proof, so a `sponsor`-carried broadcast has a fresh (single-use) one. */
  let secondResolution: Awaited<ReturnType<SipaSelfResolver["resolve"]>>
  let secondProof: SipaResolutionProof

  /** The broadcast as a batched call, for whichever entrypoint carries it. */
  function broadcastCall(
    res: Awaited<ReturnType<SipaSelfResolver["resolve"]>>,
    bundle: SipaResolutionProof,
  ) {
    return buildSipaBroadcastCall({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      user: user.getAddress(),
      messageSecret: res.messageSecret,
      recoveryAddress: res.recoveryAddress,
      depositPool: EthAddress.fromString(pool),
      depositFeeStore: EthAddress.fromString(feeStore),
      userPubKey: resolver.userPubKeyLimbs(),
      day: res.day,
      proof: bundle.proof,
      vkey: bundle.vkey,
    })
  }

  /** A `sponsor` batch carrying just the broadcast — no account call, no authwit, no signature. */
  async function sponsoredBroadcast(
    res = resolution,
    bundle = proofBundle,
  ): Promise<ExecutionPayload> {
    return buildClaimSponsorPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      user: user.getAddress(),
      innerCalls: [await broadcastCall(res, bundle)],
    })
  }

  const LONE_BROADCAST = "sponsor[fpc.broadcast_sipa_with_proof]"

  function sendBroadcast(payload: ExecutionPayload, gasFlavor?: string) {
    // The declared limits must match the shape the payload actually carries, or the tx runs out of
    // gas in the private tail: the flavor when there is one (it names the shape), and the lone
    // broadcast otherwise — every send here without a flavor carries exactly that.
    const opts = {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [fpc.fpcAddress, user.getAddress(), broadcaster.address],
      fee: sponsoredFeeFor(gasFlavor ?? LONE_BROADCAST),
    }
    return sandbox.wallet.sendTx(
      payload,
      gasFlavor ? withClaimFpcGasRecord(gasFlavor, payload, opts) : opts,
    )
  }

  function subscriptionUses() {
    return fpcContract.methods.get_subscription_uses!(user.getAddress())
      .simulate({ from: user.getAddress() })
      .then((r) => Number((r as { result: bigint }).result))
  }

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox()
    admin = sandbox.accounts[0]!
    const { wallet, node, sponsoredFeePaymentMethod } = sandbox

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    userAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    user = await wallet.createObsidionAccount(Fr.random(), userAuthProvider)

    const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    const accountContract = Contract.at(user.getAddress(), accountArtifact, wallet)
    accountWitness = await classWitnessFor(await user.getContractInstance())
    const setupSelector = await accountContract.methods.entrypoint_setup_intents_only!.selector()

    // L2: fresh SIPABroadcaster.
    const broadcasterArtifact = await getSipaBroadcasterArtifact()
    const deployed = await SIPABroadcasterContract.deploy(wallet, broadcasterArtifact).send({
      from: admin.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    broadcaster = deployed.contract
    const broadcasterInstance = await node.getContract(broadcaster.address)
    await wallet.registerContract(broadcasterInstance!, broadcasterArtifact)

    // L1: the SIPA periphery around the already-deployed portal + token. The CCIP verifier is
    // never exercised here, so the Registry gets the zero address.
    const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
    const relayerAddress = relayerWallet.account!.address
    const deployment = await deployAccountRegistryAndSIPAFactory(
      relayerWallet,
      publicClient,
      ZERO_ADDRESS,
      relayerAddress,
    )
    registry = deployment.accountRegistry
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

    // Self-resolve + prove, twice: each resolution is single-use, so the `subscribe`-carried
    // broadcast and the `sponsor`-carried one need one apiece.
    const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(Fr.random().toBigInt()).toAffine()
    const resolverPub: SipaK1Point = { x: resolverPoint.x, y: resolverPoint.y }
    const userStealthPrivateKey = Fr.random().toBigInt()
    resolver = new SipaSelfResolver(userStealthPrivateKey, resolverPub)
    const day = epochDay(await getChainTimestamp(node))
    const proveFor = async (nonce: number) => {
      const res = await resolver.resolve(user.getAddress(), day, nonce)
      const bundle = await generateSipaResolutionProof({
        day,
        nonce,
        userPrivateKey: userStealthPrivateKey,
        userPublicKey: resolver.userPublicKey,
        resolverPublicKey: resolverPub,
        userL2Address: user.getAddress(),
      })
      return { res, bundle }
    }
    ;({ res: resolution, bundle: proofBundle } = await proveFor(NONCE))
    ;({ res: secondResolution, bundle: secondProof } = await proveFor(NONCE + 1))

    // FPC whitelist: the account's setup call plus the FPC's OWN broadcast (BY_SELF) — without the
    // latter the batch cannot dispatch the broadcast at all.
    const limbs = k1PointLimbs(resolverPub)
    const config = makeTestClaimFpcConfig(
      [
        {
          kind: KIND_BY_CLASS,
          target: accountWitness.classId,
          selector: setupSelector.toField(),
          max_fee: MAX_FEE,
        },
        {
          kind: KIND_BY_SELF,
          target: Fr.ZERO,
          selector: await sipaBroadcastSelector(await getClaimFPCArtifact()),
          max_fee: MAX_FEE,
        },
      ],
      {
        maxDailyTx: 10,
        sipa: {
          sipa_broadcaster: broadcaster.address,
          sipa_resolver_pub_key_x_lo: limbs.xLo,
          sipa_resolver_pub_key_x_hi: limbs.xHi,
          sipa_resolver_pub_key_y_lo: limbs.yLo,
          sipa_resolver_pub_key_y_hi: limbs.yHi,
          sipa_vkey_hash: proofBundle.vkeyHash,
        },
      },
    )
    fpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, config)
    fpcContract = Contract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)

    // Prepared, NOT sent: the first test's single tx is what subscribes.
    claimWitness = (await makeNameClaimWitness(user.getAddress(), NAME_HASH, BOOTSTRAP_PK)).witness
    const [pubKeyX, pubKeyY] = await userAuthProvider.getPubkeys()
    setupCall = (
      await accountContract.methods.entrypoint_setup_intents_only!(
        padIntentHashes([]),
        Array.from(pubKeyX),
        Array.from(pubKeyY),
      ).request()
    ).calls[0]!
    setupAuthWit = await userAuthProvider.createAuthWit(await computeIntentsOnlySignatureHash([]))
  }, SETUP_TIMEOUT)

  it(
    "subscribes, initializes the account and broadcasts a self-resolved SIPA in ONE tx",
    async () => {
      // What the browser's first-ever Receive sends. The user's ONLY signature is the setup
      // assertion (the account enabling its own passkey); the broadcast itself is signature-free.
      await sendBroadcast(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          user: user.getAddress(),
          innerCalls: [setupCall, await broadcastCall(resolution, proofBundle)],
          // Only the account call needs one; the broadcast matches BY_SELF, which takes no witness.
          classWitnesses: [accountWitness],
          combinedAuthWitness: setupAuthWit,
          claim: claimWitness,
        }),
        "subscribe[account_setup,fpc.broadcast_sipa_with_proof]",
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
        resolution.messageSecret.toString(),
      )
      // The subscribe minted `max_daily_tx - 1` accounting for its own tx, and the broadcast riding
      // that same tx consumed nothing further — one tx, one use, not two.
      expect(await subscriptionUses()).toBe(fpc.config.max_daily_tx - 1)
    },
    TIMEOUT,
  )

  it(
    "carries a later broadcast on `sponsor`, spending one subscription use",
    async () => {
      await sendBroadcast(
        await sponsoredBroadcast(secondResolution, secondProof),
        "sponsor[fpc.broadcast_sipa_with_proof]",
      )

      const notes = await fetchSipaNotes(
        SIPABroadcasterContract.at(
          broadcaster.address,
          await getSipaBroadcasterArtifact(),
          sandbox.wallet,
        ),
        user.getAddress(),
      )
      expect(notes.map((n) => n.sharedSecretSalt.toString())).toContain(
        secondResolution.messageSecret.toString(),
      )
      expect(await subscriptionUses()).toBe(fpc.config.max_daily_tx - 2)
    },
    TIMEOUT,
  )

  it(
    "rejects a direct call: the broadcast is `#[only_self]`, reachable only via a dispatched batch",
    async () => {
      // The regression guard for this shape: the broadcast used to BE an entrypoint. Invoking it as
      // one bypasses the whitelist, the subscription and the fee cap, so it must not work — the
      // msg_sender the attribute injects can only be satisfied by a dispatch from within the FPC.
      const direct = new ExecutionPayload(
        [await broadcastCall(secondResolution, secondProof)],
        [],
        [],
        [],
        fpc.fpcAddress,
      )
      await expect(sendBroadcast(direct)).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "profiles: resolution proof timing + per-circuit gate counts",
    async () => {
      // Simulation-only (skipProofGeneration): consumes no nullifiers, safe alongside the
      // real broadcasts in this suite. The per-step table is the evidence that the recursive
      // verify sits in its OWN circuit rather than inside the entrypoint's.
      const payload = await sponsoredBroadcast()
      const profile = await sandbox.wallet.profileTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [fpc.fpcAddress, user.getAddress(), broadcaster.address],
        profileMode: "gates",
        skipProofGeneration: true,
      })

      const steps = profile.executionSteps.map((s) => ({
        fn: s.functionName,
        gates: s.gateCount ?? 0,
      }))
      const total = steps.reduce((acc, s) => acc + s.gates, 0)
      console.log(
        `[sipa-profile] resolution proof: witness ${proofBundle.timings.witnessMs}ms, ` +
          `prove ${proofBundle.timings.proveMs}ms`,
      )
      console.table(steps)
      console.log(`[sipa-profile] total gates: ${total}`)

      expect(steps.length).toBeGreaterThan(0)
      expect(total).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  // No tampered-proof negative here: proof validity is enforced at PROVING time, and the
  // sandbox runs proverless — a tampered secret sometimes mines. Cover with a realProofs run.

  it(
    "blocks a replayed resolution (recipient-hash nullifier); no second note lands",
    async () => {
      // The dup nullifier surfaces at submission ("Existing nullifier") or at block build
      // (dropped: txEffect stays undefined) depending on mempool timing. Either way: one note.
      const payload = await sponsoredBroadcast()
      try {
        const result = (await sendBroadcast(payload)) as { txEffect?: unknown }
        expect(result?.txEffect).toBeUndefined()
      } catch (e) {
        expect(String(e)).toMatch(/existing nullifier/i)
      }

      const notes = await fetchSipaNotes(
        SIPABroadcasterContract.at(
          broadcaster.address,
          await getSipaBroadcasterArtifact(),
          sandbox.wallet,
        ),
        user.getAddress(),
      )
      expect(
        notes.filter((n) => n.sharedSecretSalt.toString() === resolution.messageSecret.toString()),
      ).toHaveLength(1)
    },
    TIMEOUT,
  )

  it(
    "funds the predicted SIPA, sweeps as the relayer, and the deposit becomes claimable",
    async () => {
      const { publicClient, relayerWallet, l1Deployment } = sandbox.oxideStack
      const relayerAddress = relayerWallet.account!.address

      const sipa = await predictSIPA(
        publicClient,
        registry,
        resolution.recipientHash.toString() as Hex,
        resolution.recoveryAddress.toString() as Address,
        sandbox.rollupVersion,
        pool,
        feeStore,
        SELF_BROADCAST_RESWEEPABLE,
      )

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
        to: registry,
        data: encodeDeploySIPAContract({
          recipientCommitment: resolution.recipientHash.toString() as Hex,
          recoveryAddress: resolution.recoveryAddress.toString() as Address,
          rollupVersion: sandbox.rollupVersion,
          depositPool: pool,
          depositFeeStore: feeStore,
          resweepable: SELF_BROADCAST_RESWEEPABLE,
        }),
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
          resolution.messageSecret,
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
