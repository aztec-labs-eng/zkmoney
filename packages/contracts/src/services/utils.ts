import { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { ContractName } from "@obsidion/core/types"

const HARDCODED_ARTIFACT_IMPORTS: Partial<
  Record<ContractName, () => Promise<{ default: unknown }>>
> = {
  [DEFAULT_CONTRACTS.oidcKeyRegistry]: () => import("../artifacts/lazy/oidc_key_registry.js"),
  [DEFAULT_CONTRACTS.sponsorFPC]: () => import("../artifacts/lazy/sponsor_fpc.js"),
  [DEFAULT_CONTRACTS.oxideToken]: () => import("../artifacts/lazy/oxide_token_contract.js"),
  [DEFAULT_CONTRACTS.obsidionAccountAlpha]: () => import("../artifacts/lazy/alpha_account.js"),
  [DEFAULT_CONTRACTS.obsidionAccountAlphaTest]: () =>
    import("../artifacts/lazy/alpha_account_test.js"),
  [DEFAULT_CONTRACTS.paylinkDirect]: () => import("../artifacts/lazy/paylink_direct.js"),
  [DEFAULT_CONTRACTS.paylinkEmail]: () => import("../artifacts/lazy/paylink_email.js"),
  [DEFAULT_CONTRACTS.passwordFPC]: () => import("../artifacts/lazy/password_fpc.js"),
  [DEFAULT_CONTRACTS.claimFpc]: () => import("../artifacts/lazy/claim_fpc.js"),
  [DEFAULT_CONTRACTS.linkLocator]: () => import("../artifacts/lazy/link_locator.js"),
  [DEFAULT_CONTRACTS.noticeboard]: () => import("../artifacts/lazy/noticeboard.js"),
}

export const isContractArtifact = (obj: any): obj is ContractArtifact => {
  return obj && typeof obj === "object" && "functions" in obj && "name" in obj
}

export type RegistrationPXE = {
  registerContractClass(artifact: ContractArtifact): Promise<unknown>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerContract(contract: any): Promise<unknown>
  getContractArtifact?(classId: unknown): Promise<unknown>
  getContractInstance?(address: unknown): Promise<unknown>
}

const inFlight = new WeakMap<object, Map<string, Promise<void>>>()

function shared(pxe: object, key: string, run: () => Promise<void>): Promise<void> {
  const byKey = inFlight.get(pxe) ?? new Map<string, Promise<void>>()
  inFlight.set(pxe, byKey)
  const pending = byKey.get(key)
  if (pending) return pending
  const started = run().finally(() => byKey.delete(key))
  byKey.set(key, started)
  return started
}

export const registerContractInPXE = async (
  pxe: RegistrationPXE,
  instance: unknown,
  artifact: ContractArtifact,
): Promise<void> => {
  const inst = instance as {
    address?: unknown
    currentContractClassId?: unknown
    originalContractClassId?: unknown
  }
  const classId = inst?.currentContractClassId ?? inst?.originalContractClassId

  let classKnown = false
  if (classId && typeof pxe.getContractArtifact === "function") {
    classKnown = !!(await pxe.getContractArtifact(classId).catch(() => undefined))
  }
  if (classKnown && inst?.address && typeof pxe.getContractInstance === "function") {
    const registered = await pxe.getContractInstance(inst.address).catch(() => undefined)
    if (registered) return
  }

  if (!classKnown) {
    const register = async () => {
      await pxe.registerContractClass(artifact)
    }
    await (classId ? shared(pxe, `class:${String(classId)}`, register) : register())
  }
  await pxe.registerContract(instance)
}

export const ensureContractRegisteredInPXE = (
  pxe: RegistrationPXE,
  node: { getContract(address: AztecAddress): Promise<unknown> },
  address: AztecAddress,
  getArtifact: () => Promise<ContractArtifact>,
): Promise<void> =>
  shared(pxe, `contract:${address.toString().toLowerCase()}`, () =>
    registerUnlessKnown(pxe, node, address, getArtifact),
  )

async function registerUnlessKnown(
  pxe: RegistrationPXE,
  node: { getContract(address: AztecAddress): Promise<unknown> },
  address: AztecAddress,
  getArtifact: () => Promise<ContractArtifact>,
): Promise<void> {
  if (
    typeof pxe.getContractInstance === "function" &&
    typeof pxe.getContractArtifact === "function"
  ) {
    const existing = (await pxe.getContractInstance(address).catch(() => undefined)) as
      | { originalContractClassId?: unknown }
      | undefined
    if (
      existing?.originalContractClassId &&
      (await pxe.getContractArtifact(existing.originalContractClassId).catch(() => undefined))
    ) {
      return
    }
  }
  const instance = await node.getContract(address)
  if (!instance)
    throw new WalletError("contract.missing", `Contract not found on-chain at ${address}`)
  await registerContractInPXE(pxe, instance, await getArtifact())
}

const bundledArtifacts = new Map<ContractName, Promise<ContractArtifact>>()

export const getHardcodedArtifact = async (contract: ContractName) => {
  const loaded = bundledArtifacts.get(contract)
  if (loaded) return loaded
  const importArtifact = HARDCODED_ARTIFACT_IMPORTS[contract]
  if (!importArtifact) {
    throw new Error(
      `No hardcoded artifact for contract "${contract}" — is it a valid ContractName?`,
    )
  }
  const loading = importArtifact().then((m) =>
    loadContractArtifact(m.default as NoirCompiledContract),
  )
  bundledArtifacts.set(contract, loading)
  loading.catch(() => bundledArtifacts.delete(contract))
  return loading
}

let _cachedSimulatedAlphaAccountArtifact: Promise<ContractArtifact> | null = null

export const getSimulatedAlphaAccountArtifact = (): Promise<ContractArtifact> => {
  _cachedSimulatedAlphaAccountArtifact ??= import(
    "../artifacts/lazy/alpha_account_simulated.js"
  ).then((m) => loadContractArtifact(m.default as unknown as NoirCompiledContract))
  return _cachedSimulatedAlphaAccountArtifact
}

let _cachedBroadcasterArtifact: Promise<ContractArtifact> | null = null

export const getBroadcasterArtifact = (): Promise<ContractArtifact> => {
  _cachedBroadcasterArtifact ??= import("../artifacts/lazy/broadcaster_contract.js").then((m) =>
    loadContractArtifact(m.default as unknown as NoirCompiledContract),
  )
  return _cachedBroadcasterArtifact
}

let _cachedNameNotificationTestArtifact: Promise<ContractArtifact> | null = null

export const getNameNotificationTestArtifact = (): Promise<ContractArtifact> => {
  _cachedNameNotificationTestArtifact ??= import(
    "../artifacts/lazy/name_notification_test_contract.js"
  ).then((m) => loadContractArtifact(m.default as unknown as NoirCompiledContract))
  return _cachedNameNotificationTestArtifact
}
