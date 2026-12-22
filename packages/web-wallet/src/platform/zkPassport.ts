/**
 * The browser's zkPassport requests, over `@zkpassport/sdk`, loaded on the first request. A request
 * asks for exactly what the credentials policy requires, since `ZkPassportCredentials.issue` refuses
 * a proof that shows more or less: its checks and accepted IDs under its scope, with a salted
 * identifier only if it allows one account per passport, bound to the account and the Aztec network,
 * as one compressed proof.
 */
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type PhoneStage, type PlatformZkPassport } from "@obsidion/front-core"
import type { CredentialPolicy, CredentialProof, PolicyRequirements } from "@obsidion/sdk"
import type { IDCredentialValue, QueryBuilder } from "@zkpassport/sdk"
import { bytesToHex, hexToBytes, type Hex } from "viem"

/** The Aztec networks zkPassport keeps a registry on. */
const AZTEC_NETWORKS: Partial<Record<Network, "aztec" | "aztec_testnet">> = {
  [Network.MAINNET]: "aztec",
  [Network.TESTNET]: "aztec_testnet",
}

/** How old a proof can be, seconds. The evaluator refuses one a day old; this leaves time to issue. */
const PROOF_VALIDITY = 12 * 60 * 60

interface KeyPair {
  privateKey: Uint8Array
  publicKey: Uint8Array
}

/**
 * What a request's proof is good for: the account it binds, and the policy with its terms. Two
 * credentials contracts can have the same policy ID and scope, so the contract is part of it.
 */
const subjectOf = (account: string, policy: CredentialPolicy) =>
  [account, policy.credentials, policy.policyId, policy.termsVersion, policy.scope].join(":")

/** A request's `resume`: its bridge key pair, and its subject. */
const toResume = (subject: string, { privateKey, publicKey }: KeyPair) =>
  JSON.stringify({ subject, privateKey: bytesToHex(privateKey), publicKey: bytesToHex(publicKey) })

/** The key pair `resume` holds for `subject`; none for another subject's or an unreadable one. */
function keyPairOf(resume: string | undefined, subject: string): KeyPair | undefined {
  if (!resume) return undefined
  try {
    const held = JSON.parse(resume) as { subject: string; privateKey: Hex; publicKey: Hex }
    if (held.subject !== subject) return undefined
    return { privateKey: hexToBytes(held.privateKey), publicKey: hexToBytes(held.publicKey) }
  } catch {
    return undefined
  }
}

/** `builder` with a check for each requirement, and no other. */
function withRequirements(builder: QueryBuilder, requirements: PolicyRequirements): QueryBuilder {
  const { minimumAge, sanctions, faceMatch, includedCountries, excludedCountries } = requirements
  type Nationalities = IDCredentialValue<"nationality">[]
  if (minimumAge > 0) builder.gte("age", minimumAge)
  if (sanctions !== "none") builder.sanctions("all", "all", { strict: sanctions === "strict" })
  if (faceMatch !== "none") builder.facematch(faceMatch)
  if (includedCountries.length > 0) builder.in("nationality", includedCountries as Nationalities)
  if (excludedCountries.length > 0) builder.out("nationality", excludedCountries as Nationalities)
  return builder
}

/** zkPassport's SDK, loaded when a request first needs it. */
export type LoadZkPassportSdk = () => Promise<typeof import("@zkpassport/sdk")>

export function browserZkPassport(
  network: Network,
  loadSdk: LoadZkPassportSdk = () => import("@zkpassport/sdk"),
): PlatformZkPassport {
  return {
    async open({ account, policy, domain, devMode, name, purpose, resume }, signal) {
      const chain = AZTEC_NETWORKS[network]
      if (!chain)
        throw new WalletError("verified.scanFailed", `no zkPassport registry on ${network}`)
      // The SDK makes a salted identifier only with a strict face match, or a regular one in dev mode.
      const { faceMatch } = policy.requirements
      const canSalt = faceMatch === "strict" || (devMode && faceMatch === "regular")
      if (policy.enforceUniqueness && !canSalt)
        throw new WalletError("config.invalid", `no salted identifier with face match ${faceMatch}`)
      const { ZKPassport, NullifierType, VerificationMethod, VerificationTier } = await loadSdk()
      const zk = new ZKPassport(domain)
      const accepted = {
        governmentSigned: VerificationTier.GOVERNMENT_SIGNED,
        chip: VerificationMethod.ICAO_CHIP,
        aadhaar: VerificationMethod.UIDAI_AADHAAR,
      }
      const subject = subjectOf(account, policy)
      const resumed = keyPairOf(resume, subject)
      const builder = await zk
        .request({
          name,
          purpose,
          devMode,
          scope: policy.scope,
          validity: PROOF_VALIDITY,
          mode: "compressed",
          // Explicit, because a proof carries an identifier when the request names no type.
          uniqueIdentifierType: policy.enforceUniqueness
            ? NullifierType.SALTED
            : NullifierType.NONE,
          allowedVerificationMethods: policy.requirements.methods.map((m) => accepted[m]),
          ...(resumed && { keyPairOverride: resumed, replayMissedMessages: true }),
        })
        .catch((err: unknown) => {
          throw new WalletError("verified.scanFailed", "request", { cause: err })
        })
      const request = withRequirements(builder, policy.requirements)
        .bind("user_address", account as Hex)
        .bind("chain", chain)
        .done()
      const keyPair = zk.getRequestKeyPair(request.requestId)
      if (!keyPair) throw new WalletError("invariant", "an open request has no key pair")
      const phone = memoryStore<PhoneStage | undefined>(undefined)
      request.onRequestReceived(() => phone.set("received"))
      request.onGeneratingProof(() => phone.set("proving"))
      const proof = new Promise<CredentialProof>((resolve, reject) => {
        request.onProofGenerated((result) => {
          phone.set("proved")
          zk.getAztecVerifierParameters({ proof: result, network: chain }).then(resolve, (err) =>
            reject(new WalletError("verified.scanFailed", "verifier parameters", { cause: err })),
          )
        })
        request.onReject(() => reject(new WalletError("verified.scanDeclined")))
        request.onError((error) => reject(new WalletError("verified.scanFailed", error)))
        // The bridge keeps the request: `resume` opens it again.
        const stop = () => {
          zk.cancelRequest(request.requestId)
          reject(signal.reason)
        }
        if (signal.aborted) stop()
        else signal.addEventListener("abort", stop, { once: true })
      })
      return { url: request.url, resume: toResume(subject, keyPair), phone: phone.readonly, proof }
    },
  }
}
