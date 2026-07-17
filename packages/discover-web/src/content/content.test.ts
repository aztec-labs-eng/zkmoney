import { describe, expect, it } from "vitest"
import { POSE_COUNT } from "../canvas/poses"
import { SCENES } from "../canvas/scenes"
import { CHAPTERS, CHAPTER_IDS } from "./chapters"
import { CLAIMS } from "./claims"
import { DEFAULT_MODE, FEATURES, MODE_CONTENT, resolveSiteMode } from "./site"

describe("chapter content", () => {
  it("has unique, anchor-safe ids", () => {
    expect(new Set(CHAPTER_IDS).size).toBe(CHAPTERS.length)
    for (const id of CHAPTER_IDS) expect(id).toMatch(/^[a-z][a-z0-9-]*$/)
  })

  it("every chapter has a heading, copy, scene description, and sane length", () => {
    for (const c of CHAPTERS) {
      expect(c.heading.length).toBeGreaterThan(4)
      expect(c.paragraphs.length).toBeGreaterThan(0)
      expect(c.sceneDescription.length).toBeGreaterThan(20)
      expect(c.length).toBeGreaterThanOrEqual(1)
      expect(c.length).toBeLessThanOrEqual(4)
    }
  })

  it("has exactly one canvas scene and one pose function per chapter", () => {
    expect(SCENES.length).toBe(CHAPTERS.length)
    expect(POSE_COUNT).toBe(CHAPTERS.length)
  })

  it("never uses forbidden absolutes or unverified availability claims", () => {
    const forbidden = [
      /\banonymous\b/i,
      /untraceable/i,
      /unhackable/i,
      /military[- ]grade/i,
      /completely private/i,
      /perfectly private/i,
      /invisible/i,
      /risk[- ]free/i,
      /\btrustless\b/i,
      /app store/i,
      /testflight/i,
      /mainnet/i,
      /\bUSDC\b/,
      /\bBOLD\b/,
      /no app needed/i,
      /guess who/i,
    ]
    const texts: string[] = []
    for (const c of CHAPTERS) {
      texts.push(c.heading, ...(c.paragraphs ?? []), ...(c.beats ?? []), c.sceneDescription)
      if (c.detail) texts.push(c.detail.title, ...c.detail.body)
    }
    for (const f of FEATURES) texts.push(f.title, f.body)
    for (const m of Object.values(MODE_CONTENT)) texts.push(m.availability, m.primary.label)
    for (const t of texts) {
      for (const re of forbidden) {
        expect(t, `"${t}" must not match ${re}`).not.toMatch(re)
      }
    }
  })
})

describe("launch modes", () => {
  it("defaults to prelaunch (the repo-verified launch state)", () => {
    expect(DEFAULT_MODE).toBe("prelaunch")
    expect(resolveSiteMode(undefined, "")).toBe("prelaunch")
  })

  it("resolves env and url overrides, rejecting junk", () => {
    expect(resolveSiteMode("live", "")).toBe("live")
    expect(resolveSiteMode(undefined, "?mode=invite")).toBe("invite")
    expect(resolveSiteMode("invite", "?mode=live")).toBe("live")
    expect(resolveSiteMode("bogus", "?mode=nonsense")).toBe("prelaunch")
  })

  it("every mode has an availability line and a primary CTA", () => {
    for (const m of Object.values(MODE_CONTENT)) {
      expect(m.availability.length).toBeGreaterThan(10)
      expect(m.primary.label.length).toBeGreaterThan(2)
      expect(m.primary.href).toMatch(/^(https:\/\/|#)/)
    }
  })

  it("keeps the campaign motif off until a real campaign exists", () => {
    for (const m of Object.values(MODE_CONTENT)) expect(m.showCampaignMotif).toBe(false)
  })
})

describe("feature index", () => {
  it("anchors every feature to an existing chapter", () => {
    for (const f of FEATURES) expect(CHAPTER_IDS).toContain(f.chapterId)
  })
  it("has unique feature ids", () => {
    expect(new Set(FEATURES.map((f) => f.id)).size).toBe(FEATURES.length)
  })
})

describe("claims registry", () => {
  it("documents sources for every claim and flags human-review items", () => {
    expect(CLAIMS.length).toBeGreaterThan(10)
    for (const c of CLAIMS) {
      expect(c.source.length).toBeGreaterThan(5)
      expect(["verified", "needs-human-review"]).toContain(c.status)
    }
    expect(CLAIMS.some((c) => c.status === "needs-human-review")).toBe(true)
  })
})
