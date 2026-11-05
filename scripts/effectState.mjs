// Effect state in the web wallet's views (ZKM-1720): each `useEffect` or `useLayoutEffect` call
// (E), and each `useState` whose name says it holds async work (A, a heuristic). Both belong in
// engine stores and screen flows; `scripts/effect-state-baseline.txt` holds the count per file.
// Tests: `node --test scripts/effectState.test.mjs`.
import ts from "typescript"

const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)

/** A non-test web-wallet source file outside `dev/`. */
export const isEffectScope = (f) =>
  f.startsWith("packages/web-wallet/src/") &&
  !f.startsWith("packages/web-wallet/src/dev/") &&
  /\.tsx?$/.test(f) &&
  !f.endsWith(".d.ts") &&
  !isTest(f)

// The names of a `useState` that holds async work; any name ending in `Error` counts too.
const ASYNC_NAMES = new Set([
  "busy",
  "error",
  "loading",
  "checking",
  "claiming",
  "probed",
  "lookup",
  "refusal",
  "run",
  "result",
  "pending",
  "submitting",
  "sending",
  "saving",
  "failed",
  "failure",
  "notice",
  "status",
  "state",
  "advice",
  "installFailed",
  "copyFailed",
])
const isAsyncName = (name) => ASYNC_NAMES.has(name) || /Error$/.test(name)

/** The local names `source` binds to React: each named import by its hook, and the module. */
function reactBindings(source) {
  const hooks = new Map()
  const modules = new Set()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "react") continue
    const clause = statement.importClause
    if (!clause || clause.isTypeOnly) continue
    if (clause.name) modules.add(clause.name.text)
    const bindings = clause.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) modules.add(bindings.name.text)
    else if (bindings)
      for (const element of bindings.elements) {
        const hook = (element.propertyName ?? element.name).text
        if (element.isTypeOnly) continue
        if (hook === "default") modules.add(element.name.text)
        else hooks.set(element.name.text, hook)
      }
  }
  return { hooks, modules }
}

/** The React hook that `callee` names, through a named import or the module, if any. */
function hookOf(callee, { hooks, modules }) {
  if (ts.isIdentifier(callee)) return hooks.get(callee.text)
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    modules.has(callee.expression.text)
  )
    return callee.name.text
}

const EFFECTS = new Set(["useEffect", "useLayoutEffect"])

/** `node` without the parentheses, `as`, `satisfies` and `!` around it. */
function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression
  return node
}

/** How many effects (`effect`) and async-state `useState`s (`state`) `text` holds. */
export function effectState(text, file = "view.tsx") {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const react = reactBindings(source)
  let effect = 0
  let state = 0
  const visit = (node) => {
    if (ts.isCallExpression(node) && EFFECTS.has(hookOf(node.expression, react))) effect++
    const init = ts.isVariableDeclaration(node) && node.initializer && unwrap(node.initializer)
    if (
      init &&
      ts.isArrayBindingPattern(node.name) &&
      ts.isCallExpression(init) &&
      hookOf(init.expression, react) === "useState"
    ) {
      const first = node.name.elements[0]
      if (
        first &&
        ts.isBindingElement(first) &&
        ts.isIdentifier(first.name) &&
        isAsyncName(first.name.text)
      )
        state++
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { effect, state }
}
