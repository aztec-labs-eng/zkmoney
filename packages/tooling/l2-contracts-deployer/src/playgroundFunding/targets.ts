import { createHash } from "node:crypto"
import {
  loadPlaygroundChannel,
  parseAssignments,
} from "@obsidion/l1-deployer/playground-assignments"
import { L1_CHAIN_ID, Network } from "@obsidion/core/constants"
import type { PlaygroundNodeBinding } from "@obsidion/l1-deployer/playground-node"
import { object, word } from "./funding.js"

const address = /^0x[0-9a-f]{40}$/
const sepolia = L1_CHAIN_ID.SEPOLIA

function nodeUrl(value: unknown): string {
  if (typeof value === "string" && value === value.trim() && !/[\s\\]/.test(value)) {
    const url = URL.parse(value)
    if (
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !value.includes("@") &&
      !value.includes("?") &&
      !value.includes("#")
    )
      return url.href
  }
  throw new Error("Expected a credential-free HTTPS playground node URL")
}

export function fundingNodeBinding(config: unknown, scope: string): PlaygroundNodeBinding {
  const binding = object(object(config)[scope])
  if (
    binding.apiKey !== undefined &&
    (typeof binding.apiKey !== "string" || !/^[!-~]+$/.test(binding.apiKey))
  ) {
    throw new Error("Invalid protected funding node key")
  }
  return { url: nodeUrl(binding.url), ...(binding.apiKey && { apiKey: binding.apiKey }) }
}

function hex(value: unknown, pattern: RegExp, allowZero = false): `0x${string}` {
  if (
    typeof value !== "string" ||
    !pattern.test(value.toLowerCase()) ||
    (!allowZero && /^0x0+$/i.test(value))
  ) {
    throw new Error("Invalid or zero address, class ID, or salt in ClaimFPC funding target")
  }
  return value.toLowerCase() as `0x${string}`
}

export function sharedAssignments(value: unknown) {
  return Object.entries(parseAssignments(value).assignments).filter(
    ([, value]) => value.mode === "shared",
  )
}

export async function activeTarget(options: {
  scope: string
  assignment: ReturnType<typeof sharedAssignments>[number][1]
  bucket: string
  profile: unknown
  readCandidate: Parameters<typeof loadPlaygroundChannel>[3]
  fetch: typeof fetch
}) {
  const { scope, assignment, bucket, readCandidate, fetch } = options
  if (options.profile === undefined || assignment.mode !== "shared") return
  const profile = object(options.profile)
  if (profile.profileId !== `${scope}-v6`) throw new Error("Unexpected playground profile")
  if (profile.network !== Network.TESTNET) return
  if (
    profile.expiresAt !== undefined &&
    (typeof profile.expiresAt !== "string" || !(Date.parse(profile.expiresAt) > Date.now()))
  )
    return
  const shared = object(profile.shared)
  if (shared.l1ChainId !== sepolia || shared.rollupVersion !== assignment.rollup) return
  if (typeof profile.current !== "string" || !/^\d+\.\d+\.\d+$/.test(profile.current)) return
  const version = object(object(profile.versions)[profile.current])
  if (version.schemaVersion !== "1") return
  const oxide = object(version.oxide)
  const { entry, url, primary, wallet } = await loadPlaygroundChannel(
    scope,
    assignment,
    bucket,
    readCandidate,
    fetch,
  )
  const portal = hex(primary, address)
  const revision = url.split("/").at(-1)!.slice(0, -5)
  const domain = `${scope.slice("plyg-".length)}.plyg.zk.money`
  const appUrl = `https://cdn.${domain}/manifest/v6/${scope}/apps/revisions/${revision}.json`
  if (wallet.manifestUrl !== appUrl || wallet.sha256 !== revision) {
    throw new Error("Assigned candidate does not pin the playground wallet app revision")
  }
  if (oxide.manifestUrl !== appUrl || hex(oxide.portal, address) !== portal) return
  if (entry.chainId !== String(sepolia) || entry.rollupVersion !== assignment.rollup) return
  const response = await fetch(appUrl, { redirect: "error", signal: AbortSignal.timeout(30_000) })
  if (
    !response.ok ||
    createHash("sha256")
      .update(Buffer.from(await response.arrayBuffer()))
      .digest("hex") !== revision
  ) {
    throw new Error("Wallet app manifest does not match the assigned revision")
  }
  if (!Array.isArray(entry.bridges)) throw new Error("ClaimFPC target has no bridges")
  const dai = entry.bridges.map(object).filter((bridge) => bridge.key === "dai")
  if (dai.length !== 1 || hex(dai[0]!.portal, address) !== portal) {
    throw new Error("ClaimFPC target has no unique assigned DAI Portal")
  }
  const recipient = hex(dai[0]!.fpcBeneficiary, word)
  const salt = hex(dai[0]!.fpcBeneficiarySalt, word, true)
  const contracts = object(version.contracts)
  const claimFpc = object(contracts.claimFpc)
  if (
    hex(claimFpc.address, word) !== recipient ||
    hex(object(entry.fees).fpcBeneficiary, word) !== recipient
  ) {
    throw new Error("Active wallet and assigned DAI Portal name different ClaimFPCs")
  }
  const passwordFpc = object(contracts.passwordFPC)
  return {
    identity: `${scope}/v6/${sepolia}/${assignment.rollup}/${portal}/${recipient}/${salt}/${revision}`,
    scope,
    rollup: assignment.rollup,
    portal,
    recipient,
    salt,
    classId: hex(claimFpc.classId, word),
    admin: hex(object(contracts.adminAccount).address, word),
    passwordFpc: hex(passwordFpc.address, word),
    passwordFpcClass: hex(passwordFpc.classId, word),
    nodeUrl: nodeUrl(version.nodeUrl),
  }
}

export type ActiveTarget = NonNullable<Awaited<ReturnType<typeof activeTarget>>>
