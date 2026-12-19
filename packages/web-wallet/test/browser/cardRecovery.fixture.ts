import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { AccountManager } from "@aztec-labs/aztec.js/wallet"
import { Ecdsa, EcdsaSignature } from "@aztec-labs/foundation/crypto/ecdsa"
import { ObsidionWallet, type OxideTokenImmutables } from "@obsidion/sdk"
import {
  derivePasskeyTestSigner,
  PasskeyTestAccountContract,
  storePasskeyInPxe,
} from "@oxide/deploy-lib/passkey_test_account/index.js"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import {
  SerializableContractInstancePreimage,
  getContractClassFromArtifact,
} from "@aztec-labs/stdlib/contract"
import { contractArtifactFromBuffer } from "@aztec-labs/stdlib/abi"
import { createPublicClient, http } from "viem"
import {
  verifyCardTransactionFinality,
  restoreCardVault,
  type CardFinalizedControlInput,
} from "@obsidion/sdk/card"
import { createEphemeralPxeStore, openWalletDatabase } from "@obsidion/front-core/opfs"
import { readCardRecoveryControl } from "../../src/platform/cardRecoveryWallet"
import { cardRecoveryBrowserSigner, type CardRecoverySignerMetadata } from "./cardRecovery.signer"
import { openCardRecoveryFlow } from "./cardRecovery.flow"
import type { RecoveryGatewayPacket } from "./cardRecovery.packet"

// This entry is built only by the live-chain browser fixture. Its inputs are synthetic fixture material.
function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode)
  if (!value || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  if (typeof record.fixtureType === "string" && typeof record.value === "string") {
    switch (record.fixtureType) {
      case "Fr":
        return Fr.fromString(record.value)
      case "AztecAddress":
        return AztecAddress.fromStringUnsafe(record.value)
      case "EthAddress":
        return EthAddress.fromString(record.value)
      case "bigint":
        return BigInt(record.value)
      case "bytes":
        return Buffer.from(record.value, "base64")
      default:
        throw new Error("Unknown browser fixture value")
    }
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, decode(item)]))
}

function encode(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString()
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64")
  if (value instanceof Fr || value instanceof AztecAddress || value instanceof EthAddress)
    return value.toString()
  if (Array.isArray(value)) return value.map(encode)
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]))
  return value
}

interface FixtureFundedAccount {
  secret: Fr
  salt: Fr
  address: AztecAddress
  classId: Fr
  passkeySet: Fr[]
  instancePreimage: Uint8Array
}
interface FixtureSendInputs {
  signer?: CardRecoverySignerMetadata
  tokenImmutables?: OxideTokenImmutables
}

async function configure(raw: unknown) {
  const decoded = decode(raw) as Omit<CardFinalizedControlInput, "contracts"> &
    FixtureSendInputs & {
      artifacts: Uint8Array[]
      fundedAccount?: FixtureFundedAccount
    }
  const artifacts = new Map<string, ReturnType<typeof contractArtifactFromBuffer>>(
    await Promise.all(
      decoded.artifacts.map(async (rawArtifact) => {
        const artifact = contractArtifactFromBuffer(Buffer.from(rawArtifact))
        return [(await getContractClassFromArtifact(artifact)).id.toString(), artifact] as const
      }),
    ),
  )
  const input: CardFinalizedControlInput = {
    descriptor: decoded.descriptor,
    profile: decoded.profile,
    finality: {
      ...decoded.finality,
      node: createAztecNodeClient(new URL("/rpc/node", location.origin).href),
      l1: createPublicClient({ transport: http(new URL("/rpc/l1", location.origin).href) }),
    },
    contracts: {
      async getArtifactForClass(classId) {
        const artifact = artifacts.get(classId)
        if (!artifact) throw new Error("Browser fixture artifact unavailable")
        return artifact
      },
    },
  }
  return {
    input,
    fundedAccount: decoded.fundedAccount,
    sendInputs: { signer: decoded.signer, tokenImmutables: decoded.tokenImmutables },
  }
}

let input: CardFinalizedControlInput | undefined
let fundedAccount: FixtureFundedAccount | undefined
let sendWallet: ObsidionWallet | undefined
let sendInputs: FixtureSendInputs = {}
let recoveryFlow: Awaited<ReturnType<typeof openCardRecoveryFlow>> | undefined

function configuredSigner() {
  if (!sendInputs.signer) throw new Error("Fixture signer is unavailable")
  return cardRecoveryBrowserSigner(sendInputs.signer, (request) =>
    (
      globalThis as unknown as {
        __cardRecoverySignTokenOperation(request: string): Promise<string>
      }
    ).__cardRecoverySignTokenOperation(request),
  )
}

async function adoptFundedAccount() {
  if (!input || !fundedAccount || sendWallet) throw new Error("Fixture send wallet is not ready")
  const configured = input
  const funded = fundedAccount
  const store = await createEphemeralPxeStore()
  let wallet: ObsidionWallet | undefined
  try {
    wallet = await ObsidionWallet.create(
      configured.finality.node,
      { proverEnabled: true },
      { store, loggers: {} },
      {
        networkId: configured.finality.rollupAddress,
        chainInfo: {
          l1ChainId: configured.finality.l1ChainId,
          rollupVersion: configured.finality.protocolVersion.toNumber(),
        },
        tokenImmutables: sendInputs.tokenImmutables
          ? async (token) => {
              if (!token.equals(configured.descriptor.config.program.token))
                throw new Error("Fixture token configuration mismatch")
              return sendInputs.tokenImmutables!
            }
          : undefined,
      },
    )
    const signer = derivePasskeyTestSigner(funded.secret)
    const contract = new PasskeyTestAccountContract(signer, funded.passkeySet)
    const manager = await AccountManager.create(wallet, funded.secret, contract, {
      salt: funded.salt,
    })
    const instance = await manager.getInstance()
    const artifact = await contract.getContractArtifact()
    if (
      !manager.address.equals(funded.address) ||
      !instance.originalContractClassId.equals(funded.classId) ||
      !(await getContractClassFromArtifact(artifact)).id.equals(funded.classId) ||
      !new SerializableContractInstancePreimage(instance)
        .toBuffer()
        .equals(Buffer.from(funded.instancePreimage))
    )
      throw new Error("Fixture funded account commitment mismatch")
    await wallet.registerContract(instance, artifact, manager.getSecretKey())
    const account = await manager.getAccount()
    wallet.accounts.set(manager.address.toString(), account)
    // This selects the existing kernelless simulation override. Real proving uses the actual account below.
    wallet.accountTypes.set(manager.address.toString(), "ecdsasecp256r1")
    await storePasskeyInPxe(wallet, manager.address, signer, funded.passkeySet)
    const challenge = new Fr(0x43415244)
    const authorization = { consumer: manager.address, innerHash: challenge }
    const chain = await wallet.getChainInfo()
    const witness = await account.createAuthWit(authorization, chain)
    if (!witness.requestHash.equals(await computeAuthWitMessageHash(authorization, chain)))
      throw new Error("Fixture account authorization has the wrong chain binding")
    const bytes = Buffer.from(witness.witness.map((field) => field.toNumber()))
    if (
      bytes.length !== 64 ||
      !(await new Ecdsa("secp256r1").verifySignature(
        witness.requestHash.toBuffer(),
        Buffer.concat([signer.publicKey.x, signer.publicKey.y]),
        new EcdsaSignature(bytes.subarray(0, 32), bytes.subarray(32), Buffer.alloc(1)),
      ))
    )
      throw new Error("Fixture real account authorization failed")
    await restoreCardVault(
      wallet,
      configured.contracts,
      configured.finality.node,
      configured.descriptor,
    )
    sendWallet = wallet
    return {
      address: manager.address.toString(),
      classId: funded.classId.toString(),
      authVerified: true,
    }
  } catch (error) {
    if (wallet) await wallet.pxe.stop()
    else await store.close()
    throw error
  }
}
let active: { controller: AbortController; result: Promise<unknown> } | undefined
const fixture = {
  adoptFundedAccount,
  async closeSendWallet() {
    try {
      try {
        await recoveryFlow?.close()
      } finally {
        recoveryFlow = undefined
        await sendWallet?.pxe.stop()
      }
    } finally {
      sendWallet = undefined
    }
  },
  async checkMemoryStore() {
    const store = await createEphemeralPxeStore()
    try {
      const map = store.openMap<string, string>("card-recovery-fixture")
      const before = (await map.getAsync("probe")) ?? null
      await map.set("probe", "sqlite-memory")
      return { before, value: await map.getAsync("probe") }
    } finally {
      await store.close()
    }
  },
  async checkDurableStore(value?: string) {
    const backend = await openWalletDatabase("card-recovery-fixture-probe", true)
    try {
      const before = (await backend.get("fixture/probe")) ?? null
      if (value !== undefined) await backend.apply([["fixture/probe", value]])
      return { before, value: (await backend.get("fixture/probe")) ?? null }
    } finally {
      await backend.close()
    }
  },
  async configure(raw: unknown) {
    if (active) throw new Error("Browser recovery is still active")
    if (sendWallet) throw new Error("Fixture send wallet is still open")
    const configured = await configure(raw)
    input = configured.input
    fundedAccount = configured.fundedAccount
    sendInputs = configured.sendInputs
  },
  async checkSigner() {
    return configuredSigner().teeRegistry.toString()
  },
  async openCommand(raw: unknown) {
    if (!input || !sendWallet || recoveryFlow) throw new Error("Fixture command is not ready")
    const recovered = decode(raw) as {
      packet: RecoveryGatewayPacket
      expectedW: Uint8Array
      externalAttempt?: { txHash: string; expiresAtMs: number }
    }
    recoveryFlow = await openCardRecoveryFlow({
      ...recovered,
      context: input,
      wallet: sendWallet,
      signer: configuredSigner(),
    })
    return encode(await recoveryFlow.snapshot())
  },
  async checkCommand() {
    if (!recoveryFlow) throw new Error("Fixture command is not ready")
    await recoveryFlow.check()
    return encode(await recoveryFlow.snapshot())
  },
  async executeCommand() {
    if (!recoveryFlow) throw new Error("Fixture command is not ready")
    await recoveryFlow.execute()
    return encode(await recoveryFlow.snapshot())
  },
  startRead() {
    if (!input || active) throw new Error("Browser recovery is not ready")
    const controller = new AbortController()
    // Capture rejection immediately. Cancellation must not create an unhandled page rejection.
    const result = readCardRecoveryControl(input, controller.signal).then(
      (value) => ({ ok: true, value: encode(value) }),
      (error: unknown) => ({
        ok: false,
        error: error instanceof Error ? error.message : "Browser recovery failed",
      }),
    )
    active = { controller, result }
  },
  cancelRead() {
    active?.controller.abort()
  },
  async finishRead() {
    if (!active) throw new Error("Browser recovery is not active")
    try {
      return await active.result
    } finally {
      active = undefined
    }
  },
  async verifyAttempt(hash: string) {
    if (!input) throw new Error("Browser recovery is not configured")
    return encode(await verifyCardTransactionFinality(input.finality, hash))
  },
}

Object.assign(globalThis, { __cardRecoveryFixture: fixture })
