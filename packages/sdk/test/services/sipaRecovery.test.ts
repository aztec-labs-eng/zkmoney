/**
 * `recoverERC20` against the real L1 stack — the recovery escape hatch's only chain-backed proof.
 * Every other layer stops at a stand-in: forge tests (vendor) recover from a pre-deployed SIPA,
 * front-core pins the digest against viem's encoder, and the orchestration tests mock submission.
 * This spec closes the seams: the shipped key derivation and calldata, an independently encoded
 * digest, and the deploy-and-recover Multicall3 path (`buildSipaRecoverCall`) all run against a
 * freshly deployed registry/pool/portal on the sandbox's anvil.
 *
 * The deploy path is load-bearing: relayers deploy a SIPA only as part of a sweep, so the
 * `recoverable` population (sub-fee/over-cap) is counterfactual — and a plain `recoverERC20` sent
 * to a codeless address confirms while moving nothing, which this spec pins as the failure the
 * atomic deploy-and-recover exists to prevent.
 *
 * L1-only: needs the sandbox for the node's rollup wiring, but runs no L2 transaction and proves
 * nothing — fast next to the specs beside it.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { AztecNode } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { deployDepositFeeStore, encodeDeploySIPAContract } from "@oxide/l1-contracts"
import { secp256k1 } from "@noble/curves/secp256k1"
import { encodeAbiParameters, keccak256, parseAbiParameters } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex } from "viem"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"

import {
  buildSipaRecoverCall,
  deriveRecoveryAddress,
  deriveRecoveryPrivateKey,
  encodeRecoverErc20Call,
  SipaSelfResolver,
  type SelfResolvedSipa,
  type SipaK1Point,
} from "../../src/index.js"
import type { SandboxTeePortalStack } from "../utils/assertedTokenOxideSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import {
  deployHarnessTeePortalStack,
  erc20BalanceOf,
  MIGRATION_RELAYER_KEY,
} from "../migration/oxideStackHarness.js"

const SANDBOX_URL = "http://localhost:8080"
const STEP_TIMEOUT = 600_000
const AMOUNT = 10n ** 17n

describe("SIPA recoverERC20 on the real L1 stack", () => {
  let node: AztecNode
  let stack: SandboxTeePortalStack
  let extendedClient: ExtendedViemWalletClient
  let feeStore: Address
  let rollupVersion: bigint
  /** The user's stealth keypair — the shipped recovery-key derivation runs off this. */
  let stealth: { scalar: bigint; publicKey: SipaK1Point }
  let resolver: SipaSelfResolver
  let day: number

  /** Self-resolve a fresh SIPA under the deployed stack, exactly as the receive flow derives it. */
  async function resolveSipa(nonce: number): Promise<SelfResolvedSipa> {
    return resolver.resolveAddress({
      user: await AztecAddress.random(),
      day,
      nonce,
      publicClient: stack.publicClient,
      accountRegistry: stack.l1Deployment.accountRegistry as Address,
      depositPool: stack.l1Deployment.pool as Address,
      depositFeeStore: feeStore,
      rollupVersion,
    })
  }

  /**
   * The shipped signing composition: recovery key from the stealth scalar + message secret, the
   * `keccak256(abi.encode(sipa, chainId, target, token, nonce))` digest encoded independently of
   * front-core's builder (whose own test pins it to this same encoding), EIP-191-signed.
   */
  function signRecovery(
    sipa: SelfResolvedSipa,
    target: Address,
    token: Address,
    nonce: Hex,
  ): Promise<Hex> {
    const recoveryKey = deriveRecoveryPrivateKey(stealth.scalar, sipa.resolution.messageSecret)
    const digest = keccak256(
      encodeAbiParameters(parseAbiParameters("address, uint256, address, address, bytes32"), [
        sipa.sipaAddress,
        BigInt(L1_CHAIN_ID.LOCAL),
        target,
        token,
        nonce,
      ]),
    )
    const account = privateKeyToAccount(`0x${recoveryKey.toString(16).padStart(64, "0")}`)
    return account.signMessage({ message: { raw: digest } })
  }

  beforeAll(async () => {
    node = createAztecNodeClient(SANDBOX_URL)
    rollupVersion = BigInt((await node.getNodeInfo()).rollupVersion)
    const teeSigner = await LocalTeeSigner.random({
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
      l2Portal: AztecAddress.ZERO,
      rollupVersion,
    })
    stack = await deployHarnessTeePortalStack(node, teeSigner, MIGRATION_RELAYER_KEY)
    extendedClient = createExtendedL1Client(
      [L1_RPC_URL.LOCAL],
      MIGRATION_RELAYER_KEY,
      createEthereumChain([L1_RPC_URL.LOCAL], L1_CHAIN_ID.LOCAL).chainInfo,
    )
    feeStore = (await deployDepositFeeStore(extendedClient)).toString() as Address

    const scalar = Fr.random().toBigInt()
    const point = secp256k1.ProjectivePoint.BASE.multiply(scalar).toAffine()
    stealth = { scalar, publicKey: { x: point.x, y: point.y } }
    const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(Fr.random().toBigInt()).toAffine()
    resolver = new SipaSelfResolver(scalar, { x: resolverPoint.x, y: resolverPoint.y })
    const block = await stack.publicClient.getBlock()
    day = Number(block.timestamp / 86_400n)
  }, STEP_TIMEOUT)

  it(
    "a plain recoverERC20 to an undeployed SIPA confirms while moving nothing",
    async () => {
      // The trap the atomic deploy-and-recover exists for: the address has no code, so the
      // transaction is a successful no-op — a client that stops here settles the record as
      // recovered while the funds never move.
      const sipa = await resolveSipa(1)
      const token = stack.l1Deployment.testToken as Address
      await mintTestTokens(stack.relayerWallet, stack.publicClient, token, sipa.sipaAddress, AMOUNT)

      const target = privateKeyToAccount(`0x${"77".repeat(32)}`).address
      const nonce = `0x${"01".repeat(32)}` as Hex
      const call = encodeRecoverErc20Call({
        sipa: sipa.sipaAddress,
        signature: await signRecovery(sipa, target, token, nonce),
        target,
        token,
        nonce,
      })
      const hash = await extendedClient.sendTransaction({ to: call.to, data: call.data })
      const receipt = await extendedClient.waitForTransactionReceipt({ hash })
      expect(receipt.status).toBe("success")
      expect(await erc20BalanceOf(stack.publicClient, token, target)).toBe(0n)
      expect(await erc20BalanceOf(stack.publicClient, token, sipa.sipaAddress)).toBe(AMOUNT)
    },
    STEP_TIMEOUT,
  )

  it(
    "deploy-and-recovers an undeployed SIPA atomically through Multicall3",
    async () => {
      const sipa = await resolveSipa(2)
      const token = stack.l1Deployment.testToken as Address
      await mintTestTokens(stack.relayerWallet, stack.publicClient, token, sipa.sipaAddress, AMOUNT)
      // Sanity: the resolver embedded the recovery address our stealth key re-derives.
      expect(
        deriveRecoveryAddress(stealth.publicKey, sipa.resolution.messageSecret).toString(),
      ).toBe(sipa.sipaArgs.recoveryAddress.toLowerCase())
      expect(await stack.publicClient.getCode({ address: sipa.sipaAddress })).toBeUndefined()

      const target = privateKeyToAccount(`0x${"78".repeat(32)}`).address
      const nonce = `0x${"02".repeat(32)}` as Hex
      const call = buildSipaRecoverCall({
        deployed: false,
        registry: stack.l1Deployment.accountRegistry as Address,
        deployArgs: sipa.sipaArgs,
        recover: {
          sipa: sipa.sipaAddress,
          signature: await signRecovery(sipa, target, token, nonce),
          target,
          token,
          nonce,
        },
      })
      const hash = await extendedClient.sendTransaction({
        to: call.to,
        data: call.data,
        gas: 2_000_000n,
      })
      const receipt = await extendedClient.waitForTransactionReceipt({ hash })
      expect(receipt.status).toBe("success")
      expect(await stack.publicClient.getCode({ address: sipa.sipaAddress })).toBeDefined()
      expect(await erc20BalanceOf(stack.publicClient, token, target)).toBe(AMOUNT)
      expect(await erc20BalanceOf(stack.publicClient, token, sipa.sipaAddress)).toBe(0n)
    },
    STEP_TIMEOUT,
  )

  it(
    "recovers a deployed SIPA directly",
    async () => {
      const sipa = await resolveSipa(3)
      const token = stack.l1Deployment.testToken as Address
      const deployHash = await extendedClient.sendTransaction({
        to: stack.l1Deployment.accountRegistry as Address,
        data: encodeDeploySIPAContract(sipa.sipaArgs),
      })
      await extendedClient.waitForTransactionReceipt({ hash: deployHash })
      await mintTestTokens(stack.relayerWallet, stack.publicClient, token, sipa.sipaAddress, AMOUNT)

      const target = privateKeyToAccount(`0x${"79".repeat(32)}`).address
      const nonce = `0x${"03".repeat(32)}` as Hex
      const call = buildSipaRecoverCall({
        deployed: true,
        recover: {
          sipa: sipa.sipaAddress,
          signature: await signRecovery(sipa, target, token, nonce),
          target,
          token,
          nonce,
        },
      })
      const hash = await extendedClient.sendTransaction({ to: call.to, data: call.data })
      const receipt = await extendedClient.waitForTransactionReceipt({ hash })
      expect(receipt.status).toBe("success")
      expect(await erc20BalanceOf(stack.publicClient, token, target)).toBe(AMOUNT)
      expect(await erc20BalanceOf(stack.publicClient, token, sipa.sipaAddress)).toBe(0n)
    },
    STEP_TIMEOUT,
  )
})
