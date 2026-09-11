import type {
  CloudConsoleErrorCode,
  CloudConsolePage,
  CloudConsoleQuery,
  CloudConsoleRecord,
  CloudConsoleSourceDescriptor,
  CloudConsoleSummary,
} from "@obsidion/core/types"

export interface SourceAdapter<Detail extends CloudConsoleRecord = CloudConsoleRecord> {
  readonly descriptor: CloudConsoleSourceDescriptor
  list(query: CloudConsoleQuery): Promise<CloudConsolePage>
  get(id: string): Promise<Detail | null>
  summarize(query: CloudConsoleQuery): Promise<CloudConsoleSummary>
}

export class ConsoleError extends Error {
  constructor(public readonly code: CloudConsoleErrorCode, public readonly status: number = 400) {
    super(code)
  }
}
