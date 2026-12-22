import { getContractAddress, type Address, type Hex } from "viem"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"

import { WalletError } from "../engine/errors"
import type { OxideL1Reader } from "./oxideRegistration"

export interface IdentityGeneration {
  fpcAddress: string
  accountFactory: Address
  namePortal: Address
  rollupVersion: string
}

export interface VerifiedOxideIdentity {
  account: Address
  nameHash: Hex
  generations: IdentityGeneration[]
}

export type OxideIdentityOutcome =
  | { kind: "verified"; identity: VerifiedOxideIdentity }
  | { kind: "unverified"; accounts: Address[] }
  | { kind: "no-generation" }
  | { kind: "none" }
  | { kind: "inconclusive" }

export type IdentityGenerationReads = Pick<
  OxideL1Reader,
  | "readNameOf"
  | "readAccountMetadataRegistry"
  | "readUserRecord"
  | "readNamePortalRegistry"
  | "readFactoryImplementation"
>

export interface OxideIdentityDeps {
  reader: IdentityGenerationReads
  registry: Address
  catalog: readonly IdentityGeneration[]
  rollupVersion: string
  admissibleRollupVersions?: ReadonlySet<string>
  catalogIncomplete?: boolean
}

const sameAddress = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()

export const isZeroHash = (value: string) => /^0x0*$/.test(value)

function readOnce<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => (pending ??= read())
}

function readOncePerAddress<T>(read: (address: Address) => Promise<T>) {
  const pending = new Map<string, Promise<T>>()
  return (address: Address) => {
    const key = address.toLowerCase()
    const started = pending.get(key)
    if (started) return started
    const next = read(address)
    pending.set(key, next)
    return next
  }
}

export type L2AddressOn = (rollupVersion: string) => Promise<string | undefined>

export async function resolveOxideIdentity(
  deps: OxideIdentityDeps,
  bootstrap: Address,
  l2Address: string,
  retiredAddress?: L2AddressOn,
): Promise<OxideIdentityOutcome> {
  const addressOn = async (rollupVersion: string) =>
    rollupVersion === deps.rollupVersion || !retiredAddress
      ? l2Address
      : retiredAddress(rollupVersion)
  const admissibleRollupVersions = deps.admissibleRollupVersions ?? new Set([deps.rollupVersion])
  const metadataRegistry = readOnce(() => deps.reader.readAccountMetadataRegistry(deps.registry))
  const registryBehind = readOncePerAddress((portal: Address) =>
    deps.reader.readNamePortalRegistry(portal),
  )
  const cloneTargetOf = readOncePerAddress((factory: Address) =>
    deps.reader.readFactoryImplementation(factory),
  )

  const nameOf = readOncePerAddress((account: Address) =>
    deps.reader.readNameOf(deps.registry, account),
  )

  const bindsThisRegistry = async (generation: IdentityGeneration) => {
    if (!admissibleRollupVersions.has(generation.rollupVersion)) return false
    const [registry, cloneTarget] = await Promise.allSettled([
      registryBehind(generation.namePortal),
      cloneTargetOf(generation.accountFactory),
    ])
    if (registry.status === "rejected") throw registry.reason
    if (!sameAddress(registry.value, deps.registry)) return false
    if (cloneTarget.status === "rejected") throw cloneTarget.reason
    return sameAddress(
      cloneTarget.value,
      getContractAddress({ from: generation.accountFactory, nonce: 1n }),
    )
  }

  const admissions = await Promise.all(
    deps.catalog.map(async (generation) => {
      if (!(await bindsThisRegistry(generation))) return undefined
      const account = predictAccountAddressLocally(generation.accountFactory, bootstrap)
      return { generation, account, nameHash: await nameOf(account) }
    }),
  )

  const verifiedByAccount = new Map<string, VerifiedOxideIdentity>()
  const named = new Map<string, Address>()
  let admitted = 0
  for (const admission of admissions) {
    if (!admission) continue
    admitted += 1
    const { generation, account, nameHash } = admission
    const key = account.toLowerCase()
    const verified = verifiedByAccount.get(key)
    if (verified) {
      if (generation.rollupVersion === deps.rollupVersion) verified.generations.push(generation)
      continue
    }
    if (named.has(key) || isZeroHash(nameHash)) continue
    named.set(key, account)
    const record = await deps.reader.readUserRecord(await metadataRegistry(), account)
    if (!record || !admissibleRollupVersions.has(record.rollupVersion.toString())) continue
    const expected = await addressOn(record.rollupVersion.toString())
    if (!expected || !sameAddress(record.l2Address, expected)) continue
    const onCurrentRollup = generation.rollupVersion === deps.rollupVersion
    verifiedByAccount.set(key, {
      account,
      nameHash,
      generations: onCurrentRollup ? [generation] : [],
    })
  }

  if (admitted === 0) return { kind: "no-generation" }
  const accounts = [...named.values()]
  if (accounts.length > 1)
    throw new WalletError(
      "identity.ambiguous",
      `this key owns more than one registered account: ${accounts.join(", ")}`,
    )
  const identity = [...verifiedByAccount.values()][0]
  if (identity) return { kind: "verified", identity }
  if (accounts.length > 0) return { kind: "unverified", accounts }
  return deps.catalogIncomplete ? { kind: "inconclusive" } : { kind: "none" }
}

export function requireVerifiedIdentity(
  outcome: OxideIdentityOutcome,
): VerifiedOxideIdentity | undefined {
  if (outcome.kind === "no-generation") {
    throw new WalletError(
      "identity.unavailable",
      "this device cannot say which account this passkey owns: no published generation binds " +
        "this deployment's name registry on this rollup",
    )
  }
  if (outcome.kind === "unverified") {
    throw new WalletError(
      "identity.unverified",
      "this passkey holds a registered account this device cannot confirm: " +
        outcome.accounts.join(", "),
    )
  }
  if (outcome.kind === "inconclusive") {
    throw new WalletError(
      "identity.unavailable",
      "this device cannot say which account this passkey owns: part of the identity catalog " +
        "failed to load",
    )
  }
  return outcome.kind === "verified" ? outcome.identity : undefined
}
