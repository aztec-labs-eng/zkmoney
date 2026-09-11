/**
 * Fakes for the three seams the scan loop reaches through, plus a config with every bound wide
 * open so a test only has to narrow the one it is about.
 */

import type {
  GmailMessage,
  GmailMessageRef,
  GmailProfile,
  RawMessage,
} from "../../src/gmail/types.js"
import type {
  DkimVerdict,
  InvoiceExtraction,
  Provability,
  ScannedInvoice,
} from "../../src/mailCore.js"
import type { ScanConfig } from "../../src/scan/config.js"
import type { ScanEvent, ScanReporter } from "../../src/scan/events.js"
import type { MailCoreOps, ParsedHeaders, RepairedMessage } from "../../src/scan/mailCoreOps.js"
import type { MailboxReader, ScanStore, TenantSyncState } from "../../src/scan/ports.js"

export const config = (overrides: Partial<ScanConfig> = {}): ScanConfig => ({
  query: "has:attachment",
  labelId: "INBOX",
  excludeLabelIds: ["DRAFT", "SENT", "SPAM", "TRASH", "CHAT"],
  maxMessagesPerCycle: 100,
  maxListPages: 5,
  maxHistoryPages: 5,
  intervalMs: 60_000,
  tenantConcurrency: 2,
  stuckAfterFailures: 3,
  maxFailuresReported: 10,
  rescanKnown: false,
  ...overrides,
})

export const passing = (domain = "supplier.example"): DkimVerdict => ({
  status: "pass",
  signingDomain: domain,
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: "trustifi-footer" },
})

export const unaligned = (): DkimVerdict => ({
  status: "pass",
  signingDomain: "gateway.example",
  selector: "s1",
  aligned: false,
  repair: { attempted: true, applied: null },
})

export const extraction = (value: string | null = "744.00"): InvoiceExtraction => ({
  payeeDomain: "supplier.example",
  amount: value === null ? null : { value, currency: "GBP", margin: 2.4, candidates: 6 },
  reference: "INV-1042",
  dueDate: "2026-09-30",
  payout: null,
})

export const rawMessage = (id: string, overrides: Partial<RawMessage> = {}): RawMessage => ({
  id,
  threadId: `t-${id}`,
  historyId: "500",
  internalDate: "1700000000000",
  labelIds: ["INBOX"],
  raw: new TextEncoder().encode(`Subject: Invoice ${id}\r\n\r\n`),
  ...overrides,
})

export interface FakeReaderScript {
  profile?: Partial<GmailProfile>
  candidates?: { refs: GmailMessageRef[]; truncated: boolean }
  history?: { added: GmailMessage[]; historyId: string; truncated: boolean } | (() => never)
  raw?: (id: string) => RawMessage | Promise<RawMessage>
}

export function fakeReader(script: FakeReaderScript) {
  const fetched: string[] = []
  const reader: MailboxReader = {
    async getProfile() {
      return {
        emailAddress: "ap@business.example",
        messagesTotal: 0,
        threadsTotal: 0,
        historyId: "1000",
        ...script.profile,
      }
    },
    async listCandidates() {
      return script.candidates ?? { refs: [], truncated: false }
    },
    async historySince() {
      if (typeof script.history === "function") return script.history()
      return script.history ?? { added: [], historyId: "1000", truncated: false }
    },
    async getRawMessage(id) {
      fetched.push(id)
      return script.raw ? script.raw(id) : rawMessage(id)
    },
  }
  return { reader, fetched }
}

export interface FakeMailScript {
  dkim?: (raw: Uint8Array) => DkimVerdict
  extract?: (raw: Uint8Array) => InvoiceExtraction | null
  repairApplied?: string | null
  throwOn?: (raw: Uint8Array) => boolean
  provability?: Provability
}

export function fakeMail(script: FakeMailScript = {}): MailCoreOps {
  const decode = (raw: Uint8Array) => new TextDecoder().decode(raw)
  return {
    async repairGatewayBodyHash(raw): Promise<RepairedMessage> {
      return {
        raw,
        outcome: { attempted: true, applied: script.repairApplied ?? "trustifi-footer" },
      }
    },
    async verifyDkim(message) {
      if (script.throwOn?.(message.raw)) throw new Error("unreadable mime")
      return script.dkim ? script.dkim(message.raw) : passing()
    },
    async parseHeaders(raw): Promise<ParsedHeaders> {
      return {
        subject: decode(raw).split("\r\n")[0]?.replace("Subject: ", "") ?? null,
        fromAddress: "billing@supplier.example",
        date: null,
        attachmentCount: 1,
      }
    },
    async extractInvoice(raw) {
      return script.extract ? script.extract(raw) : extraction()
    },
    async triageProvability() {
      return script.provability ?? { level: "full", reasons: [] }
    },
  }
}

export function fakeStore(seed: { state?: TenantSyncState; known?: string[] } = {}) {
  const states = new Map<string, TenantSyncState>()
  if (seed.state) states.set("tenant-1", seed.state)
  const recorded: ScannedInvoice[] = []
  const known = new Set(seed.known ?? [])

  const store: ScanStore = {
    async loadSyncState(tenantId) {
      return states.get(tenantId) ?? null
    },
    async saveSyncState(tenantId, state) {
      states.set(tenantId, state)
    },
    async hasScannedMessage(_tenantId, messageId) {
      return known.has(messageId)
    },
    async recordScannedInvoice(_tenantId, invoice) {
      recorded.push(invoice)
      known.add(invoice.gmailMessageId)
    },
  }
  return { store, recorded, states, known }
}

export function recorder(): ScanReporter & { events: ScanEvent[] } {
  const events: ScanEvent[] = []
  return { events, emit: (event) => events.push(event) }
}
