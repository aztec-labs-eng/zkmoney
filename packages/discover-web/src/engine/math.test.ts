import { describe, expect, it } from "vitest"
import {
  clamp01,
  easeInOutCubic,
  easeOutCubic,
  hexToRgb,
  lerp,
  rgba,
  span,
  window01,
} from "./math"

describe("math", () => {
  it("clamps", () => {
    expect(clamp01(-1)).toBe(0)
    expect(clamp01(2)).toBe(1)
    expect(clamp01(0.4)).toBe(0.4)
  })

  it("span maps and clamps, and tolerates a degenerate window", () => {
    expect(span(0.5, 0, 1)).toBe(0.5)
    expect(span(-1, 0, 1)).toBe(0)
    expect(span(5, 0, 1)).toBe(1)
    expect(span(0.2, 0.5, 0.5)).toBe(0)
    expect(span(0.6, 0.5, 0.5)).toBe(1)
  })

  it("window01 is 0 outside, 1 in the middle, symmetric-ish ramps", () => {
    expect(window01(0, 0.2, 0.8)).toBe(0)
    expect(window01(1, 0.2, 0.8)).toBe(0)
    expect(window01(0.5, 0.2, 0.8)).toBe(1)
  })

  it("easings hit their endpoints exactly", () => {
    for (const fn of [easeInOutCubic, easeOutCubic]) {
      expect(fn(0)).toBe(0)
      expect(fn(1)).toBe(1)
    }
  })

  it("easeInOutCubic is monotonic (reversibility depends on it)", () => {
    let prev = -1
    for (let t = 0; t <= 1; t += 0.001) {
      const v = easeInOutCubic(t)
      expect(v).toBeGreaterThanOrEqual(prev)
      prev = v
    }
  })

  it("colors", () => {
    expect(hexToRgb("#a000ff")).toEqual({ r: 160, g: 0, b: 255 })
    expect(hexToRgb("#fff")).toEqual({ r: 255, g: 255, b: 255 })
    expect(rgba({ r: 1, g: 2, b: 3 }, 0.5)).toBe("rgba(1, 2, 3, 0.5)")
    expect(lerp(0, 10, 0.3)).toBeCloseTo(3)
  })
})
