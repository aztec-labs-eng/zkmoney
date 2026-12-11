import assert from "node:assert/strict"
import { test } from "node:test"
import {
  appearanceFrom,
  createAppearance,
  DEFAULT_APPEARANCE,
  type AppearanceChoice,
  type AppearanceNative,
} from "../../../src/logic/appearance/appearance.ts"

/** The native module's store, as a phone that kept `kept`. */
function fakeNative(kept: string | null) {
  const phone = { kept }
  const native: AppearanceNative = {
    appearance: () => phone.kept,
    setAppearance: (json) => void (phone.kept = json),
  }
  return { native, phone }
}

test("a phone that kept no choice follows its own theme", () => {
  assert.deepEqual(appearanceFrom(null), { theme: "system" })
  assert.deepEqual(DEFAULT_APPEARANCE, { theme: "system" })
})

test("the choice reads back as the app wrote it", () => {
  for (const choice of [
    { theme: "dark" },
    { theme: "light" },
    { theme: "system" },
  ] as AppearanceChoice[]) {
    assert.deepEqual(appearanceFrom(JSON.stringify(choice)), choice)
  }
})

test("a part the phone lacks or cannot read takes the default's", () => {
  const cases: [string, AppearanceChoice][] = [
    ["not json", DEFAULT_APPEARANCE],
    ["null", DEFAULT_APPEARANCE],
    ["[]", DEFAULT_APPEARANCE],
    ["{}", DEFAULT_APPEARANCE],
    ['{"theme":"sepia"}', DEFAULT_APPEARANCE],
    ['{"theme":"toString"}', DEFAULT_APPEARANCE],
    ['{"theme":1}', DEFAULT_APPEARANCE],
  ]
  for (const [json, choice] of cases) assert.deepEqual(appearanceFrom(json), choice, json)
})

test("a background an earlier build kept is dropped, and the theme kept beside it stays", () => {
  const cases: [string, AppearanceChoice][] = [
    ['{"theme":"dark","background":"flat"}', { theme: "dark" }],
    ['{"theme":"light","background":"fine"}', { theme: "light" }],
    ['{"theme":"system","background":"film"}', { theme: "system" }],
    ['{"background":"flat"}', DEFAULT_APPEARANCE],
    ['{"theme":"sepia","background":"paper"}', DEFAULT_APPEARANCE],
    ['{"theme":"toString","background":1}', DEFAULT_APPEARANCE],
  ]
  for (const [json, choice] of cases) assert.deepEqual(appearanceFrom(json), choice, json)
})

test("the next pick on a phone that kept a background writes the theme alone", () => {
  const { native, phone } = fakeNative('{"theme":"light","background":"fine"}')
  const appearance = createAppearance(native, () => {})
  appearance.set({ theme: "dark" })
  assert.equal(phone.kept, '{"theme":"dark"}')
})

test("the kept choice shows before anything draws", () => {
  const { native } = fakeNative('{"theme":"light"}')
  const shown: AppearanceChoice[] = []
  const appearance = createAppearance(native, (choice) => shown.push(choice))
  assert.deepEqual(shown, [{ theme: "light" }])
  assert.equal(appearance.get(), shown[0])
})

test("a pick shows at once, and the next launch reads it back", () => {
  const { native, phone } = fakeNative(null)
  const shown: AppearanceChoice[] = []
  const appearance = createAppearance(native, (choice) => shown.push(choice))
  let heard = 0
  appearance.subscribe(() => heard++)
  appearance.set({ theme: "light" })
  appearance.set({ theme: "dark" })
  assert.deepEqual(appearance.get(), { theme: "dark" })
  assert.deepEqual(shown.at(-1), appearance.get())
  assert.equal(heard, 2)
  assert.deepEqual(createAppearance(native, () => {}).get(), { theme: "dark" })
  assert.equal(phone.kept, '{"theme":"dark"}')
})

test("picking what is already picked changes nothing", () => {
  const { native, phone } = fakeNative(null)
  let shows = 0
  const appearance = createAppearance(native, () => shows++)
  const before = appearance.get()
  appearance.set({ theme: "system" })
  assert.equal(appearance.get(), before)
  assert.equal(shows, 1)
  assert.equal(phone.kept, null)
})
