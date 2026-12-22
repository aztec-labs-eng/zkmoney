import type {
  HeldCredential,
  readCredential as readFromChain,
  readCredentialPolicy as readPolicyFromChain,
} from "@obsidion/sdk"
import { WalletError } from "@obsidion/front-core"
import { fixtureState } from "./control"
export * from "@obsidion/sdk"

const DAY = 86_400

/** Seconds from the capture's fixed time to the credential's expiry; none holds no credential. */
const CREDENTIALS = { none: null, valid: 90 * DAY, renew: DAY } as const

type CredentialFixture = keyof typeof CREDENTIALS

/**
 * `?credentialFixture=<name>`, under a flow fixture: what the account's credential read answers.
 * It also turns on the features document's `verifiedDeposits` and the route it binds, so the
 * wallet's entries to the verify sheet show.
 */
export function credentialFixture(): CredentialFixture | null {
  const name = new URLSearchParams(location.search).get("credentialFixture")
  if (name === null || !fixtureState()) return null
  if (!Object.hasOwn(CREDENTIALS, name))
    throw new WalletError("invariant", `unknown credential fixture ${name}`)
  return name as CredentialFixture
}

/** The chain read behind the credential Query, answering the fixture's credential. */
export const readCredential: typeof readFromChain = async () => {
  const left = CREDENTIALS[credentialFixture()!]
  const held: HeldCredential | null =
    left === null ? null : { validUntil: Math.floor(Date.now() / 1000) + left }
  return held
}

/** The credential's policy, as the verify flow's request reads it. */
export const readCredentialPolicy: typeof readPolicyFromChain = async (
  _,
  credentials,
  policyId,
) => ({
  credentials: credentials.toString(),
  policyId,
  termsVersion: 0,
  scope: `0x${BigInt(policyId).toString(16).padStart(64, "0")}`,
  enforceUniqueness: true,
  requirements: {
    minimumAge: 0,
    sanctions: "strict",
    faceMatch: "strict",
    methods: ["chip"],
    includedCountries: [],
    excludedCountries: ["IRN", "PRK"],
  },
})
