import { errorCatalog, errorCopy } from "@obsidion/wallet-features/errorCatalog"

export function errorMessage(e: unknown): string {
  return errorCopy(e) ?? errorCatalog.unknown.words
}
