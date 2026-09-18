import type { DesiredFrontendInput } from "./desiredPreflight.js"
import type { DesiredClaimFpcInput } from "./desiredClaimFpc.js"

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a deployment input object")
  return value as Record<string, unknown>
}
const requireString = (value: unknown, pattern: RegExp, field: string) => {
  if (typeof value !== "string" || !pattern.test(value))
    throw new Error(`Invalid deployment ${field}`)
}
const address = /^0x[0-9a-fA-F]{40}$/
const field = /^0x[0-9a-fA-F]{64}$/

export function assertDesiredFrontendInput(value: unknown): asserts value is DesiredFrontendInput {
  const input = object(value)
  if (input.check !== undefined && input.check !== "prepare" && input.check !== "runtime")
    throw new Error("Invalid preflight operation")
  object(input.profile)
  for (const key of ["profileId", "versionId", "accountSchema"])
    requireString(input[key], /^[A-Za-z0-9_.-]+$/, key)
  requireString(input.profileSha256, /^[a-f0-9]{64}$/, "profile checksum")
  for (const key of ["accountServiceUrl", "nodeUrl", "l1RpcUrl"]) {
    if (
      typeof input[key] !== "string" ||
      !["http:", "https:"].includes(new URL(input[key]).protocol)
    )
      throw new Error(`Invalid deployment ${key}`)
  }
  for (const key of ["registrationOwner", "registryAddress", "rollupAddress"])
    requireString(input[key], address, key)
  requireString(input.domainOwnerPublicKey, /^0x04[0-9a-fA-F]{128}$/, "domain owner public key")
  const tuple = object(input.tuple)
  for (const key of [
    "portal",
    "registry",
    "registrationController",
    "namePortal",
    "accountFactory",
    "pool",
    "token",
  ])
    requireString(tuple[key], address, `tuple.${key}`)
  for (const key of ["l2Token", "l2SipaBroadcaster"])
    requireString(tuple[key], field, `tuple.${key}`)
  const fpc = object(input.claimFpc)
  for (const key of ["address", "classId"]) requireString(fpc[key], field, `claimFpc.${key}`)
  const classes = object(input.l2Classes)
  for (const key of ["token", "broadcaster"]) requireString(classes[key], field, `l2Classes.${key}`)
  if (input.nodeApiKey !== undefined && typeof input.nodeApiKey !== "string")
    throw new Error("Invalid node API key")
}

export function assertDesiredClaimFpcInput(value: unknown): asserts value is DesiredClaimFpcInput {
  assertDesiredFrontendInput(value)
  const input = object(value)
  if (!["inspect", "deploy", "configure"].includes(String(input.operation)))
    throw new Error("Invalid ClaimFPC operation")
  for (const key of ["salt", "passwordHash"]) requireString(input[key], field, key)
  const operator = object(input.operator)
  for (const key of ["address", "salt"]) requireString(operator[key], field, `operator.${key}`)
}
