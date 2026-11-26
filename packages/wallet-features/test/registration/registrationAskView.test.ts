/**
 * The registration's ask, priced from the session's facts: an unsigned quote takes the deployment's
 * schedule and asks nothing where the deployment prices no registration, and once part of the total
 * is at the address the rest is what is left to send.
 */
import { describe, expect, it } from "vitest"
import type {
  PendingRegistrationRecord,
  RegistrationAskFacts,
  RegistrationTerms,
  SipaDeposit,
} from "@obsidion/front-core/headless"
import type { AdmissionRules } from "../../src/registration/admission"
import { selectRegistrationAsk } from "../../src/registration/registrationAskView"

const unused = () => {
  throw new Error("no sweep here converts units")
}
/** A build that asks 20 for a bought tag; a floor is its fee plus its minimum. */
const rules: AdmissionRules = {
  askedTotal: (kind) => (kind === "earned_tag" ? 10n : 20n),
  askOverrideName: (kind) => kind,
  registrationFloor: ({ min, fee }) => min + fee,
  parseUnits: unused,
  formatUnits: unused,
}
const SIPA = `0x${"5a".repeat(20)}`
const unsigned = { deadline: 1 } as RegistrationTerms
const signed = { deadline: 1, fee: "1", minDeposit: "5" } as RegistrationTerms
const held = (amount: bigint) => ({ sipaAddress: SIPA, heldBalance: String(amount) } as SipaDeposit)
const facts = (over: Partial<RegistrationAskFacts>): RegistrationAskFacts => ({
  record: { sipaAddress: SIPA } as PendingRegistrationRecord,
  terms: signed,
  deposit: undefined,
  published: true,
  chainSchedule: undefined,
  ...over,
})
const priced = { total: 20n, floor: 6n, spent: 1n }

describe("selectRegistrationAsk", () => {
  it.each([
    [
      "an unsigned quote on a deployment that prices nothing",
      { terms: unsigned, chainSchedule: null },
      null,
    ],
    [
      "an unsigned quote on the deployment's schedule",
      { terms: unsigned, chainSchedule: { min: 5n, fee: 1n } },
      { ...priced, seen: 0n, remaining: undefined },
    ],
    [
      "part of the total at the address",
      { deposit: held(8n) },
      { ...priced, seen: 8n, remaining: 12n },
    ],
    [
      "the whole total at the address",
      { deposit: held(20n) },
      { ...priced, seen: 20n, remaining: undefined },
    ],
  ])("prices %s", (_, over, ask) => {
    expect(selectRegistrationAsk(facts(over), rules)).toEqual(ask)
  })
})
