// Reads of page singletons (ZKM-1778): accessors that hand out one page-wide config, contract
// service, wallet or memoized chain read instead of taking it from the page or the session. A read
// is any value use of the accessor's local name: a call, or passing the function on. Tests:
// `node --test scripts/pageSingletons.test.mjs`.
import ts from "typescript"

const isTest = (f) => /\/(test|e2e)\/|\.(test|spec)\.tsx?$/.test(f)

/** A non-test source file the page-singleton check reads. */
export const isSingletonScope = (f) =>
  /^packages\/(web-wallet\/(src|scripts)|front-core\/src|passkey-web\/src)\/.*\.tsx?$/.test(f) &&
  !f.endsWith(".d.ts") &&
  !isTest(f)

// A module by its path under its package's `src/`. A relative import names it by any path that
// ends in its file name; the export name tells modules apart.
const relative = (name) => String.raw`\.\.?/(?:[^"']*/)?${name}`
const wallet = (path) => relative(path.split("/").at(-1))
/** A front-core module, also through its package and the barrel of its directory. */
const frontCore = (path) => {
  const [dir, base] = path.split("/").slice(-2)
  return String.raw`@obsidion/front-core(?:/[^"']*)?|${relative(base)}|${relative(dir)}(?:/index)?`
}

const ENV = wallet("config/env")
const TUPLE = wallet("config/oxideTuple")
const SAVINGS = wallet("features/savings/savingsGateway")
const FEE = wallet("features/withdraw/withdrawalFee")
/** Each accessor's export name, with the modules that export it. */
const ACCESSORS = {
  getConfig: ENV,
  getContractServiceOptions: ENV,
  fetchLiveProfilePortal: ENV,
  useContractServiceContext: frontCore("contexts/useContractServiceContext"),
  activeRollup: wallet("platform/storage/rollupStorage"),
  pageWallet: wallet("platform/wallet"),
  activeTabSince: wallet("platform/activeTabSince"),
  getActiveGenerationNode: frontCore("core/activeGenerationNode"),
  getNodeApiKey: frontCore("core/nodeApiKey"),
  // The memoized chain reads and the page-wide reads over them, until the page reads hold them.
  getOxideTuple: TUPLE,
  getOxideDeployment: TUPLE,
  getFeeTokenBridgeTuple: TUPLE,
  getDeploymentTable: TUPLE,
  getSipaDeploymentTable: TUPLE,
  getRetiredRollupSources: TUPLE,
  getOtherManifestSources: TUPLE,
  getManifestBridges: TUPLE,
  getManifestDeployments: TUPLE,
  getPortalTuple: TUPLE,
  oxideEnvFor: TUPLE,
  getSkySavings: SAVINGS,
  getSavingsTuple: SAVINGS,
  prefetchLiveSavingsApy: SAVINGS,
  useLiveSavingsApy: SAVINGS,
  useSavingsAvailable: SAVINGS,
  activeWithdrawalExecutor: FEE,
  activeWithdrawalFee: FEE,
  useActiveWithdrawalFee: FEE,
  currentTxAmountCap: wallet("features/token/oxideToken"),
}

const isAccessor = (name) => Object.hasOwn(ACCESSORS, name)
const exports = (specifier) =>
  Object.keys(ACCESSORS).filter((name) =>
    new RegExp(String.raw`^(?:${ACCESSORS[name]})(?:\.tsx?|\.js)?$`).test(specifier),
  )

const FUNCTIONS = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
])
// Nodes whose `let`, `const`, class and function declarations stay inside them.
const BLOCKS = new Set([
  ts.SyntaxKind.SourceFile,
  ts.SyntaxKind.Block,
  ts.SyntaxKind.CaseBlock,
  ts.SyntaxKind.ModuleBlock,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.CatchClause,
  ts.SyntaxKind.ClassExpression,
])

// `getConfig<T>` and a class's `extends` clause are expressions with type arguments.
const isType = (node) =>
  (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node)

const isExported = (node) => node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)

const unparen = (node) =>
  node && ts.isParenthesizedExpression(node) ? unparen(node.expression) : node

/** The specifier of `import("...")`, if `node` is one. */
function importCall(node) {
  node = unparen(node)
  if (!node || !ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword)
    return
  const [specifier] = node.arguments
  if (specifier && ts.isStringLiteralLike(specifier)) return specifier.text
}

/** The specifier of `await import("...")`, if `node` is one. */
const awaitedModule = (node) => {
  node = unparen(node)
  return node && ts.isAwaitExpression(node) ? importCall(node.expression) : undefined
}

/** The specifier whose module a `.then` callback `fn` receives, as in `import("...").then(fn)`. */
function thenModule(fn) {
  const call = fn.parent
  if (!ts.isCallExpression(call) || call.arguments[0] !== fn) return
  const callee = call.expression
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "then")
    return importCall(callee.expression)
}

/** Each identifier a binding name or pattern declares. */
function bound(name, found = []) {
  if (ts.isIdentifier(name)) found.push(name)
  else
    for (const element of name.elements)
      if (!ts.isOmittedExpression(element)) bound(element.name, found)
  return found
}

/**
 * The declarations in `source`, by scope node, then name. A binding is `{ accessor }`, a module
 * namespace `{ module }`, a name destructured from a namespace `{ from, key }`, or `{}`.
 */
function scopes(source) {
  const declared = new Map()
  const declare = (scope, id, binding = {}) => {
    if (!declared.has(scope)) declared.set(scope, new Map())
    declared.get(scope).set(id.text, binding)
  }
  /** Declares the names `name` binds to `module`, to members of the namespace `from`, or to none. */
  const bind = (scope, name, { module, from, top }) => {
    if (ts.isIdentifier(name)) {
      const accessor = top && isExported(top) && isAccessor(name.text) ? name.text : undefined
      return declare(scope, name, module ? { module } : accessor ? { accessor } : {})
    }
    for (const element of name.elements) {
      if (ts.isOmittedExpression(element)) continue
      const key = (element.propertyName ?? element.name).text
      if (!ts.isObjectBindingPattern(name) || !ts.isIdentifier(element.name) || !key)
        for (const id of bound(element.name)) declare(scope, id)
      else if (module)
        declare(scope, element.name, exports(module).includes(key) ? { accessor: key } : {})
      else declare(scope, element.name, from ? { from, key } : {})
    }
  }
  const visit = (node, block, fn) => {
    if (isType(node)) return
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      if (!clause || clause.isTypeOnly) return
      const names = exports(node.moduleSpecifier.text)
      if (clause.name) declare(source, clause.name)
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings))
        declare(source, bindings.name, { module: node.moduleSpecifier.text })
      else if (bindings)
        for (const element of bindings.elements) {
          const key = (element.propertyName ?? element.name).text
          if (!element.isTypeOnly)
            declare(source, element.name, names.includes(key) ? { accessor: key } : {})
        }
      return
    }
    if (ts.isVariableDeclarationList(node)) {
      const scope = node.flags & ts.NodeFlags.BlockScoped ? block : fn
      const top = node.parent.parent === source ? node.parent : undefined
      for (const { name, initializer } of node.declarations) {
        const from = initializer && ts.isIdentifier(initializer) ? initializer : undefined
        bind(scope, name, { module: awaitedModule(initializer), from, top })
      }
    } else if (ts.isCatchClause(node) && node.variableDeclaration)
      for (const id of bound(node.variableDeclaration.name)) declare(node, id)
    else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      const exported = node.parent === source && isExported(node) && isAccessor(node.name.text)
      declare(block, node.name, exported ? { accessor: node.name.text } : {})
    }
    if ((ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name)
      declare(node, node.name)
    if (FUNCTIONS.has(node.kind))
      node.parameters.forEach(({ name }, i) =>
        bind(node, name, { module: i === 0 ? thenModule(node) : undefined }),
      )
    const inner = FUNCTIONS.has(node.kind) || BLOCKS.has(node.kind) ? node : block
    // A body's `var`s live in the body, so a parameter default never sees them.
    const body = !FUNCTIONS.has(node.kind)
      ? fn
      : node.body && ts.isBlock(node.body)
      ? node.body
      : node
    ts.forEachChild(node, (child) => visit(child, inner, body))
  }
  visit(source, source, source)
  return declared
}

/** Whether identifier `id` reads a value, rather than naming a declaration, key or member. */
function isReference(id) {
  const parent = id.parent
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === id
  // A closing tag repeats its opening tag, and a lowercase tag names an element, not a value.
  if (ts.isJsxClosingElement(parent)) return false
  if (ts.isJsxOpeningLikeElement(parent) && parent.tagName === id) return !/^[a-z]/.test(id.text)
  if (ts.isExportSpecifier(parent))
    return !parent.parent.parent.moduleSpecifier && (parent.propertyName ?? parent.name) === id
  if (
    (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) &&
    parent.label === id
  )
    return false
  return parent.name !== id && parent.propertyName !== id
}

/**
 * How many times `text` reads each page singleton, by accessor; accessors it never reads are
 * absent. A read is a use of a name bound to the accessor, a namespace's member of that name, or
 * that member of an inline `await import()`. The module that exports an accessor counts its own
 * uses. `getInstance` counts every `.getInstance` read, whatever holds the class.
 */
export function singletonReads(text, file = "source.ts") {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const declared = scopes(source)
  const resolve = (id) => {
    for (let node = id; node; node = node.parent) {
      const binding = declared.get(node)?.get(id.text)
      if (binding) return binding
    }
  }
  const accessorOf = (binding) => {
    if (binding?.from === undefined) return binding?.accessor
    const { module } = resolve(binding.from) ?? {}
    return module !== undefined && exports(module).includes(binding.key) ? binding.key : undefined
  }
  const reads = {}
  const add = (accessor) => {
    if (accessor) reads[accessor] = (reads[accessor] ?? 0) + 1
  }
  const visit = (node) => {
    if (isType(node)) return
    if (ts.isImportDeclaration(node)) return
    if (ts.isIdentifier(node) && isReference(node)) add(accessorOf(resolve(node)))
    const member = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined
    if (member !== undefined) {
      if (member === "getInstance") add(member)
      const holder = node.expression
      const module = ts.isIdentifier(holder) ? resolve(holder)?.module : awaitedModule(holder)
      if (module !== undefined && exports(module).includes(member)) add(member)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return reads
}
