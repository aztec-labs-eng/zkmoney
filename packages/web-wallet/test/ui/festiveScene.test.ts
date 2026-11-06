import { describe, expect, it } from "vitest"
import { isChristmasSeason } from "../../src/ui/FestiveScene/festiveSeason"
import { INITIAL_SNOWMAN, NOSE_POKES, snowman } from "../../src/ui/FestiveScene/snowman"
import type { SnowmanEvent, SnowmanState } from "../../src/ui/FestiveScene/snowman"

const at = (year: number, month: number, day: number, hour = 12) =>
  new Date(year, month - 1, day, hour).getTime()
const run = (events: SnowmanEvent[], from: SnowmanState = INITIAL_SNOWMAN) =>
  events.reduce(snowman, from)
const pokes = (n: number): SnowmanEvent[] => Array.from({ length: n }, () => "poke")

describe("isChristmasSeason", () => {
  it("runs from 1 December to 6 January in local time", () => {
    expect(isChristmasSeason(at(2026, 11, 30, 23))).toBe(false)
    expect(isChristmasSeason(at(2026, 12, 1, 0))).toBe(true)
    expect(isChristmasSeason(at(2027, 1, 6, 23))).toBe(true)
    expect(isChristmasSeason(at(2027, 1, 7, 0))).toBe(false)
  })
})

describe("snowman", () => {
  it("wobbles at each poke and loses his nose on the last one", () => {
    const loose = run(pokes(NOSE_POKES - 1))
    expect(loose).toMatchObject({ pokes: NOSE_POKES - 1, nose: "on", reaction: "wobble" })
    const knocked = snowman(loose, "poke")
    expect(knocked).toMatchObject({ pokes: NOSE_POKES - 1, nose: "falling", beat: loose.beat + 1 })
    expect(snowman(knocked, "settled").nose).toBe("off")
  })

  it("ignores pokes while the nose is in the air", () => {
    const falling = run(pokes(NOSE_POKES))
    expect(snowman(falling, "poke")).toBe(falling)
    const returning = run(["settled", "fix"], falling)
    expect(returning.nose).toBe("returning")
    expect(snowman(returning, "poke")).toBe(returning)
  })

  it("shivers at each poke while his nose is in the snow", () => {
    const off = run([...pokes(NOSE_POKES), "settled"])
    const shivering = run(pokes(2), off)
    expect(shivering).toMatchObject({ nose: "off", reaction: "shiver", beat: off.beat + 2 })
  })

  it("wobbles once the nose is back, and needs the full count to lose it again", () => {
    const off = run([...pokes(NOSE_POKES), "settled", "poke"])
    const back = run(["fix", "settled"], off)
    expect(back).toMatchObject({ pokes: 0, nose: "on", reaction: "wobble" })
    expect(run(pokes(NOSE_POKES - 1), back).nose).toBe("on")
    expect(run(pokes(NOSE_POKES), back).nose).toBe("falling")
  })
})
