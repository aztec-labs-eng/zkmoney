import { expect, it } from "vitest"
import { createSavingsTerms, termsAccepted } from "../../../src/engine/moves/savingsTerms"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

it("keeps a vault's terms across a reload, and asks again once the profile links new terms", async () => {
  const backend = memoryBackend()
  const sky = { id: "fea-sky", words: { terms: [{ url: "https://sky.money/terms" }] } }
  await createSavingsTerms({ db: openDatabase(backend) }).accept(sky)
  const reloaded = createSavingsTerms({ db: openDatabase(backend) })
  const saved = await loadRecords(reloaded.view)
  expect(termsAccepted(saved, sky)).toBe(true)
  const relinked = { ...sky, words: { terms: [{ url: "https://sky.money/terms-v2" }] } }
  expect(termsAccepted(saved, relinked)).toBe(false)
})
