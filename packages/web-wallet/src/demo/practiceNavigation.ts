interface Entry {
  index: number
  url?: string
}

const entryHash = typeof location !== "undefined" ? location.hash : ""
const enteredFromSignup = entryHash === "#from-signup" || entryHash === "#from-fixture"
export const practiceExitHref = entryHash === "#from-signup" ? "/" : "/demo-signup"

function browserNavigation() {
  return (
    window as Window & {
      navigation?: { currentEntry: Entry; entries(): Entry[] }
    }
  ).navigation
}

export function preparePracticeNavigation() {
  if (enteredFromSignup) history.replaceState(history.state, "", "/?=demo")
}

export async function retryPracticeStartup() {
  if (enteredFromSignup) history.replaceState(history.state, "", `/?=demo${entryHash}`)
  const { reloadPage } = await import("../platform/storage/walletStorage")
  await reloadPage()
}

export function practiceSignupReturn() {
  if (!enteredFromSignup) return false
  const navigation = browserNavigation()
  const entries = navigation?.entries() ?? []
  const current = navigation?.currentEntry.index ?? 0
  const index = current - (history.state?.idx ?? 0) - 1
  const entry = entries.find((entry) => entry.index === index)
  if (!entry?.url) return false
  const source = new URL(entry.url)
  if (
    source.origin !== location.origin ||
    (source.pathname !== "/" && source.pathname !== "/demo-signup") ||
    source.search === "?=demo"
  )
    return false
  history.go(index - current)
  return true
}
