// Burn authwit test: verifies that verify_private_authwit in l1_send_to_email
// only accepts burn_private calls from the deterministic token bridge address.
//
// Prerequisites: aztec start --local-network

import { FunctionSelector } from "@aztec/aztec.js/abi"
import { beforeAll, describe, expect, it } from "vitest"
import { deployTestToken, setupTest } from "../utils/helper"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ObsidionWallet,
  TokenContract,
  TokenService,
  Visibility,
} from "@obsidion/sdk"
import { foundry } from "viem/chains"
import { createPublicClient, createWalletClient, http } from "viem"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr, GrumpkinScalar } from "@aztec/aztec.js/fields"
import { Contract, type ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { deriveKeys, deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { createRelayerBackend } from "../../../backend/bridge-relayer/src"
import { type AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { privateKeyToAccount } from "viem/accounts"
import type { ObsidionWalletBackend } from "../../../backend/src"
import type { BridgeService } from "../../../backend/bridge-relayer/src/BridgeService"
import { deployBridgeContracts } from "../../../l1-bridge/src/index.js"
import {
  AuthWitness,
  computeAuthWitMessageHash,
  computeInnerAuthWitHashFromAction,
} from "@aztec/aztec.js/authorization"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { mintTokensToPrivate } from "../utils/helper"

const DEPOSIT_AMOUNT = 100n * 10n ** 18n
const EMAIL_REGISTRY_ADDRESS = AztecAddress.ZERO

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n

// The expected deterministic bridge address, precomputed with:
//   admin = first test account, token = ZERO, portal = ZERO,
//   l1_chain_id = 31337, salt = Fr(0), deployer = ZERO (universalDeploy)
const EXPECTED_BRIDGE_ADDRESS = "0x2b457ca61370272564e5c7a0dcd4a097d236e23c53718071dc7f7a7507489d94"

describe("burnAuthwit", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let contractService: ContractService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let l2TokenAddress: AztecAddress
  let tokenInstance: TokenContract
  let l2BridgeAddress: AztecAddress
  let policyAddress: `0x${string}`
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`
  let aztecNode: AztecNode
  let relayerBackend: ObsidionWalletBackend
  let adminAccount: BaseAccount
  let adminFeePaymentMethod: SponsoredFeePaymentMethod
  let bridgeService: BridgeService
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr
  let paylinkAddress: AztecAddress
  let bridgeArtifact: Awaited<ReturnType<typeof loadContractArtifact>>
  let precomputedBridgeAddress: AztecAddress
  let precomputedInstance: ContractInstanceWithAddress

  beforeAll(async () => {
    const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })

    // ── STEP 1: Precompute deterministic bridge address ─────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 1: Precompute deterministic bridge address")
    console.log("=".repeat(60))

    const bridgeArtifactJson = await import(
      "../../src/artifacts/target/token_bridge/obsidion_token_bridge-ObsidionTokenBridge.json"
    )
    bridgeArtifact = loadContractArtifact(bridgeArtifactJson as unknown as NoirCompiledContract)

    const accountsData = await getInitialTestAccountsData()
    const adminAddr = accountsData[0].address

    // precomputedInstance = await getContractInstanceFromInstantiationParams(bridgeArtifact, {
    //   constructorArgs: [
    //     adminAddr, // admin
    //     AztecAddress.ZERO, // token (set later)
    //     EthAddress.ZERO, // portal (set later)
    //     new Fr(L1_CHAIN_ID), // l1_chain_id
    //   ],
    //   salt: new Fr(0n),
    //   deployer: AztecAddress.ZERO, // universalDeploy
    // })
    // precomputedBridgeAddress = precomputedInstance.address
    // console.log(`   Precomputed bridge address: ${precomputedBridgeAddress.toString()}`)

    // ── STEP 2: Deploy L1 contracts ─────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 2: Deploy L1 contracts")
    console.log("=".repeat(60))

    aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    const nodeInfo = await aztecNode.getNodeInfo()
    registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`

    const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
    const relayerL1Wallet = createWalletClient({
      account: relayerAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const l1Deployment = await deployBridgeContracts(
      relayerL1Wallet as any,
      publicClient as any,
      registryAddress,
    )
    policyAddress = l1Deployment.bridgePolicy
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken
    console.log(`   BridgePolicy: ${policyAddress}`)
    console.log(`   TokenPortal:  ${portalAddress}`)
    console.log(`   TestERC20:    ${l1TokenAddress}`)

    // ── STEP 3: Setup test wallet + relayer backend ─────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 3: Setup test wallet + relayer backend")
    console.log("=".repeat(60))

    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()

    wallet = _wallet as unknown as ObsidionWalletTest
    deployerAccount = _accounts[0]
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    const relayer = await createRelayerBackend({
      aztecNodeUrl: AZTEC_NODE_URL,
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1RpcUrl: L1_RPC_URL,
      l1ChainId: L1_CHAIN_ID,
      l1Chain: foundry,
      policyAddress,
      portalAddress,
      tokenAddress: l1TokenAddress,
      dataDirectory: "pxe-relayer-backend",
    })
    relayerBackend = relayer.backend
    adminAccount = relayer.adminAccount
    adminFeePaymentMethod = relayer.sponsoredFeePaymentMethod
    bridgeService = relayer.bridgeService
    contractService = relayer.contractService

    // ── STEP 4: Deploy bridge deterministically ─────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 4: Deploy bridge (deterministic)")
    console.log("=".repeat(60))

    // Deploy with universalDeploy + salt=0 + ZERO token/portal to get deterministic address
    // const bridgeDeploy = Contract.deploy(relayerBackend as any, bridgeArtifact, [
    //   adminAccount.getAddress(), // admin
    //   AztecAddress.ZERO, // token (set later)
    //   EthAddress.ZERO, // portal (set later)
    //   new Fr(L1_CHAIN_ID), // l1_chain_id
    // ])

    // const l2Bridge = await bridgeDeploy.send({
    //   contractAddressSalt: new Fr(0n),
    //   universalDeploy: true,
    //   from: adminAccount.getAddress(),
    //   fee: { paymentMethod: adminFeePaymentMethod },
    // })
    // l2BridgeAddress = l2Bridge.address
    // console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)
    // console.log(`   Matches precomputed: ${l2BridgeAddress.equals(precomputedBridgeAddress)}`)

    // ── STEP 5: Deploy test token (bridge as minter) ────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 5: Deploy test token")
    console.log("=".repeat(60))

    // ── STEP 6: Set token on bridge ─────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 6: Set token on bridge")
    console.log("=".repeat(60))

    const bridgeContract = Contract.at(
      AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS),
      bridgeArtifact,
      relayerBackend as any,
    )

    const tokenService = await TokenService.create(
      wallet as unknown as ObsidionWallet,
      adminAccount,
    )

    tokenInstance = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: adminAccount.getAddress(),
      deployerAccount: adminAccount,
    })

    const mint = await tokenService.mintToken(
      tokenInstance.address,
      adminAccount.getAddress(),
      DEPOSIT_AMOUNT.toString(),
      Visibility.PRIVATE,
      { userAccount: adminAccount, useRawAmount: true },
    )

    l2TokenAddress = tokenInstance.address

    await mint.txPromise

    await bridgeContract.methods.set_token(tokenInstance.address).send({
      from: adminAccount.getAddress(),
      fee: { paymentMethod: adminFeePaymentMethod },
    })
    console.log("   Token set on bridge")

    // ── STEP 7: Create + register + initialize paylink contract ─────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 7: Deploy paylink contract")
    console.log("=".repeat(60))

    paylinkSecret = Fr.random()
    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )

    const paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: Fr.random(),
      token: l2TokenAddress,
      registry_address: EMAIL_REGISTRY_ADDRESS,
      from_claimable: BigInt(Math.floor(Date.now() / 1000)),
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
    }

    paylinkInstance = await getContractInstanceFromInstantiationParams(l1SendToEmailArtifact, {
      constructorArgs: [
        paylinkArgs.amount,
        paylinkArgs.hash,
        paylinkArgs.token,
        paylinkArgs.registry_address,
        paylinkArgs.from_claimable,
        paylinkArgs.until_claimable,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: AztecAddress.ZERO,
    })
    paylinkAddress = paylinkInstance.address
    console.log(`   Paylink address: ${paylinkAddress.toString()}`)

    // Register on the wallet's PXE
    await wallet.registerContract(paylinkInstance, l1SendToEmailArtifact, paylinkSecret)

    // Also register on relayer PXE
    await (relayerBackend as any).pxe.registerContract({
      instance: paylinkInstance,
      artifact: l1SendToEmailArtifact,
    })

    // // authwit for the paylink contract
    const authwit = await tokenService.constructTransferCallAuthwit(
      {
        name: "USDC",
        symbol: "USDC",
        address: l2TokenAddress.toString(),
        decimals: 18,
      },
      paylinkArgs.amount,
      adminAccount.getAddress(),
      paylinkAddress,
    )

    // Initialize the paylink contract (call constructor)
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, wallet)
    await paylinkContract.methods
      .constructor(
        paylinkArgs.amount,
        paylinkArgs.hash,
        paylinkArgs.token,
        paylinkArgs.registry_address,
        paylinkArgs.from_claimable,
        paylinkArgs.until_claimable,
      )
      .send({
        authWitnesses: [authwit],
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })
    console.log("   Paylink initialized")

    // ── STEP 8: Mint tokens to paylink's private balance ────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 8: Mint tokens to paylink")
    console.log("=".repeat(60))

    // Register token on wallet PXE so we can check balances
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    // await wallet.pxe.registerContract({
    //   instance: tokenContract.instance as ContractInstanceWithAddress,
    //   artifact: tokenArtifact,
    // })

    // await mintTokensToPrivate(l2Token, relayerBackend as any, paylinkAddress, DEPOSIT_AMOUNT, {
    //   from: adminAccount.getAddress(),
    //   fee: { paymentMethod: adminFeePaymentMethod },
    // })
    // console.log(`   Minted ${DEPOSIT_AMOUNT} to paylink`)

    console.log("\n" + "=".repeat(60))
    console.log("SETUP COMPLETE")
    console.log("=".repeat(60))
  }, 300_000)

  it("burn_private selector is 0xe132c4dd", async () => {
    const selector = await FunctionSelector.fromSignature("burn_private((AztecAddress,u128,Field))")
    console.log("burn_private selector:", selector.toString())
    expect(selector.toString()).toBe("0xe132c4dd")
  })

  it("bridge address is deterministic", async () => {
    // get the bridge from the node
    const bridge = await wallet.node.getContract(AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS))
    expect(bridge).toBeDefined()
    // add to the wallet
    await wallet.registerContract(bridge as ContractInstanceWithAddress, bridgeArtifact)
  })

  it("accepts valid burn authwit from bridge", async () => {
    // check the balance of the paylink
    const balance = await tokenInstance.methods.balance_of_private(paylinkAddress).simulate({
      from: paylinkAddress,
      scopes: [paylinkAddress],
    })
    console.log("balance", balance.toString())
    expect(balance.toString()).toBe(DEPOSIT_AMOUNT.toString())

    // Build the burn call: bridge calls token.burn_private(paylinkAddress, amount, 0)
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, wallet)
    const burnCall = tokenContract.methods.burn_private(paylinkAddress, DEPOSIT_AMOUNT, 0)

    // Compute inner hash (what verify_private_authwit receives as parameter)
    // const innerHash = await computeInnerAuthWitHashFromAction(
    //   AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS),
    //   burnCall,
    // )

    // // Compute outer hash (what the Schnorr signature is over)
    // const chainInfo = await wallet.getChainInfo()
    // const outerHash = await computeAuthWitMessageHash(
    //   { caller: AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS), action: burnCall as any },
    //   chainInfo,
    //     )
    const chainInfo = await wallet.getChainInfo()
    //  TESTING
    const messageHash = await computeAuthWitMessageHash(
      { caller: AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS), action: burnCall as any },
      chainInfo,
    )
    // const messageHash = await computeAuthWitMessageHash(
    //   { caller: AztecAddress.ZERO, action: burnCall },
    //   chainInfo,
    // )
    // const accountsData = await getInitialTestAccountsData()
    // const deployerData = accountsData[2]
    // const secret = deriveMasterIncomingViewingSecretKey(deployerData.secret)

    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

    const l1RecipientEthAddress = EthAddress.random()

    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )

    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, wallet)

    const interaction = paylinkContract.methods.claim(
      l2TokenAddress,
      AztecAddress.ZERO,
      AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS),
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(portalAddress),
    )

    const sim = await interaction.send({
      from: adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)

    // console.log("verify_private_authwit result:", result)
    // expect(result).toBeDefined()
  }, 120_000)

  it("rejects authwit with wrong caller", async () => {
    // Build burn call with a random address as caller instead of bridge
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, wallet)
    const burnCall = tokenContract.methods.burn_private(paylinkAddress, DEPOSIT_AMOUNT, 0)

    // Compute inner hash with wrong caller — this won't match what the contract expects
    const wrongCaller = await AztecAddress.random()
    const innerHash = await computeInnerAuthWitHashFromAction(wrongCaller, burnCall)

    // Compute outer hash with wrong caller and sign it
    const chainInfo = await wallet.getChainInfo()
    const outerHash = await computeAuthWitMessageHash(
      { caller: wrongCaller, action: burnCall },
      chainInfo,
    )

    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(outerHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(outerHash, [...signature.toBuffer()])

    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, wallet)

    // Should fail because inner hash won't match: caller is wrong
    await expect(
      paylinkContract.methods.verify_private_authwit(innerHash).simulate({
        from: adminAccount.getAddress(),
        authWitnesses: [authwit],
      }),
    ).rejects.toThrow()
  }, 120_000)

  it("rejects authwit with wrong amount", async () => {
    // Build burn call with wrong amount — contract stores DEPOSIT_AMOUNT but authwit is for wrongAmount
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, wallet)
    const wrongAmount = DEPOSIT_AMOUNT + 1n
    const burnCall = tokenContract.methods.burn_private(paylinkAddress, wrongAmount, 0)

    // Compute inner hash with correct caller but wrong amount
    const innerHash = await computeInnerAuthWitHashFromAction(
      AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS),
      burnCall,
    )

    // Compute outer hash and sign
    const chainInfo = await wallet.getChainInfo()
    const outerHash = await computeAuthWitMessageHash(
      { caller: AztecAddress.fromString(EXPECTED_BRIDGE_ADDRESS), action: burnCall as any },
      chainInfo,
    )

    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(outerHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(outerHash, [...signature.toBuffer()])

    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, wallet)

    // Should fail because inner hash won't match: amount differs from what's in the note
    await expect(
      paylinkContract.methods.verify_private_authwit(innerHash).simulate({
        from: adminAccount.getAddress(),
        authWitnesses: [authwit],
      }),
    ).rejects.toThrow()
  }, 120_000)
})
