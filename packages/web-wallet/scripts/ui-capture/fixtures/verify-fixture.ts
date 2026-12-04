import { WalletError } from "@obsidion/front-core"
import { fixtureState } from "./control"

const VERIFY_FIXTURES = [
  "requesting",
  "scan",
  "received",
  "proving",
  "proved",
  "issuing",
  "sent",
  "done",
  "declined",
  "failed",
] as const

type VerifyFixture = (typeof VERIFY_FIXTURES)[number]

/**
 * `?verifyFixture=<name>`, under a flow fixture: where the zkPassport request and the credential's
 * `issue` sit. The platform's request and the `issue` port read it; the flow and sheet run as in
 * the wallet.
 */
export function verifyFixture(): VerifyFixture | null {
  const name = new URLSearchParams(location.search).get("verifyFixture")
  if (name === null || !fixtureState()) return null
  if (!VERIFY_FIXTURES.includes(name as VerifyFixture))
    throw new WalletError("invariant", `unknown verify fixture ${name}`)
  return name as VerifyFixture
}
