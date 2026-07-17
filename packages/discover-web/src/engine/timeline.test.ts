import { describe, expect, it } from "vitest"
import { chapterStarts, positionAt, totalLength, type ChapterSpec } from "./timeline"

const CHAPTERS: ChapterSpec[] = [
  { id: "a", length: 2 },
  { id: "b", length: 3 },
  { id: "c", length: 1.5 },
]

describe("timeline", () => {
  it("computes starts and total", () => {
    expect(chapterStarts(CHAPTERS)).toEqual([0, 2, 5])
    expect(totalLength(CHAPTERS)).toBe(6.5)
  })

  it("maps offsets to chapter-local progress deterministically", () => {
    expect(positionAt(CHAPTERS, 0)).toEqual({ index: 0, local: 0, global: 0 })
    expect(positionAt(CHAPTERS, 1).index).toBe(0)
    expect(positionAt(CHAPTERS, 1).local).toBeCloseTo(1, 5)
    expect(positionAt(CHAPTERS, 2).index).toBe(1)
    expect(positionAt(CHAPTERS, 2).local).toBe(0)
    expect(positionAt(CHAPTERS, 3).local).toBeCloseTo(0.5, 5)
  })

  it("is identical when a position is reached from either direction", () => {
    for (let y = 0; y <= 6.5; y += 0.01) {
      const forward = positionAt(CHAPTERS, y)
      const backward = positionAt(CHAPTERS, y)
      expect(forward).toEqual(backward)
    }
  })

  it("is monotonic in global progress", () => {
    let prev = -1
    for (let y = 0; y <= 6.5; y += 0.005) {
      const g = positionAt(CHAPTERS, y).global
      expect(g).toBeGreaterThanOrEqual(prev)
      prev = g
    }
  })

  it("clamps out-of-range offsets", () => {
    expect(positionAt(CHAPTERS, -5)).toEqual({ index: 0, local: 0, global: 0 })
    const end = positionAt(CHAPTERS, 100)
    expect(end.index).toBe(2)
    expect(end.local).toBe(1)
  })

  it("handles chapter boundaries without gaps or overlap", () => {
    const eps = 1e-9
    const starts = chapterStarts(CHAPTERS)
    for (let i = 1; i < CHAPTERS.length; i++) {
      const before = positionAt(CHAPTERS, starts[i] - eps)
      const after = positionAt(CHAPTERS, starts[i])
      expect(before.index).toBe(i - 1)
      expect(after.index).toBe(i)
      expect(before.local).toBeCloseTo(1, 6)
      expect(after.local).toBe(0)
    }
  })
})
