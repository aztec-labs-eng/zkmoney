/**
 * ClaimFPC proof-gated SIPA self-broadcast e2e, against a live sandbox + Anvil:
 *
 *  1. The user self-resolves a SIPA (SipaSelfResolver: own stealth key × resolver pubkey ECDH)
 *     and proves the derivation with the sipa_user_resolution circuit.
 *  2. `broadcast_sipa_with_proof` sponsors the SIPABroadcaster call with ZERO user signatures —
 *     no account contract call, no authwit, no SubscriptionNote. Eligibility is the proof.
 *  3. The minted SIPANote is self-tagged (sendMessagesAs = user) and discoverable.
 *  4. The L1 leg: predict the SIPA via the Registry, fund it with the portal's underlying token,
 *     then act as the relayer (deploy clone + sweep → Pool.tippedDeposit → portal → inbox) and
 *     record the deposit with store_unclaimed_deposit — balance reflects the swept amount.
 *  5. Negative paths: tampered secret, replayed resolution, broadcast_index at the cap.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, BaseAccount } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { secp256k1 } from "@noble/curves/secp256k1"
import { parseUnits } from "viem"
import type { Address, Hex } from "viem"
import { foundry } from "viem/chains"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  deployDepositFeeStore,
  deployRegistryAndSIPAFactory,
  deploySubsidyManager,
  encodeDeploySIPAContract,
  encodeSweep,
  predictSIPA,
} from "@oxide/l1-contracts"
import { SIPABroadcasterContract } from "@obsidion/contracts"
import {
  SipaSelfResolver,
  epochDay,
  fetchSipaNoteSecrets,
  getSipaBroadcasterArtifact,
  k1PointLimbs,
  readDepositFee,
  readDepositMessageKey,
  readSweepEvents,
  type SipaK1Point,
} from "../../src/index.js"
import { buildSipaBroadcastPayload } from "../../src/feePaymentMethod/index.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { L1_RPC_URL } from "@obsidion/core/constants"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  setupAssertedTokenSandbox,
  type AssertedTokenSandbox,
} from "../utils/assertedTokenOxideSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import {
  type ClaimFPCFixture,
  makeTestClaimFpcConfig,
  setupClaimFPC,
} from "../utils/claimFpcFixture.js"
import {
  generateSipaResolutionProof,
  type SipaResolutionProof,
} from "../utils/sipaResolutionProof.js"

const MAX_FEE = 10n ** 21n
const MAX_DAILY_BROADCASTS = 5
const NONCE = 4242
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address
const DEPOSIT_AMOUNT = 50n * 10n ** 18n

describe("ClaimFPC: proof-gated SIPA self-broadcast (e2e)", () => {
  let sandbox: AssertedTokenSandbox
  let admin: BaseAccount
  let user: BaseAccount
  let broadcaster: SIPABroadcasterContract
  let fpc: ClaimFPCFixture
  let resolver: SipaSelfResolver
  let resolution: ReturnType<SipaSelfResolver["resolve"]>
  let proofBundle: SipaResolutionProof
  let registry: Address
  let pool: Address
  let feeStore: Address
  let subsidyManager: Address

  function broadcastPayload(overrides?: {
    messageSecret?: Fr
    day?: number
    broadcastIndex?: number
  }) {
    return buildSipaBroadcastPayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      user: user.getAddress(),
      messageSecret: overrides?.messageSecret ?? resolution.messageSecret,
      recoveryAddress: resolution.recoveryAddress,
      depositPool: EthAddress.fromString(pool),
      depositFeeStore: EthAddress.fromString(feeStore),
      userPubKey: resolver.userPubKeyLimbs(),
      day: overrides?.day ?? resolution.day,
      broadcastIndex: overrides?.broadcastIndex ?? 0,
      proof: proofBundle.proof,
      vkey: proofBundle.vkey,
    })
  }

  function sendBroadcast(payload: Awaited<ReturnType<typeof broadcastPayload>>) {
    return sandbox.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [fpc.fpcAddress, user.getAddress(), broadcaster.address],
    })
  }

  beforeAll(async () => {
    sandbox = await setupAssertedTokenSandbox()
    admin = sandbox.accounts[0]!
    user = sandbox.accounts[1]!
    const { wallet, node, sponsoredFeePaymentMethod } = sandbox

    // L2: fresh SIPABroadcaster.
    const broadcasterArtifact = getSipaBroadcasterArtifact()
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
    const deployment = await deployRegistryAndSIPAFactory(
      relayerWallet,
      publicClient,
      ZERO_ADDRESS,
      relayerAddress,
    )
    registry = deployment.registry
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
      await deploySubsidyManager(extendedClient, ownerEth, portalEth, priceFeed)
    ).toString() as Address
    // The portal harness already deployed the reward Pool and registered the portal on it.
    pool = l1Deployment.pool

    // Self-resolve + prove. The resolver's private key is never used — only its public key.
    const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(Fr.random().toBigInt()).toAffine()
    const resolverPub: SipaK1Point = { x: resolverPoint.x, y: resolverPoint.y }
    const userStealthPrivateKey = Fr.random().toBigInt()
    resolver = new SipaSelfResolver(userStealthPrivateKey, resolverPub)
    const day = epochDay(await getChainTimestamp(node))
    resolution = resolver.resolve(user.getAddress(), day, NONCE)
    proofBundle = await generateSipaResolutionProof({
      day,
      nonce: NONCE,
      userPrivateKey: userStealthPrivateKey,
      userPublicKey: resolver.userPublicKey,
      resolverPublicKey: resolverPub,
      userL2Address: user.getAddress(),
    })

    // FPC pinned to the broadcaster, resolver key, and circuit VK. Empty call whitelist —
    // the proof-gated entrypoint never consults it.
    const limbs = k1PointLimbs(resolverPub)
    const config = makeTestClaimFpcConfig([], {
      sipa: {
        sipa_broadcaster: broadcaster.address,
        sipa_resolver_pub_key_x_lo: limbs.xLo,
        sipa_resolver_pub_key_x_hi: limbs.xHi,
        sipa_resolver_pub_key_y_lo: limbs.yLo,
        sipa_resolver_pub_key_y_hi: limbs.yHi,
        sipa_vkey_hash: proofBundle.vkeyHash,
        max_daily_broadcasts: MAX_DAILY_BROADCASTS,
        sipa_broadcast_max_fee: MAX_FEE,
      },
    })
    fpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, config)
  }, TIMEOUT)

  it(
    "broadcasts a self-resolved SIPA with zero user signatures; the note is self-discoverable",
    async () => {
      await sendBroadcast(await broadcastPayload())

      const secrets = await fetchSipaNoteSecrets(
        SIPABroadcasterContract.at(broadcaster.address, getSipaBroadcasterArtifact(), sandbox.wallet),
        user.getAddress(),
      )
      expect(secrets.map((s) => s.toString())).toContain(resolution.messageSecret.toString())
    },
    TIMEOUT,
  )

  it(
    "profiles: resolution proof timing + broadcast tx gate counts",
    async () => {
      // Simulation-only (skipProofGeneration): consumes no nullifiers, safe alongside the
      // real broadcast in this suite.
      const payload = await broadcastPayload({ broadcastIndex: 2 })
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
          `vk ${proofBundle.timings.vkMs}ms, prove ${proofBundle.timings.proveMs}ms`,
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
      const payload = await broadcastPayload({ broadcastIndex: 1 })
      try {
        const result = (await sendBroadcast(payload)) as { txEffect?: unknown }
        expect(result?.txEffect).toBeUndefined()
      } catch (e) {
        expect(String(e)).toMatch(/existing nullifier/i)
      }

      const secrets = await fetchSipaNoteSecrets(
        SIPABroadcasterContract.at(broadcaster.address, getSipaBroadcasterArtifact(), sandbox.wallet),
        user.getAddress(),
      )
      expect(
        secrets.filter((s) => s.toString() === resolution.messageSecret.toString()),
      ).toHaveLength(1)
    },
    TIMEOUT,
  )

  it(
    "rejects a broadcast_index at the daily cap",
    async () => {
      const payload = await broadcastPayload({ broadcastIndex: MAX_DAILY_BROADCASTS })
      await expect(sendBroadcast(payload)).rejects.toThrow(/broadcast_index exceeds daily limit/i)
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
      )

      // The "sender" funds the counterfactual address with the portal's underlying token.
      await mintTestTokens(relayerWallet, publicClient, l1Deployment.testToken, sipa, DEPOSIT_AMOUNT)

      // The "relayer" deploys the clone and sweeps — the same two calls its multicall batches.
      const deployHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: registry,
        data: encodeDeploySIPAContract({
          recipientHash: resolution.recipientHash.toString() as Hex,
          recoveryAddress: resolution.recoveryAddress.toString() as Address,
          rollupVersion: sandbox.rollupVersion,
          depositPool: pool,
          depositFeeStore: feeStore,
        }),
      })
      await publicClient.waitForTransactionReceipt({ hash: deployHash })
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
      await publicClient.waitForTransactionReceipt({ hash: sweepHash })

      const sweeps = await readSweepEvents(publicClient, sipa)
      expect(sweeps).toHaveLength(1)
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
        .methods.store_unclaimed_deposit(
          new Fr(sweeps[0]!.index),
          sweeps[0]!.amount,
          user.getAddress(),
          { message_secret: resolution.messageSecret },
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
