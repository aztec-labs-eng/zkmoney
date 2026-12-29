import { expect, it } from "vitest"
import { createTermsAcceptances, termsAccepted } from "../../../src/engine/terms/termsAcceptances"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

it("keeps a vault's terms across a reload, and asks again once the profile links new terms", async () => {
  const backend = memoryBackend()
  const sky = { id: "fea-sky", words: { terms: [{ url: "https://sky.money/terms" }] } }
  await createTermsAcceptances({ db: openDatabase(backend) }).accept(sky)
  const reloaded = createTermsAcceptances({ db: openDatabase(backend) })
  const saved = await loadRecords(reloaded.view)
  expect(termsAccepted(saved, sky)).toBe(true)
  const relinked = { ...sky, words: { terms: [{ url: "https://sky.money/terms-v2" }] } }
  expect(termsAccepted(saved, relinked)).toBe(false)
})

it("asks again when the same pages carry a new version", async () => {
  const backend = memoryBackend()
  const pages = [{ url: "https://across.to/terms-of-service" }]
  const across = { id: "across", words: { terms: pages, version: "2026-10-21" } }
  await createTermsAcceptances({ db: openDatabase(backend) }).accept(across)
  const saved = await loadRecords(createTermsAcceptances({ db: openDatabase(backend) }).view)
  expect(termsAccepted(saved, across)).toBe(true)
  const revised = { id: "across", words: { terms: pages, version: "2027-03-01" } }
  expect(termsAccepted(saved, revised)).toBe(false)
})
