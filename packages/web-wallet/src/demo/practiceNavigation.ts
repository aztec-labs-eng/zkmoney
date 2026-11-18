interface Entry {
  index: number
  url?: string
}

const enteredFromSignup = typeof location !== "undefined" && location.hash === "#from-signup"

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

export function practiceSignupReturn() {
  if (!enteredFromSignup) return false
  const navigation = browserNavigation()
  const entries = navigation?.entries() ?? []
  const current = navigation?.currentEntry.index ?? 0
  const index = current - (history.state?.idx ?? 0) - 1
  const entry = entries.find((entry) => entry.index === index)
  const sourceUrl = entry?.url || document.referrer
  if (!sourceUrl) return false
  const source = new URL(sourceUrl)
  if (
    source.origin !== location.origin ||
    (source.pathname !== "/" && source.pathname !== "/demo-signup") ||
    source.search === "?=demo"
  )
    return false
  if (entry?.url) history.go(index - current)
  else location.assign(source.href)
  return true
}
