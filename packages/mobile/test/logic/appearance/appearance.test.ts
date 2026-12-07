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

test("a phone that kept no choice follows its own theme, over Film", () => {
  assert.deepEqual(appearanceFrom(null), { theme: "system", background: "film" })
  assert.deepEqual(DEFAULT_APPEARANCE, { theme: "system", background: "film" })
})

test("the choice reads back as the app wrote it", () => {
  for (const choice of [
    { theme: "dark", background: "flat" },
    { theme: "light", background: "fine" },
    { theme: "system", background: "film" },
  ] as AppearanceChoice[]) {
    assert.deepEqual(appearanceFrom(JSON.stringify(choice)), choice)
  }
})

test("a part the phone lacks or cannot read takes the default's", () => {
  const cases: [string, AppearanceChoice][] = [
    ["not json", DEFAULT_APPEARANCE],
    ["null", DEFAULT_APPEARANCE],
    ["[]", DEFAULT_APPEARANCE],
    ['{"theme":"dark"}', { theme: "dark", background: "film" }],
    ['{"background":"flat"}', { theme: "system", background: "flat" }],
    ['{"theme":"sepia","background":"paper"}', DEFAULT_APPEARANCE],
    ['{"theme":"toString","background":1}', DEFAULT_APPEARANCE],
  ]
  for (const [json, choice] of cases) assert.deepEqual(appearanceFrom(json), choice, json)
})

test("the kept choice shows before anything draws", () => {
  const { native } = fakeNative('{"theme":"light","background":"fine"}')
  const shown: AppearanceChoice[] = []
  const appearance = createAppearance(native, (choice) => shown.push(choice))
  assert.deepEqual(shown, [{ theme: "light", background: "fine" }])
  assert.equal(appearance.get(), shown[0])
})

test("a pick shows at once, and the next launch reads it back", () => {
  const { native, phone } = fakeNative(null)
  const shown: AppearanceChoice[] = []
  const appearance = createAppearance(native, (choice) => shown.push(choice))
  let heard = 0
  appearance.subscribe(() => heard++)
  appearance.set({ background: "flat" })
  appearance.set({ theme: "dark" })
  assert.deepEqual(appearance.get(), { theme: "dark", background: "flat" })
  assert.deepEqual(shown.at(-1), appearance.get())
  assert.equal(heard, 2)
  assert.deepEqual(createAppearance(native, () => {}).get(), { theme: "dark", background: "flat" })
  assert.equal(phone.kept, '{"theme":"dark","background":"flat"}')
})

test("picking what is already picked changes nothing", () => {
  const { native, phone } = fakeNative(null)
  let shows = 0
  const appearance = createAppearance(native, () => shows++)
  const before = appearance.get()
  appearance.set({ theme: "system", background: "film" })
  assert.equal(appearance.get(), before)
  assert.equal(shows, 1)
  assert.equal(phone.kept, null)
})
