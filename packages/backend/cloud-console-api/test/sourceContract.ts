import { describe, expect, it } from "vitest"
import type { SourceAdapter } from "../src/sources/types.js"

export function sourceContract(name: string, source: SourceAdapter, environment: string) {
  describe(`${name} source contract`, () => {
    it("returns portable records, details and summary metadata", async () => {
      const page = await source.list({})
      expect(page.status).toMatch(/^(complete|partial)$/)
      expect(Date.parse(page.asOf)).not.toBeNaN()
      expect(Date.parse(page.fetchedAt)).not.toBeNaN()
      expect(page.items.length).toBeGreaterThan(0)
      for (const record of page.items) {
        expect(record.environment).toBe(environment)
        expect(record.sourceId).toBe(source.descriptor.id)
        expect(typeof record.id).toBe("string")
        expect(await source.get(record.id)).toMatchObject(record)
      }
      const summary = await source.summarize({ asOf: page.asOf })
      expect(summary.asOf).toBe(page.asOf)
      expect(summary.environment).toBe(environment)
      expect(summary.sourceId).toBe(source.descriptor.id)
      expect(BigInt(summary.submissions)).toBeGreaterThanOrEqual(BigInt(page.items.length))
    })
  })
}
