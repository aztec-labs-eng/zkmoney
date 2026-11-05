// Module state in the wallet packages: a top-level `let`, a top-level `const` holding a `new`
// object or a store, a class's static instance, and a static field the module writes. Such state
// lives as long as the page, so each declaration needs an owner in
// `scripts/module-state-baseline.txt` until it moves into the page or a session.
// Tests: `node --test scripts/moduleState.test.mjs`.
import ts from "typescript"

const PACKAGES = ["front-core", "web-wallet"]
const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)
const EXCLUDED =
  /\/(storageMigrations|dev|profiling)\/|^packages\/front-core\/src\/engine\/(store|runtime)\.ts$/

/** A non-test source file the module-state check reads. */
export const isModuleScope = (f) =>
  PACKAGES.some((p) => f.startsWith(`packages/${p}/src/`)) &&
  /\.tsx?$/.test(f) &&
  !f.endsWith(".d.ts") &&
  !isTest(f) &&
  !EXCLUDED.test(f)

// A collection or a store is module state whatever its name. Another `new` object is a constant when
// its name is SCREAMING_CASE. A literal is state when the module writes into it or it holds a
// collection or a store.
const COLLECTIONS = new Set(["Map", "Set", "WeakMap", "WeakSet"])
const STORES = new Set(["createExternalState", "memoryStore", "persistentStore"])
const CONSTANT = /^[A-Z][A-Z0-9_]*$/
const INSTANCE = /^#?instances?$/

const calleeName = (callee) =>
  ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && callee.name.text

/** `node` without the parentheses, `as`, `satisfies`, `!` and casts around it. */
function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node))
  )
    node = node.expression
  return node
}

// Members that read a plain value off a collection or a store.
const PLAIN_READS = new Set(["get", "has", "size", "keys", "values", "entries", "forEach"])

const createsState = (node) =>
  (ts.isNewExpression(node) && COLLECTIONS.has(calleeName(node.expression))) ||
  (ts.isCallExpression(node) && STORES.has(calleeName(node.expression)))

/**
 * Whether a member chain such as `new Map().set(k, v)` or `memoryStore(x).readonly` starts from a
 * collection or a store (`root`), and whether it keeps it: no plain read such as `.get()` on the
 * way.
 */
function chain(node) {
  let plain = false
  node = unwrap(node)
  while (node) {
    if (ts.isCallExpression(node) && !STORES.has(calleeName(node.expression)))
      node = unwrap(node.expression)
    else if (ts.isPropertyAccessExpression(node)) {
      plain ||= PLAIN_READS.has(node.name.text)
      node = unwrap(node.expression)
    } else break
  }
  const root = !!node && createsState(node)
  return { root, keeps: root && !plain }
}

/** Whether `node` keeps, outside a function or a spread, a collection or a store. */
function holdsCollection(node) {
  node = unwrap(node)
  if (!node || ts.isFunctionLike(node) || ts.isClassLike(node)) return false
  if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) return false
  const { root, keeps } = chain(node)
  if (root) return keeps
  return ts.forEachChild(node, holdsCollection) ?? false
}

const GLOBAL_WRITES = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
])

/**
 * For `globalThis.x = value` or `globalThis[k] ??= value`: the target's name, and whether the value
 * is state.
 */
function globalWrite(node) {
  node = unwrap(node)
  if (!node || !ts.isBinaryExpression(node) || !GLOBAL_WRITES.has(node.operatorToken.kind)) return
  const target = unwrap(node.left)
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return
  const holder = unwrap(target.expression)
  if (!ts.isIdentifier(holder) || holder.text !== "globalThis") return
  const key = ts.isPropertyAccessExpression(target)
    ? `.${target.name.text}`
    : `[${target.argumentExpression.getText().replace(/\s+/g, "")}]`
  const value = unwrap(node.right)
  return { name: `globalThis${key}`, state: ts.isNewExpression(value) || holdsCollection(value) }
}

const MUTATORS = new Set([
  "push",
  "splice",
  "pop",
  "shift",
  "unshift",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
])
// A static field may hold a collection, so its `set`, `add`, `delete` and `clear` write into it.
const COLLECTION_MUTATORS = new Set(["set", "add", "delete", "clear"])

/** The class whose static member or static block holds `self`, the `this` it reads, if any. */
function staticThis(self) {
  let node = self.parent
  while (
    node &&
    (ts.isArrowFunction(node) || !(ts.isFunctionLike(node) || ts.isClassElement(node)))
  )
    node = node.parent
  const isStatic =
    node &&
    (ts.isClassStaticBlockDeclaration(node) ||
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword))
  return isStatic && ts.isClassLike(node.parent) ? node.parent.name?.text : undefined
}

/** The identifier a member chain such as `a.b[0]` starts from. */
function root(node) {
  node = unwrap(node)
  while (node && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)))
    node = unwrap(node.expression)
  return node && ts.isIdentifier(node) ? node : undefined
}

/** Each identifier a binding name or pattern declares. */
function bound(name, found = []) {
  if (ts.isIdentifier(name)) found.push(name.text)
  else
    for (const element of name.elements)
      if (!ts.isOmittedExpression(element)) bound(element.name, found)
  return found
}

/** Whether the scope `node` declares `name`, hiding the module's binding inside it. */
function declares(node, name) {
  const list = (declarations) => declarations.some((d) => bound(d.name).includes(name))
  if (ts.isFunctionLike(node) && node.parameters?.some((p) => bound(p.name).includes(name)))
    return true
  if (ts.isCatchClause(node)) return !!node.variableDeclaration && list([node.variableDeclaration])
  if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node))
    return (
      !!node.initializer &&
      ts.isVariableDeclarationList(node.initializer) &&
      list(node.initializer.declarations)
    )
  if (!ts.isBlock(node) && !ts.isCaseClause(node) && !ts.isDefaultClause(node)) return false
  return node.statements.some((statement) =>
    ts.isVariableStatement(statement)
      ? list(statement.declarationList.declarations)
      : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
        statement.name?.text === name,
  )
}

/**
 * The module's own bindings that `source` writes into (pushes, assignments, deletes), and the
 * static fields it writes, as `Class.field`.
 */
function writtenNames(source) {
  const names = new Set()
  const statics = new Set()
  const write = (target, collection = false) => {
    for (let node = unwrap(target); node && ts.isPropertyAccessExpression(node); ) {
      const holder = unwrap(node.expression)
      const owner = ts.isIdentifier(holder)
        ? holder.text
        : holder.kind === ts.SyntaxKind.ThisKeyword && staticThis(holder)
      if (owner) statics.add(`${owner}.${node.name.text}`)
      node = holder
    }
    const id = !collection && root(target)
    if (!id) return
    for (let node = id.parent; node !== source; node = node.parent)
      if (declares(node, id.text)) return
    names.add(id.text)
  }
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text))
        write(callee.expression)
      if (ts.isPropertyAccessExpression(callee) && COLLECTION_MUTATORS.has(callee.name.text))
        write(callee.expression, true)
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.getText().replace(/\s+/g, "") === "Object.assign"
      )
        write(node.arguments[0])
    }
    const member = (target) => {
      target = unwrap(target)
      if (target && (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)))
        write(target)
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      member(node.left)
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      member(node.operand)
    if (ts.isDeleteExpression(node)) member(node.expression)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { names, statics }
}

/**
 * Whether a `const` named `name` holding `init` is module state: a `new` object, a chain on a
 * collection or a store without a plain read (`memoryStore(...).readonly`), a literal the module
 * writes into or that holds a collection or a store, or a global assigned state.
 */
function holdsState(name, init, written) {
  let node = unwrap(init)
  if (node && (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)))
    return written.has(name) || holdsCollection(node)
  const global = globalWrite(node)
  if (global) return global.state || written.has(name)
  if (node && ts.isNewExpression(node))
    return COLLECTIONS.has(calleeName(node.expression)) || !CONSTANT.test(name)
  return chain(node).keeps
}

/**
 * The module-state declarations in `text`, by name; a destructuring pattern is named by its text
 * without spaces, and a static field is `<Class>.<field>`.
 */
export function moduleDecls(text, file = "module.ts") {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const names = []
  const { names: written, statics } = writtenNames(source)
  for (const statement of source.statements) {
    const global = ts.isExpressionStatement(statement) && globalWrite(statement.expression)
    if (global?.state) names.push(global.name)
    if (!ts.isVariableStatement(statement)) continue
    if (statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
    for (const { name, initializer } of statement.declarationList.declarations) {
      const text = name.getText(source).replace(/\s+/g, "")
      if (!isConst || holdsState(text, initializer, written)) names.push(text)
    }
  }
  const visit = (node) => {
    if (ts.isClassLike(node))
      for (const member of node.members) {
        if (!ts.isPropertyDeclaration(member)) continue
        if (!member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)) continue
        const field = member.name.getText(source)
        const owner = node.name?.text ?? "(class)"
        if (INSTANCE.test(field) || statics.has(`${owner}.${field}`))
          names.push(`${owner}.${field.replace("#", "")}`)
      }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return names
}
