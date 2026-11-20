import { oxideManifestEntries } from "@obsidion/core/oxide"
import { newestPortal, readable } from "./sandboxManifest.js"

export const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

/**
 * The L1 contracts every generation of a sandbox shares. The SIPA factories pin one generation's
 * forwarding table and the Resolver binds the deposit factory, so each generation deploys its own.
 */
export interface SharedAddresses {
  token: string
  registry: string
  accountMetadataRegistry: string
  accountFactory: string
  paymaster: string
  resolverProofVerifier: string
  nitroValidator: string
  zkTranscriptLib?: string
  registrationController?: string
  namePortal?: string
}

const REQUIRED_FIELDS = {
  token: "token",
  registry: "nameRegistry",
  accountMetadataRegistry: "accountMetadataRegistry",
  accountFactory: "accountFactory",
  paymaster: "paymaster",
  resolverProofVerifier: "resolverProofVerifier",
  nitroValidator: "nitroValidator",
} as const

const OPTIONAL_FIELDS = ["zkTranscriptLib", "registrationController", "namePortal"] as const

const isLiveAddress = (value: unknown): value is string =>
  typeof value === "string" && L1_ADDRESS.test(value) && !/^0x0+$/i.test(value)

function entryOf(manifest: unknown, portal: string | undefined): Record<string, unknown> {
  const entries = oxideManifestEntries(readable(manifest))
  const pin = portal ?? newestPortal(manifest)
  const entry = entries.find(
    (d) => typeof d.portal === "string" && d.portal.toLowerCase() === pin.toLowerCase(),
  )
  if (!entry) throw new Error(`adopt-shared: manifest has no deployment ${pin}`)
  return entry as Record<string, unknown>
}

export function extractSharedAddresses(manifest: unknown, portal?: string): SharedAddresses {
  const entry = entryOf(manifest, portal)
  // Its registration controller keeps a beneficiary allowlist and allows no registration factory.
  if (!isLiveAddress(entry.depositSIPAFactory)) {
    throw new Error(
      "adopt-shared: the source deployment has no per-intent SIPA factories" +
        (entry.sipaFactory
          ? ` (it names the single sipaFactory ${String(entry.sipaFactory)})`
          : "") +
        "; redeploy the source at this pin",
    )
  }
  const required = Object.fromEntries(
    Object.entries(REQUIRED_FIELDS).map(([out, key]) => {
      const value = entry[key]
      if (!isLiveAddress(value)) {
        throw new Error(
          `adopt-shared: ${key} is missing or not a non-zero L1 address (got ${JSON.stringify(value)})`,
        )
      }
      return [out, value]
    }),
  ) as Pick<SharedAddresses, keyof typeof REQUIRED_FIELDS>
  const optional = Object.fromEntries(
    OPTIONAL_FIELDS.filter((key) => isLiveAddress(entry[key])).map((key) => [key, entry[key]]),
  ) as Pick<SharedAddresses, (typeof OPTIONAL_FIELDS)[number]>
  return { ...required, ...optional }
}
