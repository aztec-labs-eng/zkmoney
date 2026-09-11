import type { SourceAdapter } from "../src/sources/types.js"
import { sourceContract } from "./sourceContract.js"

const record = {
  environment: "fixture",
  sourceId: "memory",
  id: "native/token:猫",
  timestamp: "2026-09-11T00:00:00Z",
  title: "A log",
  message: "Body",
  context: null,
  platform: null,
  appVersion: null,
}
const metadata = {
  asOf: record.timestamp,
  fetchedAt: record.timestamp,
  status: "complete" as const,
}
const fake: SourceAdapter<typeof record & { payload: { lines: string[] } }> = {
  descriptor: {
    id: "memory",
    label: "In-memory logs",
    kind: "log",
    filters: [],
    capabilities: { list: true, get: true, summarize: true, search: false },
  },
  async list() {
    return { ...metadata, items: [record], warnings: [] }
  },
  async get(id) {
    return id === record.id ? { ...record, payload: { lines: ["text"] } } : null
  },
  async summarize() {
    return {
      ...metadata,
      environment: "fixture",
      sourceId: "memory",
      submissions: "1",
      daily: [],
      contexts: [],
    }
  },
}
sourceContract("non-SQL fake", fake, "fixture")
