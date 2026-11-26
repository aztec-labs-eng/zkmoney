/**
 * Registration by deposit on real contracts: the wallet's registration session derives the SIPA, signs the consent and
 * the one-passkey install, and its self-sweep runs the registration SIPA. The sweep deploys the owner's account,
 * installs exactly that passkey, claims the name, and pays the fee to the forwarding table's beneficiary. Only the
 * claim server is a stand-in: it signs the NameClaim with the domain owner's key, as the account-service does.
 *
 * Runs on an in-process light node and L1:
 *   pnpm --dir packages/front-core exec vitest run -c vitest.e2e.light.config.ts test/e2e/registrationSweep.e2e.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { p256 } from "@noble/curves/p256"
import {
  CANONICAL_ENTRY_POINT_V08,
  REGISTRATION_SWEEP_FEE,
  encodeDeploySIPA,
  getAuthKeys,
  readUserAddress,
  signDomainAuth,
} from "@oxide/l1-contracts"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  toHex,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { L1_RPC_URL, SANDBOX_URL } from "../../../sdk/test/utils/constants.js"
import {
  aztecL1WiringFromNodeInfo,
  deploySandboxOxidePortalStack,
  mintTestTokens,
  type DeploymentResultWithNitro,
} from "../../../sdk/test/utils/tee/oxidePortalHarness.js"
import { deployCanonicalEntryPoint } from "../../../sdk/src/sandbox/entryPoint.js"
import { composeWireNameHash } from "../../src/core/services/wireDomain"
import { createRegistrations } from "../../src/engine/registration/registrations"
import { createSipaDeposits } from "../../src/engine/deposits/sipaDeposits"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { createTurn } from "../../src/engine/store/turns"
import {
  startOxideRegistrationSession,
  type OxideRegistrationEnv,
} from "../../src/oxide/oxideRegistration"
import {
  createOxideL1Reader,
  createRegistrationSipaDeriver,
} from "../../src/oxide/oxideRegistrationDeps"
import { buildRegistrationSelfSweepCall } from "../../src/oxide/oxideRegistrationSweep"
import { deriveBootstrapKey } from "../../src/oxide/oxideAccountKeys"
import { credentialIdToMetadata } from "../../src/oxide/oxideWebAuthn"

const ONE_ETH = 10n ** 18n
const REGISTRATION_FEE = 2n * ONE_ETH
const REGISTRATION_MIN = 3n * ONE_ETH
/** What the payer sends: the fee on top of the schedule's minimum, which bridges to the owner. */
const DEPOSIT = REGISTRATION_MIN + REGISTRATION_FEE
const FEE_BENEFICIARY = privateKeyToAccount(generatePrivateKey()).address
const CREDENTIAL_ID = "cmVnaXN0cmF0aW9uLXN3ZWVwLWUyZQ"

let publicClient: PublicClient
let relayerWallet: WalletClient
let relayer: Address
let domainOwner: ReturnType<typeof privateKeyToAccount>
let l1: DeploymentResultWithNitro
let env: OxideRegistrationEnv
let tuple: OxideEnvTuple

const rpc = (method: string, params: unknown[] = []) =>
  publicClient.request({ method, params } as never) as Promise<unknown>

const balanceOf = (holder: Address) =>
  publicClient.readContract({
    address: l1.testToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [holder],
  })

beforeAll(async () => {
  const nodeInfo = await createAztecNodeClient(SANDBOX_URL).getNodeInfo()
  const wiring = aztecL1WiringFromNodeInfo(nodeInfo)
  publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const relayerPrivateKey = generatePrivateKey()
  relayer = privateKeyToAccount(relayerPrivateKey).address
  domainOwner = privateKeyToAccount(generatePrivateKey())
  await rpc("anvil_setBalance", [relayer, toHex(1000n * ONE_ETH)])
  relayerWallet = createWalletClient({
    account: privateKeyToAccount(relayerPrivateKey),
    chain: foundry,
    transport: http(L1_RPC_URL),
  })
  await deployCanonicalEntryPoint(relayerWallet, publicClient)
  const teeSigner = LocalTeeSigner.random({
    l1Portal: EthAddress.ZERO,
    l2Token: AztecAddress.ZERO,
    teeRegistry: EthAddress.ZERO,
  })
  const l1Block = await publicClient.getBlock()
  l1 = await deploySandboxOxidePortalStack(
    relayerWallet,
    publicClient,
    wiring,
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey: teeSigner.encryptionPublicKey,
    },
    {
      relayerPrivateKey,
      l1Chain: foundry,
      l1RpcUrl: L1_RPC_URL,
      l1ChainTimestampMillis:
        Math.max(Number(l1Block.timestamp), Math.ceil(Date.now() / 1000)) * 1000,
      registration: {
        domainOwner: domainOwner.address,
        feeBeneficiary: FEE_BENEFICIARY,
        registrationMin: REGISTRATION_MIN,
        registrationFee: REGISTRATION_FEE,
      },
      // No PXE here: the portal binds to an L2 token address nothing publishes.
      publishL2Token: () => AztecAddress.random(),
    },
  )
  env = {
    registry: l1.nameRegistry,
    factory: l1.accountFactory!,
    ensDomain: "registration.eth",
    resolverOperator: domainOwner.address,
    rollupVersion: wiring.rollupVersion,
    l1ChainId: foundry.id,
    feeToken: l1.testToken,
    namePortalRecipient: zeroHash,
    entryPoint: CANONICAL_ENTRY_POINT_V08,
  }
  tuple = {
    registrationSIPAFactory: l1.registrationSIPAFactory,
    forwardingTable: l1.forwardingTable,
    sipaRecoveryProtocol: "account",
  } as OxideEnvTuple
}, 600_000)

describe("registration by deposit through the registration SIPA", () => {
  it("installs the one device passkey, claims the name, and pays the fee to the table's beneficiary", async () => {
    const masterSecret = Fr.random()
    const tag = `sweep${Date.now()}`
    const point = p256.getPublicKey(p256.utils.randomPrivateKey(), false)
    const r1Key = { qx: toHex(point.slice(1, 33)), qy: toHex(point.slice(33, 65)) }
    const db = openDatabase(memoryBackend())
    const deposits = createSipaDeposits({ db, account: true, now: () => Date.now() })
    const registrations = createRegistrations({
      db,
      legacy: db,
      deposits,
      account: true,
      now: () => Date.now(),
    })
    const result = await startOxideRegistrationSession({
      tag,
      env,
      masterSecret,
      l2Address: (await AztecAddress.random()).toString() as Hex,
      accountService: {
        signDomain: async ({ nameHash, userAddress }) => {
          const deadline = BigInt(Math.floor(Date.now() / 1000) + 3_600)
          const auth = await signDomainAuth(domainOwner, {
            chainId: BigInt(foundry.id),
            nameRegistry: l1.nameRegistry,
            nameHash,
            userAddress,
            nonce: Fr.random().toBigInt(),
            deadline,
          })
          return {
            signature: auth.signature,
            nonce: auth.nonce.toString(),
            deadline: deadline.toString(),
            hold: { deadline: deadline.toString() },
          }
        },
      },
      scheduleFee: async () => REGISTRATION_FEE,
      r1Key,
      credentialId: CREDENTIAL_ID,
      l1: createOxideL1Reader(publicClient),
      deriveRegistrationSipa: createRegistrationSipaDeriver({ publicClient, env, tuple }),
      registrations,
      turn: createTurn(),
    })
    if (result.status !== "awaiting_deposit") throw new Error(`session ended ${result.status}`)
    const { payload, sipaAddress, oxideAccount: owner } = result
    expect(payload.r1Install.keys).toEqual([
      { key: r1Key, metadata: credentialIdToMetadata(CREDENTIAL_ID) },
    ])
    expect(owner.toLowerCase()).toBe(
      (
        await createOxideL1Reader(publicClient).predictAccountAddress(
          env.factory,
          deriveBootstrapKey(masterSecret).address,
        )
      ).toLowerCase(),
    )

    await mintTestTokens(relayerWallet, publicClient, l1.testToken, sipaAddress, DEPOSIT)
    const send = async (to: Address, data: Hex) => {
      const hash = await relayerWallet.sendTransaction({
        to,
        data,
        account: relayerWallet.account!,
        chain: foundry,
      })
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      expect(receipt.status).toBe("success")
    }
    await send(l1.registrationSIPAFactory, encodeDeploySIPA(payload.sipaArgs))
    const [beneficiaryBefore, relayerBefore] = await Promise.all([
      balanceOf(FEE_BENEFICIARY),
      balanceOf(relayer),
    ])
    const sweep = buildRegistrationSelfSweepCall(payload, {
      deployed: true,
      relayer,
      manifest: { sipaFactory: l1.registrationSIPAFactory, token: l1.testToken },
    })
    await send(sweep.to, sweep.data)

    expect(await getAuthKeys(publicClient, owner)).toEqual([
      { key: r1Key, metadata: credentialIdToMetadata(CREDENTIAL_ID) },
    ])
    const nameHash = composeWireNameHash(tag, env.ensDomain)
    expect((await readUserAddress(publicClient, l1.nameRegistry, nameHash)).toLowerCase()).toBe(
      owner.toLowerCase(),
    )
    expect((await balanceOf(FEE_BENEFICIARY)) - beneficiaryBefore).toBe(
      REGISTRATION_FEE - REGISTRATION_SWEEP_FEE,
    )
    expect((await balanceOf(relayer)) - relayerBefore).toBe(REGISTRATION_SWEEP_FEE)
    expect(await balanceOf(sipaAddress)).toBe(0n)
  })
})
