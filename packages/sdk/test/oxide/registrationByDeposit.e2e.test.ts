/**
 * Registration-by-deposit, end to end against a live sandbox + Anvil (registration-fee.md). The
 * durable proof of the whole mechanism — no HTTP servers, no browsers, no passkeys:
 *
 *  1. Derive a REGISTRATION SIPA: a CREATE2 address committing to `keccak256(registrationData)` (the
 *     full `RegistrationRecord`) in its seventh arg, plus the owner's bootstrap-key `consentSig` over
 *     `keccak256(registrationData, chainId, registry)`.
 *  2. Fund it on L1 with the registry's fee token, above `REGISTRATION_MIN + REGISTRATION_FEE`.
 *  3. Act as the relayer: deploy the clone (with `registration`) and sweep through the 7-arg overload
 *     (`encodeRegistrationSweep`), which runs `AccountRegistry.register` then forwards the remainder.
 *  4. Assert register()'s outcomes: the name maps to the owner (`ownerOf`), the `UserRecord`
 *     is written, the fee reached the allowlisted beneficiary, the owner's 4337 account was
 *     deployed (register() step 10), and the swept remainder became a claimable L2 deposit.
 *
 * The registry is deployed with REAL register() args via the harness's `registration` opt (a fresh
 * OxideAccountFactory, a domain owner this test signs NameClaims with, the test token as fee token,
 * non-zero min/fee so the fee transfer is real — `@obsidion/core`'s constants are 0 placeholders).
 * Name RESOLUTION (CCIP `resolve(name)`) is out of scope — it needs a resolver signup; `ownerOf`
 * is the authoritative "registered" read the detection tick itself uses.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { secp256k1 } from "@noble/curves/secp256k1"
import { privateKeyToAccount } from "viem/accounts"
import {
  encodeAbiParameters,
  keccak256,
  parseUnits,
  toBytes,
  getContract,
  type Address,
  type Hex,
} from "viem"
import { foundry } from "viem/chains"
import {
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  buildNameClaimTypedData,
  deployDepositSubsidyManager,
  encodeDeploySIPA,
  getUserRecord,
  predictAccountAddress,
  predictSIPA,
  readNameOf,
  readUserAddress,
} from "@oxide/l1-contracts"
import { L1_RPC_URL } from "@obsidion/core/constants"
import {
  EMPTY_SIGNED_TERMS,
  SipaSelfResolver,
  encodeRegistrationSweep,
  epochDay,
  readDepositFee,
  readDepositMessageKey,
  readSweepEvents,
  type SweepSigStruct,
} from "../../src/index.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import {
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../utils/oxideTokenSandbox.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"

// Non-zero on purpose: `@obsidion/core`'s REGISTRATION_MIN / REGISTRATION_FEE are 0 placeholders
// (per-deployment immutables), so a real fee transfer needs values set here.
const REG_MIN = 10n * 10n ** 18n
const REG_FEE = 1n * 10n ** 18n
const DEPOSIT_AMOUNT = 50n * 10n ** 18n
const NONCE = 7373
const SETUP_TIMEOUT = 900_000

// Fixed keys → a deterministic owner + nameHash. A fresh registry per run keeps `ownerOf` empty,
// so determinism costs nothing.
const BOOTSTRAP_PK = `0x${"11".repeat(32)}` as Hex
const DOMAIN_OWNER_PK = `0x${"22".repeat(32)}` as Hex
const BENEFICIARY_PK = `0x${"33".repeat(32)}` as Hex
const STEALTH_SCALAR = BigInt(`0x${"44".repeat(31)}01`)
const RESOLVER_SCALAR = BigInt(`0x${"55".repeat(31)}01`)
const NAME_HASH = keccak256(toBytes("regbydeposit-e2e"))

/** The `RegistrationRecord` tuple, matching the contract's `abi.decode(registrationData, (RegistrationRecord))`. */
const REGISTRATION_RECORD_ABI = [
  {
    type: "tuple",
    components: [
      { name: "nameHash", type: "bytes32" },
      { name: "owner", type: "address" },
      {
        name: "publicKey",
        type: "tuple",
        components: [
          { name: "x", type: "uint256" },
          { name: "y", type: "uint256" },
        ],
      },
      { name: "l2Address", type: "bytes32" },
      { name: "resolver", type: "address" },
      { name: "rollupVersion", type: "uint256" },
      { name: "beneficiaryId", type: "uint256" },
    ],
  },
] as const

const ERC20_BALANCE_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const

const eqAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

describe("registration by deposit (e2e)", () => {
  let sandbox: OxideTokenSandbox
  let admin: BaseAccount
  let user: ObsidionAccount
  let registry: Address
  let metadataRegistry: Address
  let factory: Address
  let pool: Address
  let feeStore: Address
  let subsidyManager: Address
  let testToken: Address
  let owner: Address
  let feeBeneficiary: Address
  let registrationData: Hex
  let registration: Hex
  let consentSig: Hex
  let domainAuth: SweepSigStruct
  let resolution: Awaited<ReturnType<SipaSelfResolver["resolve"]>>

  beforeAll(async () => {
    const bootstrap = privateKeyToAccount(BOOTSTRAP_PK)
    const domainOwner = privateKeyToAccount(DOMAIN_OWNER_PK)
    feeBeneficiary = privateKeyToAccount(BENEFICIARY_PK).address

    sandbox = await setupOxideTokenSandbox({
      registration: {
        domainOwner: domainOwner.address,
        feeBeneficiary,
        registrationMin: REG_MIN,
        registrationFee: REG_FEE,
      },
    })
    admin = sandbox.accounts[0]!
    const { wallet, oxideStack } = sandbox
    const { publicClient, relayerWallet, l1Deployment } = oxideStack
    registry = l1Deployment.nameRegistry
    metadataRegistry = l1Deployment.accountMetadataRegistry
    factory = l1Deployment.accountFactory!
    pool = l1Deployment.pool
    testToken = l1Deployment.testToken
    const relayerAddress = relayerWallet.account!.address

    // The L2 account the deposit lands to (record.l2Address) — the plain-broadcast test's `user`.
    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    user = await wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(signingKey),
    )

    // The fee store + subsidy manager the sweep pays the relayer + subsidy from (as the plain test).
    const extendedClient = createExtendedL1Client(
      [L1_RPC_URL.LOCAL],
      OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
      foundry,
    )
    // Bound to the harness's Pool and baked into its blessed implementations.
    feeStore = l1Deployment.depositFeeStore
    const priceFeed = (
      await deployL1Contract(extendedClient, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
        8,
        3000_00000000n,
      ])
    ).address
    subsidyManager = (
      await deployDepositSubsidyManager(
        extendedClient,
        EthAddress.fromString(relayerAddress),
        EthAddress.fromString(l1Deployment.tokenPortal),
        priceFeed,
        EthAddress.fromString(l1Deployment.sipaFactory),
      )
    ).toString() as Address

    // The owner is the L1 4337 account the consent key's factory account predicts (register() checks
    // `FACTORY.predictAccountAddress(recover(consentSig)) == owner` and deploys it at step 10).
    owner = await predictAccountAddress(publicClient, factory, bootstrap.address)

    // Stealth key: its pubkey is the record's routing key, its scalar resolves the SIPA recipient.
    const stealthPoint = secp256k1.ProjectivePoint.BASE.multiply(STEALTH_SCALAR).toAffine()
    const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(RESOLVER_SCALAR).toAffine()
    const selfResolver = new SipaSelfResolver(STEALTH_SCALAR, {
      x: resolverPoint.x,
      y: resolverPoint.y,
    })
    const day = epochDay(await getChainTimestamp(sandbox.node))
    resolution = await selfResolver.resolve(user.getAddress(), day, NONCE)

    // The full record register() writes; `resolver` is stored but unused here (no CCIP assertion).
    const record = {
      nameHash: NAME_HASH,
      owner,
      publicKey: { x: stealthPoint.x, y: stealthPoint.y },
      l2Address: user.getAddress().toString() as Hex,
      resolver: domainOwner.address,
      rollupVersion: sandbox.rollupVersion,
      beneficiaryId: 0n,
    }
    registrationData = encodeAbiParameters(REGISTRATION_RECORD_ABI, [record])
    registration = keccak256(registrationData)

    const chainId = await publicClient.getChainId()
    // consentSig: a RAW ECDSA (no EIP-191/712 prefix) over the consent digest, by the owner's bootstrap key.
    const consentDigest = keccak256(
      encodeAbiParameters(
        [{ type: "bytes" }, { type: "uint256" }, { type: "address" }],
        [registrationData, BigInt(chainId), registry],
      ),
    )
    consentSig = await bootstrap.sign({ hash: consentDigest })

    // domainAuth: the domain owner's EIP-712 NameClaim over (nameHash, owner, nonce, deadline).
    const deadline = 9_999_999_999n
    const claimSig = await domainOwner.signTypedData(
      buildNameClaimTypedData({
        chainId,
        nameRegistry: registry,
        nameHash: NAME_HASH,
        userAddress: owner,
        nonce: 1n,
        deadline,
      }),
    )
    domainAuth = { nonce: 1n, deadline, signature: claimSig }
  }, SETUP_TIMEOUT)

  it(
    "funds a registration SIPA, sweeps it, and register() writes the name + pays the fee + deploys the owner",
    async () => {
      const { publicClient, relayerWallet } = sandbox.oxideStack
      const relayerAddress = relayerWallet.account!.address
      const token = getContract({
        address: testToken,
        abi: ERC20_BALANCE_ABI,
        client: publicClient,
      })

      // Predict + fund the registration SIPA (nonzero `registration`, one-shot so not resweepable).
      const sipa = await predictSIPA(
        publicClient,
        registry,
        resolution.recipientHash.toString() as Hex,
        resolution.recoveryAddress.toString() as Address,
        sandbox.rollupVersion,
        pool,
        feeStore,
        false,
        registration,
      )
      await mintTestTokens(relayerWallet, publicClient, testToken, sipa, DEPOSIT_AMOUNT)

      // Relayer: deploy the clone (carrying `registration`), then sweep through the 7-arg overload.
      const deployHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: registry,
        data: encodeDeploySIPA({
          recipientCommitment: resolution.recipientHash.toString() as Hex,
          recoveryAddress: resolution.recoveryAddress.toString() as Address,
          rollupVersion: sandbox.rollupVersion,
          depositPool: pool,
          depositFeeStore: feeStore,
          resweepable: false,
          registration,
        }),
      })
      expect((await publicClient.waitForTransactionReceipt({ hash: deployHash })).status).toBe(
        "success",
      )
      expect(await publicClient.getCode({ address: sipa })).toBeTruthy()

      const beneficiaryBefore = await token.read.balanceOf([feeBeneficiary])
      // The owner's 4337 account does not exist until register() step 10 deploys it.
      expect(await publicClient.getCode({ address: owner })).toBeFalsy()

      const sweepHash = await relayerWallet.sendTransaction({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        to: sipa,
        data: encodeRegistrationSweep({
          token: testToken,
          relayer: relayerAddress,
          subsidyManager,
          registrationData,
          consentSig,
          domainAuth,
          signedTerms: EMPTY_SIGNED_TERMS,
        }),
      })
      const sweepReceipt = await publicClient.waitForTransactionReceipt({ hash: sweepHash })
      expect(sweepReceipt.status).toBe("success")

      // 1. The name now maps to the owner — the authoritative "registered" read.
      expect(eqAddr(await readUserAddress(publicClient, registry, NAME_HASH), owner)).toBe(true)
      // 2. The name and the metadata record were both written.
      expect((await readNameOf(publicClient, registry, owner)).toLowerCase()).toBe(
        NAME_HASH.toLowerCase(),
      )
      const written = await getUserRecord(publicClient, metadataRegistry, owner)
      expect(eqAddr(written.l2Address, user.getAddress().toString())).toBe(true)
      // 3. The fee reached the allowlisted beneficiary (id 0), no more, no less.
      expect((await token.read.balanceOf([feeBeneficiary])) - beneficiaryBefore).toBe(REG_FEE)
      // 4. The owner's ERC-4337 account was deployed for its later account ops (register() step 10).
      expect(await publicClient.getCode({ address: owner })).toBeTruthy()

      // 5. The remainder bridged: the sweep's `relayedDeposit` forwarded balance − fee − depositFee.
      const sweeps = await readSweepEvents(publicClient, sipa)
      expect(sweeps).toHaveLength(1)
      const depositFee = await readDepositFee(publicClient, feeStore, testToken)
      expect(sweeps[0]!.amount).toBe(DEPOSIT_AMOUNT - REG_FEE - depositFee)

      // 6. That bridged remainder is a claimable L2 deposit for the owner's account.
      const messageKey = await readDepositMessageKey(
        publicClient,
        sandbox.oxideStack.l1Deployment.tokenPortal,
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
      expect((await sandbox.tokenService.getBalance(user)) - balanceBefore).toBe(sweeps[0]!.amount)
    },
    TIMEOUT,
  )
})
