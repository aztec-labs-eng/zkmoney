import { expect, it } from "vitest"
import {
  createTermsAcceptances,
  termsAccepted,
  termsAtDates,
  termsStanding,
  UNDATED_ACCEPTANCE,
} from "../../../src/engine/terms/termsAcceptances"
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

it("takes the newest of a row's own date and the dates its pages carry now", () => {
  const across = {
    id: "across",
    words: {
      terms: [{ url: "https://a.test/terms" }, { url: "https://a.test/privacy" }],
      version: "2026-10-21",
    },
  }
  expect(termsAtDates(across, undefined)).toBe(across)
  expect(termsAtDates(across, { "https://a.test/privacy": "2025-10-22" })).toBe(across)
  const dates = { "https://a.test/privacy": "2027-01-05", "https://other.test/terms": "2028-01-01" }
  expect(termsAtDates(across, dates).words.version).toBe("2027-01-05")
  const sky = { id: "fea-sky", words: { terms: [{ url: "https://a.test/terms" }] } }
  expect(termsAtDates(sky, { "https://a.test/terms": "2026-09-01" }).words.version).toBe(
    "2026-09-01",
  )
})

it("asks again, as updated, once the provider's date passes the accepted one, and saves the new date", async () => {
  const backend = memoryBackend()
  const pages = [{ url: "https://across.to/terms-of-service" }]
  const accepted = { id: "across", words: { terms: pages, version: "2026-10-21" } }
  await createTermsAcceptances({ db: openDatabase(backend) }).accept(accepted)
  const reopened = createTermsAcceptances({ db: openDatabase(backend) })
  const updated = { id: "across", words: { terms: pages, version: "2027-01-05" } }
  expect(termsStanding(await loadRecords(reopened.view), updated)).toBe("updated")
  expect(termsStanding(await loadRecords(reopened.view), { ...accepted, id: "other" })).toBe(
    "unaccepted",
  )

  await reopened.accept(updated)
  const saved = await loadRecords(createTermsAcceptances({ db: openDatabase(backend) }).view)
  expect(termsStanding(saved, updated)).toBe("accepted")
  expect(termsStanding(saved, accepted)).toBe("accepted")
})

it("counts an acceptance saved before dates were kept as covering terms up to the day they were", async () => {
  const backend = memoryBackend()
  const pages = [{ url: "https://sky.money/terms" }]
  await createTermsAcceptances({ db: openDatabase(backend) }).accept({
    id: "fea-sky",
    words: { terms: pages },
  })
  const saved = await loadRecords(createTermsAcceptances({ db: openDatabase(backend) }).view)
  const at = (version: string) => ({ id: "fea-sky", words: { terms: pages, version } })
  expect(termsStanding(saved, at(UNDATED_ACCEPTANCE))).toBe("accepted")
  expect(termsStanding(saved, at("2026-12-19"))).toBe("updated")
})

it("never moves a saved date back when older terms are accepted again", async () => {
  const backend = memoryBackend()
  const pages = [{ url: "https://across.to/terms-of-service" }]
  const at = (version?: string) => ({
    id: "across",
    words: { terms: pages, ...(version !== undefined && { version }) },
  })
  const acceptances = createTermsAcceptances({ db: openDatabase(backend) })
  await acceptances.accept(at("2027-01-05"))
  await acceptances.accept(at("2026-10-21"))
  await acceptances.accept(at())
  const saved = await loadRecords(createTermsAcceptances({ db: openDatabase(backend) }).view)
  expect(saved.find((r) => r.vault === "across")?.version).toBe("2027-01-05")
  expect(termsStanding(saved, at("2027-01-05"))).toBe("accepted")
})
