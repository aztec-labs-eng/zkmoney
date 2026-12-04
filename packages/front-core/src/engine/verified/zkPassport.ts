import type { ReadonlyStore } from "../store/store"

/** What the phone has done with the request since it scanned the code. */
export type PhoneStage =
  /** It holds the request and waits for the user to approve it. */
  | "received"
  /** The user approved it, and the phone is proving. */
  | "proving"
  /** The phone sent its proofs. */
  | "proved"

/** An open zkPassport request: the phone scans `url`, then moves through its stages. */
export interface VerifyRequest<Proof> {
  url: string
  /** Opens this request again after a reload, on the same bridge topic. */
  resume: string
  /** Undefined until the phone scans. */
  phone: ReadonlyStore<PhoneStage | undefined>
  /** Rejects when the user declines or the request fails. */
  proof: Promise<Proof>
}

/** The proof `ZkPassportCredentials.issue` reads, as the capsules it reads it from. */
export interface CredentialProof {
  capsules: readonly { slot: number; fields: readonly string[] }[]
}

/** What a credential request binds and asks the phone to prove. */
export interface CredentialRequest {
  /** The account the proof binds. */
  account: string
  /** The nationalities the credentials policy excludes, as ISO alpha-3 codes. */
  excluded: readonly string[]
  /** The service domain the proof binds, which the credentials contract was deployed with. */
  domain: string
  /** The request accepts zkPassport's mock documents. */
  devMode: boolean
  /** Who asks, as the phone shows it. */
  name: string
  /** Why, as the phone shows it. */
  purpose: string
  /** A request a reload left open, as its `resume`. */
  resume?: string
}

/** How the front asks the user's phone for the proof a credential needs. */
export interface PlatformZkPassport {
  /** Aborting `signal` ends the request. */
  open(request: CredentialRequest, signal: AbortSignal): Promise<VerifyRequest<CredentialProof>>
}
