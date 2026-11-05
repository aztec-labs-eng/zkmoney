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
  it("keeps his nose until the last warning, then the next poke knocks it off", () => {
    const warned = run(pokes(NOSE_POKES - 1))
    expect(warned.nose).toBe("on")
    expect(warned.line).toBe("loose")
    const knocked = snowman(warned, "poke")
    expect(knocked.nose).toBe("falling")
    expect(knocked.line).toBe("lost")
    expect(snowman(knocked, "settled").nose).toBe("off")
  })

  it("ignores pokes while the nose is in the air", () => {
    const falling = run(pokes(NOSE_POKES))
    expect(snowman(falling, "poke")).toBe(falling)
    const returning = run(["settled", "fix"], falling)
    expect(returning.nose).toBe("returning")
    expect(snowman(returning, "poke")).toBe(returning)
  })

  it("shivers and asks for his nose by turns while it is in the snow", () => {
    const off = run([...pokes(NOSE_POKES), "settled"])
    expect(off.reaction).toBe("wobble")
    const asked = run(pokes(3), off)
    expect(asked.reaction).toBe("shiver")
    expect([1, 2, 3].map((n) => run(pokes(n), off).line)).toEqual(["missing", "sniff", "missing"])
  })

  it("thanks you once the nose is back, and needs the full count to lose it again", () => {
    const off = run([...pokes(NOSE_POKES), "settled", "poke"])
    const back = run(["fix", "settled"], off)
    expect(back).toMatchObject({ nose: "on", line: "thanks", reaction: "wobble" })
    expect(run(pokes(NOSE_POKES - 1), back).nose).toBe("on")
    expect(run(pokes(NOSE_POKES), back).nose).toBe("falling")
  })

  it("lets the bubble go", () => {
    expect(snowman(run(pokes(1)), "hush").line).toBeUndefined()
  })
})
