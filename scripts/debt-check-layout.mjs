// debt-check's layout rules: the web wallet's top-level folders, the order of its features, and
// what a change adds to a folder that takes no new file.
// Tests: `node --test scripts/debt-check-layout.test.mjs`.

/**
 * The top-level folders of packages/web-wallet/src: app/ composes the Page, session/ builds the
 * Session, platform/ holds the browser adapters, ui/ holds one folder per feature plus ui/parts/
 * and ui/shell/, and the rest serve every feature.
 */
export const LAYOUT_FOLDERS = new Set([
  "app",
  "session",
  "platform",
  "ui",
  "copy",
  "errors",
  "telemetry",
  "dev",
])

/**
 * The features, lowest first. A feature imports only features before it, so the graph has no
 * cycle. A change may swap two features once it removes the imports that forced their order.
 */
export const FEATURE_ORDER = [
  ...["token", "fees", "identity", "sipa", "registration", "invite", "cutover", "allowance"],
  ...["operations", "limits", "deposit", "withdraw", "savings", "broadcasts", "migration"],
  ...["paylink", "contacts", "onboarding", "backupPasskey", "requests", "payDetails", "donate"],
  ...["receive", "splits", "scan", "notifications", "activity", "home", "settings", "upgrade"],
]

// Each file a change adds to one of the `closed` folders, from `git diff --name-status -M` rows: an
// added file, or one renamed in from outside them.
export function addedTo(closed, rows) {
  const inClosed = (file) => closed.some((dir) => file.startsWith(dir))
  return rows.flatMap((row) => {
    const [status, from, to] = row.split("\t")
    if (status === "A" && inClosed(from)) return [from]
    if (status?.startsWith("R") && inClosed(to) && !inClosed(from)) return [to]
    return []
  })
}
