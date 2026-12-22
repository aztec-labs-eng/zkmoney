import type { Page } from "@playwright/test"

const HEAD_LINES = 60
const TAIL_LINES = 60
const LINE_CHARS = 200
export const CLOSED = "closed"

export async function pageState(page: Page, label: string): Promise<string> {
  const head = `[page state] ${label} ${page.url()}`
  if (page.isClosed()) return `${head}: ${CLOSED}`
  try {
    const snapshot = await page.ariaSnapshot({ timeout: 2_000 })
    if (!snapshot) return `${head}: nothing accessible on the page`
    const lines = snapshot
      .split("\n")
      .map((line) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line))
    const shown =
      lines.length > HEAD_LINES + TAIL_LINES
        ? [
            ...lines.slice(0, HEAD_LINES),
            `… ${lines.length - HEAD_LINES - TAIL_LINES} lines …`,
            ...lines.slice(-TAIL_LINES),
          ]
        : lines
    return `${head}:\n  ${shown.join("\n  ")}`
  } catch (err) {
    return `${head}: could not read: ${String(err)}`
  }
}
