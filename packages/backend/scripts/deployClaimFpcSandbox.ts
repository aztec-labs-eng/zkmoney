/**
 * Deploy ClaimFPC to the local sandbox with REAL constants from the deployed oxide stack —
 * the Registry's EIP-712 domain, the OxideAccountFactory CREATE2 parameters, and the
 * account-service domain-owner pubkey — then bridge fee juice into it and record the address
 * under `claimFpc` in deployed-contracts.json (served by address-registry).
 *
 * Whitelist (deploy-time immutable): assertedToken transfer + publish_da (ByAddress),
 * PaylinkDirect.deposit + claim (ByClass — claim takes an explicit recipient so the sponsored
 * payout goes to the claimant, not the FPC), and the alpha account class's no-payload setup
 * constructor + authorize_intents (ByClass)
 *
 * Idempotent: skips deploy when the recorded instance is live on the current chain, and skips
 * funding when the FPC already holds fee juice. CLAIM_FPC_FORCE=1 redeploys regardless — needed
 * whenever a whitelisted class/selector changes, since the whitelist is deploy-time immutable.
 */
import { readFileSync, writeFileSync } from "fs"
import { resolve } from "path"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionSelector, loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { computeArtifactHash, getContractClassFromArtifact } from "@aztec/stdlib/contract"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createLogger } from "@aztec/foundation/log"
import { createPublicClient, domainSeparator, http, toBytes, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { ClaimFPCContract } from "@obsidion/contracts"
import {
  KIND_BY_ADDRESS,
  KIND_BY_CLASS,
  bytes32ToFieldPair,
  makeClaimFpcConfig,
  sendEmptyTxs,
} from "@obsidion/sdk"
import { ANVIL_TEST_MNEMONIC, L1_CHAIN_ID } from "@obsidion/core/constants"
import { FeeJuiceBridgeHandler } from "../fees/src/FeeJuiceBridgeHandler.js"
import { createAztecDeploymentWallet } from "./deploySandboxOxide.js"

const HERE = resolve(new URL(".", import.meta.url).pathname)
const BACKEND = resolve(HERE, "..")
const CONTRACT_TARGETS = resolve(BACKEND, "../contracts/src/artifacts/target")
const REGISTRY_JSON = resolve(BACKEND, "address-registry/deployed-contracts.json")
const MANIFEST_JSON = resolve(BACKEND, "address-registry/sandbox.json")
const ACCOUNT_SERVICE_ENV = resolve(BACKEND, "account-service/.env.sandbox")

const VERSION = process.env.OXIDE_SANDBOX_VERSION_OBSIDION || "0.0.2"
const NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const MAX_FEE = 10n ** 21n
const DEFAULT_USES = 10
const MAX_DAILY_TX = 20
const DRIVE_TIMEOUT_MS = 2 * 60 * 1000

function loadArtifact(rel: string): ContractArtifact {
  const json = JSON.parse(readFileSync(resolve(CONTRACT_TARGETS, rel), "utf8"))
  return loadContractArtifact(json as NoirCompiledContract)
}

async function selectorField(artifact: ContractArtifact, name: string): Promise<Fr> {
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`artifact has no function "${name}"`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}

function envSandboxValue(key: string): Hex {
  const line = readFileSync(ACCOUNT_SERVICE_ENV, "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${key}=`))
  if (!line)
    throw new Error(`${key} not found in ${ACCOUNT_SERVICE_ENV} — run oxide:sandbox:deploy first`)
  return line
    .slice(key.length + 1)
    .trim()
    .replace(/^"|"$/g, "") as Hex
}

async function main(): Promise<void> {
  const manifest = JSON.parse(readFileSync(MANIFEST_JSON, "utf8"))
  const registryAddr = manifest.shared.registry as Hex
  const factoryAddr = manifest.shared.accountFactory as Hex
  const chainId = Number(manifest.shared.chainId)

  const registryFile = JSON.parse(readFileSync(REGISTRY_JSON, "utf8"))
  const tokenSandbox = registryFile[VERSION]?.assertedToken?.address?.sandbox
  if (!tokenSandbox)
    throw new Error(`assertedToken has no sandbox address for ${VERSION} — run run:deploy first`)

  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(NODE_URL)
  try {
    // Idempotency: recorded + live on this chain → only top up funding if drained.
    const recorded = registryFile[VERSION]?.claimFpc?.address?.sandbox
    let fpcAddress: AztecAddress | undefined
    const force = process.env.CLAIM_FPC_FORCE === "1"
    if (!force && recorded && (await wallet.node.getContract(AztecAddress.fromString(recorded)))) {
      console.log(`ClaimFPC already live at ${recorded}`)
      fpcAddress = AztecAddress.fromString(recorded)
    }

    if (!fpcAddress) {
      // Real L1 constants: the factory's clone implementation and the Registry EIP-712 domain
      // (Registry.sol: EIP712("Oxide Registry", "1")).
      const l1 = createPublicClient({ transport: http(L1_RPC_URL) })
      const implementation = (await l1.readContract({
        address: factoryAddr,
        abi: [
          {
            name: "implementation",
            type: "function",
            stateMutability: "view",
            inputs: [],
            outputs: [{ type: "address" }],
          },
        ],
        functionName: "implementation",
      })) as Hex
      const separator = toBytes(
        domainSeparator({
          domain: {
            name: "Oxide Registry",
            version: "1",
            chainId,
            verifyingContract: registryAddr,
          },
        }),
      )
      const domainOwner = privateKeyToAccount(
        envSandboxValue("OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY"),
      )
      const ownerPub = toBytes(domainOwner.publicKey) // 0x04 || x || y
      const [xHi, xLo] = bytes32ToFieldPair(ownerPub.slice(1, 33))
      const [yHi, yLo] = bytes32ToFieldPair(ownerPub.slice(33, 65))
      const [sepHi, sepLo] = bytes32ToFieldPair(separator)

      const fpcArtifact = loadArtifact("claim_fpc/claim_fpc-ClaimFPC.json")
      const accountArtifact = loadArtifact(
        "alpha_account/obsidion_alpha_account-ObsidionAccountAlpha.json",
      )
      // The deployed token is the oxide token build (what ContractService serves
      // for `assertedToken`) — asserted_token_contract-*.json is an older shape.
      const tokenArtifact = loadArtifact(
        "oxide_token_contract/oxide_token_contract-OxideToken.json",
      )
      const paylinkArtifact = loadArtifact("paylink_direct/paylink_direct-PaylinkDirect.json")
      const accountClassId = (await getContractClassFromArtifact(accountArtifact)).id
      const paylinkClassId = (await getContractClassFromArtifact(paylinkArtifact)).id
      const tokenField = AztecAddress.fromString(tokenSandbox).toField()

      const config = makeClaimFpcConfig({
        domain_owner_pub_key_x_hi: xHi,
        domain_owner_pub_key_x_lo: xLo,
        domain_owner_pub_key_y_hi: yHi,
        domain_owner_pub_key_y_lo: yLo,
        registry_domain_separator_hi: sepHi,
        registry_domain_separator_lo: sepLo,
        factory_address: new Fr(BigInt(factoryAddr)),
        implementation_address: new Fr(BigInt(implementation)),
        default_uses: DEFAULT_USES,
        max_daily_tx: MAX_DAILY_TX,
        // SIPA self-broadcast disabled on this deployment (zero config).
        sipa_broadcaster: AztecAddress.ZERO,
        sipa_resolver_pub_key_x_lo: Fr.ZERO,
        sipa_resolver_pub_key_x_hi: Fr.ZERO,
        sipa_resolver_pub_key_y_lo: Fr.ZERO,
        sipa_resolver_pub_key_y_hi: Fr.ZERO,
        sipa_vkey_hash: Fr.ZERO,
        max_daily_broadcasts: 0,
        sipa_broadcast_max_fee: 0n,
        entries: [
          {
            kind: KIND_BY_ADDRESS,
            target: tokenField,
            selector: await selectorField(tokenArtifact, "transfer_private_to_private"),
            max_fee: MAX_FEE,
          },
          {
            kind: KIND_BY_ADDRESS,
            target: tokenField,
            selector: await selectorField(tokenArtifact, "publish_da"),
            max_fee: MAX_FEE,
          },
          {
            kind: KIND_BY_ADDRESS,
            target: tokenField,
            selector: await selectorField(tokenArtifact, "reset_randomness_index"),
            max_fee: MAX_FEE,
          },
          {
            kind: KIND_BY_CLASS,
            target: paylinkClassId,
            selector: await selectorField(paylinkArtifact, "deposit"),
            max_fee: MAX_FEE,
          },
          {
            kind: KIND_BY_CLASS,
            target: paylinkClassId,
            selector: await selectorField(paylinkArtifact, "claim"),
            max_fee: MAX_FEE,
          },
          {
            kind: KIND_BY_CLASS,
            target: accountClassId,
            selector: await selectorField(accountArtifact, "entrypoint_setup_intents_only"),
            max_fee: MAX_FEE,
          },
          {
            kind: KIND_BY_CLASS,
            target: accountClassId,
            selector: await selectorField(accountArtifact, "authorize_intents"),
            max_fee: MAX_FEE,
          },
        ],
      })

      console.log(
        `Deploying ClaimFPC (registry ${registryAddr}, factory ${factoryAddr}, impl ${implementation})...`,
      )
      const deployed = await ClaimFPCContract.deploy(
        wallet as never,
        fpcArtifact,
        config as never,
      ).send({
        from: from.getAddress(),
        fee: { paymentMethod },
      } as never)
      fpcAddress = deployed.contract.address
      console.log(`ClaimFPC deployed at ${fpcAddress.toString()}`)

      const artifactHash = (await computeArtifactHash(fpcArtifact)).toString()
      registryFile[VERSION] ??= {}
      registryFile[VERSION].claimFpc = {
        address: {
          ...(registryFile[VERSION].claimFpc?.address ?? { testnet: "", mainnet: "" }),
          sandbox: fpcAddress.toString(),
        },
        artifactHash,
      }
      writeFileSync(REGISTRY_JSON, JSON.stringify(registryFile, null, 2) + "\n")
      console.log(`Recorded claimFpc in ${REGISTRY_JSON}`)
    }

    // Fee juice (same rail as fundSandboxSponsorFpc: bridge, drive blocks, claim).
    const feeJuiceAddress = (await wallet.node.getProtocolContractAddresses()).feeJuice
    const feeJuice = FeeJuiceContract.at(feeJuiceAddress, wallet as never)
    const { result: existing } = await feeJuice.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: fpcAddress } as never)
    if (BigInt(existing) > 0n) {
      console.log(`ClaimFPC already funded (balance ${existing})`)
      return
    }

    const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
      ANVIL_TEST_MNEMONIC,
      0,
      L1_RPC_URL,
      L1_CHAIN_ID.LOCAL,
    )
    const portalManager = await L1FeeJuicePortalManager.new(
      wallet.node as never,
      l1Client,
      createLogger("deployClaimFpcSandbox"),
    )
    console.log("Bridging fee juice into ClaimFPC...")
    const claim = await portalManager.bridgeTokensPublic(fpcAddress, undefined, true)
    const messageHash = Fr.fromHexString(claim.messageHash)
    const deadline = Date.now() + DRIVE_TIMEOUT_MS
    let ready = false
    while (Date.now() < deadline) {
      if (await isL1ToL2MessageReady(wallet.node as never, messageHash)) {
        ready = true
        break
      }
      await sendEmptyTxs(wallet as never, from as never, 2, paymentMethod as never)
    }
    if (!ready) throw new Error(`bridge message not consumable after ${DRIVE_TIMEOUT_MS / 1000}s`)
    await feeJuice.methods
      .claim(fpcAddress, claim.claimAmount, claim.claimSecret, claim.messageLeafIndex)
      .send({ from: from.getAddress(), fee: { paymentMethod } } as never)
    const { result: balance } = await feeJuice.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: fpcAddress } as never)
    console.log(`Done. ClaimFPC L2 balance: ${balance}`)
  } finally {
    await wallet.stop()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
