// The module-level reads of the web wallet's current session (ZKM-1687): the `session()` accessor
// of `session/session`, under any name, and `openedSession.get()` outside React.
const SOURCE = String.raw`["'](?:[^"']*/)?session/session["']|["']\./session["']`
const STATIC = new RegExp(String.raw`import\s*\{([^}]*)\}\s*from\s*(?:${SOURCE})`, "g")
const DYNAMIC = new RegExp(String.raw`\{([^}]*)\}\s*=\s*await\s+import\(\s*(?:${SOURCE})\s*\)`, "g")
const MODULE = new RegExp(
  String.raw`import\s*\*\s*as\s+(\w+)\s+from\s*(?:${SOURCE})|(\w+)\s*=\s*await\s+import\(\s*(?:${SOURCE})\s*\)`,
  "g",
)
const IMPORTED = String.raw`\(\s*await\s+import\(\s*(?:${SOURCE})\s*\)\s*\)`
/** What follows each export's name in a read: the accessor's call, the opened session's get. */
const READS = { session: String.raw`\s*\(\s*\)`, openedSession: String.raw`\s*\.\s*get\s*\(\s*\)` }
const UNQUALIFIED = String.raw`(?<!\.\s*)(?<!\w)`

/** The local names `text` binds to `export`, by static import or destructured dynamic import. */
function boundNames(text, exported) {
  const names = []
  const aliases = [
    [STATIC, new RegExp(String.raw`^${exported}(?:\s+as\s+(\w+))?$`)],
    [DYNAMIC, new RegExp(String.raw`^${exported}(?:\s*:\s*(\w+))?$`)],
  ]
  for (const [pattern, alias] of aliases)
    for (const [, list] of text.matchAll(pattern))
      for (const part of list.split(",")) {
        const name = alias.exec(part.trim())
        if (name) names.push(name[1] ?? exported)
      }
  return names
}

/** The local names `text` binds to the `session` export. */
export const sessionNames = (text) => boundNames(text, "session")

/** The local names `text` binds to the whole module, by namespace import or dynamic import. */
const moduleNames = (text) => [...text.matchAll(MODULE)].map((m) => m[1] ?? m[2])

const count = (text, pattern) => text.match(new RegExp(pattern, "g"))?.length ?? 0

/** How many times `text` reads the current session; the module that defines them counts none. */
export function sessionCalls(text) {
  if (/export const openedSession\b/.test(text)) return 0
  const modules = [...moduleNames(text).map((name) => UNQUALIFIED + name), IMPORTED]
  let reads = 0
  for (const [exported, read] of Object.entries(READS)) {
    for (const name of boundNames(text, exported)) reads += count(text, UNQUALIFIED + name + read)
    for (const ns of modules)
      reads += count(text, String.raw`${ns}\s*\.\s*${exported}${read}`)
  }
  return reads
}
