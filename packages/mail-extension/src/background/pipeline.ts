/**
 * The seam where raw messages meet the DKIM and invoice modules.
 *
 * Raw bytes never leave the service worker: extension messaging is JSON, so shipping them to the
 * popup would mean re-encoding megabytes per message. A module opts in by default-exporting a
 * `MessageProcessor` from `src/verify/pipeline.ts` or `src/invoice/pipeline.ts`; whatever it returns
 * is stored and broadcast as part of the scan record.
 */

export interface RawMessage {
  id: string
  threadId: string
  /** RFC 822 octets, byte-identical to what Gmail delivered. */
  bytes: Uint8Array
}

export interface MessageProcessor {
  name: string
  process(message: RawMessage): Promise<unknown>
}

// Zero matches is a valid state: the extension builds and scans before those modules land.
const modules = import.meta.glob<{ default?: unknown }>("../{verify,invoice}/pipeline.ts", {
  eager: true,
})

export const processors: MessageProcessor[] = Object.entries(modules)
  .sort(([left], [right]) => left.localeCompare(right))
  .map(([, module]) => module.default)
  .filter(isProcessor)

function isProcessor(value: unknown): value is MessageProcessor {
  const candidate = value as MessageProcessor | undefined
  return typeof candidate?.name === "string" && typeof candidate.process === "function"
}
