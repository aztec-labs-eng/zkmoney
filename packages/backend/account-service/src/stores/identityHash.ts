import { createHmac } from "crypto"

export const INSECURE_TEST_PEPPER = "insecure-test-pepper"

const SEPARATOR = Buffer.from([0])

export type IdentityHashLabel =
  | "domain-claims:user-address"
  | "request-log:credential-subject"
  | "referrals:invited-subject"

export class IdentityHasher {
  constructor(private readonly pepper: string) {
    if (!pepper) {
      throw new Error(
        "identity pepper is required — a stored digest of an L1 address must be keyed",
      )
    }
  }

  hash(label: IdentityHashLabel, bytes: Buffer): Buffer {
    return createHmac("sha256", this.pepper).update(label).update(SEPARATOR).update(bytes).digest()
  }
}
