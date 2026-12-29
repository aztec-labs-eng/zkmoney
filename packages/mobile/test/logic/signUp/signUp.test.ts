import assert from "node:assert/strict"
import { test } from "node:test"
import {
  afterSignUp,
  closable,
  OFFERED,
  reach,
  tagLocked,
  troubleOf,
  trying,
} from "../../../src/logic/signUp/signUp.ts"

const DOWN = { code: "network.unreachable", unreachable: true } as const
const REFUSED = { code: "passkey.noPrf", refusal: { name: "passkey.noPrf", message: "No PRF." } }

test("a try keeps the furthest step the page posted, and ignores an older one", () => {
  const asked = trying(OFFERED)
  const drawing = reach(asked, "drawing")
  assert.deepEqual(drawing, { busy: true, reached: "drawing" })
  const opening = reach(reach(drawing, "creating"), "opening")
  assert.equal(opening.reached, "opening")
  // A retry starts again at waiting, and the passkey it made earlier still exists.
  assert.equal(reach(opening, "waiting"), opening)
})

test("nothing moves the sign-up while no try runs, or when the page posts no step", () => {
  assert.equal(reach(OFFERED, "drawing"), OFFERED)
  const asked = trying(OFFERED)
  assert.equal(reach(asked, undefined), asked)
})

test("a closed passkey sheet says so, and the next try clears it", () => {
  const closed = afterSignUp(reach(trying(OFFERED), "creating"), { code: "aborted" })
  assert.deepEqual(closed, { busy: false, reached: "creating", closed: true })
  assert.deepEqual(troubleOf(closed), { kind: "closed" })
  assert.deepEqual(trying(closed), { busy: true, reached: "creating" })
  assert.equal(troubleOf(trying(closed)), undefined)
})

test("a paylink's sign-up keeps its paylink, its typed @tag and whether it pays, over every try", () => {
  const fromLink = {
    ...OFFERED,
    link: "l1",
    tag: "ann",
    picked: true,
    linkOffer: "ticket" as const,
  }
  const failed = afterSignUp(reach(trying(fromLink), "drawing"), DOWN)
  assert.deepEqual(trying(failed), {
    busy: true,
    reached: "drawing",
    link: "l1",
    tag: "ann",
    picked: true,
    linkOffer: "ticket",
  })
})

test("the @tag stays open to change until the passkey exists for it", () => {
  assert.equal(tagLocked(OFFERED), false)
  assert.equal(tagLocked(trying(OFFERED)), true)
  assert.equal(
    tagLocked(afterSignUp(reach(trying(OFFERED), "creating"), { code: "aborted" })),
    false,
  )
  for (const step of ["choosing", "opening"] as const)
    assert.equal(tagLocked(afterSignUp(reach(trying(OFFERED), step), DOWN)), true, step)
})

test("a failure before the passkey exists says the account wasn't created", () => {
  const failed = afterSignUp(reach(trying(OFFERED), "drawing"), DOWN)
  assert.deepEqual(troubleOf(failed), { kind: "failed", failure: DOWN })
})

test("a failure once the account opens says the passkey is saved, on every later try too", () => {
  const claiming = reach(trying(OFFERED), "claiming")
  const failed = afterSignUp(claiming, DOWN)
  assert.deepEqual(troubleOf(failed), { kind: "saved", failure: DOWN })
  // The retry fails at the claim again, before the page posts a step the app sees.
  assert.deepEqual(troubleOf(afterSignUp(trying(failed), DOWN)), { kind: "saved", failure: DOWN })
})

test("a phone with no screen lock says so, before the passkey exists", () => {
  const failure = { code: "passkey.noScreenLock" }
  const refused = afterSignUp(reach(trying(OFFERED), "creating"), failure)
  assert.deepEqual(troubleOf(refused), { kind: "noScreenLock", failure })
  assert.equal(troubleOf(trying(refused)), undefined)
})

test("a passkey iOS refused before any sheet says so, before the passkey exists", () => {
  const failure = { code: "passkey.unverified" }
  const refused = afterSignUp(reach(trying(OFFERED), "creating"), failure)
  assert.deepEqual(troubleOf(refused), { kind: "unverified", failure })
  assert.equal(troubleOf(trying(refused)), undefined)
})

test("passkey-web's refusal keeps its own words", () => {
  const refused = afterSignUp(reach(trying(OFFERED), "creating"), REFUSED)
  assert.deepEqual(troubleOf(refused), { kind: "refused", failure: REFUSED })
})

test("the sheet closes until the page opens the account, and stays up from then on", () => {
  assert.equal(closable(OFFERED), true)
  assert.equal(closable(trying(OFFERED)), false)
  assert.equal(closable(afterSignUp(reach(trying(OFFERED), "opening"), DOWN)), true)
  const claiming = afterSignUp(reach(trying(OFFERED), "claiming"), DOWN)
  assert.equal(closable(claiming), false)
  assert.equal(closable(afterSignUp(trying(claiming), DOWN)), false)
  assert.equal(closable(afterSignUp(reach(trying(OFFERED), "proving"), DOWN)), false)
})

test("a sign-up from a paylink keeps its link over every try, and its proof follows the account", () => {
  const fromLink = { ...OFFERED, link: "l1" }
  const proving = reach(trying(fromLink), "proving")
  assert.equal(proving.link, "l1")
  assert.equal(reach(proving, "opening"), proving)
  const failed = afterSignUp(proving, DOWN)
  assert.equal(failed.link, "l1")
  assert.deepEqual(troubleOf(failed), { kind: "saved", failure: DOWN })
})
