// The one criterion for code migrated to the wallet's rules (internal-docs/conventions/wallet-architecture.md):
// ESLint rules plus the repo's Prettier format, reported by one `eslint` run. Each package passes the paths it has
// migrated; a slice grows those lists and never weakens the rules.
import { readFileSync } from "node:fs"
import path from "node:path"
import js from "@eslint/js"
import prettier from "eslint-plugin-prettier"
import reactHooks from "eslint-plugin-react-hooks"
import tseslint from "typescript-eslint"
import { repoPath, storeSites } from "./legacyStores.mjs"

// A rejection handler swallows when its body is empty, or when it only yields a value without
// reading its error (local/no-swallow). `(e) => e` hands the error on.
const HANDLERS = [
  "CallExpression[callee.property.name='catch'] > :matches(ArrowFunctionExpression, FunctionExpression)",
  "CallExpression[callee.property.name='then'] > :matches(ArrowFunctionExpression, FunctionExpression):nth-child(2)",
]
const SWALLOWED = "Convert, show or rethrow the error, or log it with bestEffort, instead of dropping it."
const VALUE = /^(Literal|Identifier|MemberExpression|ObjectExpression|ArrayExpression|TemplateLiteral)$/
const NO_SWALLOW = [
  ...HANDLERS.map((handler) => ({
    selector: `${handler}[body.type='BlockStatement'][body.body.length=0]`,
    message: SWALLOWED,
  })),
  // `no-empty` lets a comment fill a catch.
  {
    selector: "CatchClause > BlockStatement.body[body.length=0]",
    message: "Log the error with bestEffort or bestEffortSync, instead of leaving the catch empty.",
  },
]
const THROWN = "Throw a WalletError with a code from the closed set, not another Error class."
const BUILTIN_ERRORS =
  "/^(Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError|AggregateError|DOMException)$/"
// Wallet code throws only WalletError, so with the debt rules the ban covers every class named
// `…Error`, an sdk subclass among them. Lower packages throw their own typed errors. The rule runs
// without type information, so it matches the name.
const ERROR_CLASSES = String.raw`/^(?!WalletError$)(([A-Z]\w*)?Error|DOMException)$/`
// A throw, or a rejection through `Promise.reject` or a `reject` callback, of an error `names`
// matches.
const noThrow = (names) =>
  [
    "ThrowStatement",
    "CallExpression[callee.name='reject']",
    "CallExpression[callee.property.name='reject']",
  ].flatMap((site) =>
    ["NewExpression", "CallExpression"].map((made) => ({
      selector: `${site} > ${made}:matches([callee.name=${names}], [callee.property.name=${names}])`,
      message: THROWN,
    })),
  )
const NO_MODULE_MOCKS = {
  selector: "CallExpression[callee.object.name='vi'][callee.property.name=/^(mock|doMock)$/]",
  message: "Pass an in-memory fake of the module's public interface, instead of mocking the module.",
}
// A negated matcher asserts absence, as a privacy check does, so it pins no wording.
const MATCHER =
  "CallExpression[callee.property.name=/^(toBe|toEqual|toStrictEqual|toContain|toContainEqual|toMatch|toMatchObject|toThrow|toThrowError|toHaveProperty|toHaveTextContent)$/]" +
  ":not([callee.object.property.name='not'])"
// `expect.objectContaining(…)` and its kin; `expect.not.…` is negated.
const ASYMMETRIC =
  "CallExpression[callee.object.name='expect'][callee.property.name=/^(objectContaining|arrayContaining|stringContaining|stringMatching)$/]"
const COPY = "Assert through the constant or error code that owns this copy, not a literal string."
const copy = (target) => ({
  selector: [MATCHER, ASYMMETRIC]
    .flatMap((m) => [`${m} > ${target}`, `${m} > :matches(ObjectExpression, ArrayExpression) ${target}`])
    .join(", "),
  message: COPY,
})
// A case-insensitive pattern with a word in it, a run of three letters that starts after no `/`,
// matches wording. So it pins copy under `not` too: a privacy check, a code, a hex value or a path
// matches exactly.
const TEXT_MATCHER = "CallExpression[callee.property.name=/^(toMatch|toHaveTextContent|stringMatching)$/]"
const WORDING = String.raw`Literal[regex.flags=/i/][regex.pattern=/(^|[^\x2fA-Za-z])[A-Za-z]{3}/]`
// Prose is a literal with a space.
const NO_COPY = [
  copy("Literal[value=/\\s/]"),
  copy("Literal[regex.pattern=/ /]"),
  copy("TemplateLiteral:has(TemplateElement[value.raw=/\\s/])"),
  { selector: `${TEXT_MATCHER} > ${WORDING}`, message: COPY },
]
const COPY_ATTR = "JSXAttribute[name.name=/^(title|label|placeholder|aria-label|alt)$/]"
// Preamble "Storage": only platform storage touches browser storage or walletStorage's copy.
const STORAGE = "Keep this data in a persistent store on the Database, or use the platform storage helpers."
const STORAGE_GLOBALS = ["localStorage", "sessionStorage", "indexedDB"]
const STORAGE_IMPORTS = {
  group: ["**/walletStorage", "**/walletStorage.js"],
  importNames: ["walletStorage"],
  message: STORAGE,
}
const EMITTER_IMPORTS = {
  group: ["eventemitter3", "**/GlobalEventEmitter"],
  message: "Replace the event emitter with a store that readers subscribe to.",
}
const NO_STORAGE_IMPORT = { selector: "ImportExpression[source.value=/walletStorage/]", message: STORAGE }
const STORAGE_RULES = {
  "no-restricted-globals": ["error", ...STORAGE_GLOBALS.map((name) => ({ name, message: STORAGE }))],
  "no-restricted-properties": [
    "error",
    ...["window", "globalThis", "self"].flatMap((object) =>
      STORAGE_GLOBALS.map((property) => ({ object, property, message: STORAGE })),
    ),
  ],
}
// The effect debt rule finds React's effect hooks by their import from react, so no module hands
// them on under another name.
const HOOKS = "/^(useState|useReducer|useEffect|useLayoutEffect|useInsertionEffect)$/"
// A local binding handed on: a hook, or React itself under its usual name.
const HANDED_ON = "/^(React|useState|useReducer|useEffect|useLayoutEffect|useInsertionEffect)$/"
const HOOK_ALIAS = "Import React's state and effect hooks from react where you call them, and never re-export or alias them."
const hookBan = (selector) => ({
  selector,
  message: HOOK_ALIAS,
})
const NO_HOOK_REEXPORT = [
  hookBan("ExportAllDeclaration[source.value='react']"),
  hookBan("ExportNamedDeclaration[source.value='react'] > ExportSpecifier[local.name='default']"),
  hookBan(`ExportSpecifier[local.name=${HANDED_ON}]`),
  hookBan(`ExportDefaultDeclaration > Identifier.declaration[name=${HANDED_ON}]`),
  hookBan(`VariableDeclarator > Identifier.init[name=${HANDED_ON}]`),
  hookBan(`VariableDeclarator > MemberExpression.init[property.name=${HOOKS}]`),
  hookBan(`VariableDeclarator[init.type='Identifier'] > ObjectPattern.id > Property[key.name=${HOOKS}]`),
]
// Style the wallet guidelines do not ask for.
const STYLE_OFF = Object.fromEntries(
  ["no-useless-escape", "no-var", "prefer-const", "prefer-rest-params", "prefer-spread"].map((rule) => [
    rule,
    "off",
  ]),
)
// The hook ban and the debt rules cover a package's whole source, migrated or not.
const SOURCE = ["src/**/*.{ts,tsx,js,mjs}"]

// Debt the slices remove (preamble "Lint and format"). Each existing case carries
// `// eslint-disable-next-line <rule> -- ZKM-<n>` naming the issue that removes it.
const SINGLETON = "Take this page-wide value from the Page or Session you were given, not from its module (ZKM-1778)."
// A module by its file name, through any relative path.
const relative = (name) => `^\\.\\.?/(?:.*/)?${name}(?:\\.[jt]sx?)?$`
const frontCore = (dir, name) =>
  `^@obsidion/front-core(?:/.*)?$|${relative(name)}|^\\.\\.?/(?:.*/)?${dir}(?:/index)?(?:\\.[jt]sx?)?$`
const PAGE_READS = {
  [relative("env")]: ["getConfig", "getContractServiceOptions", "fetchLiveProfilePortal"],
  [frontCore("contexts", "useContractServiceContext")]: ["useContractServiceContext"],
  [relative("rollupStorage")]: ["activeRollup"],
  [relative("wallet")]: ["pageWallet"],
  [relative("activeTabSince")]: ["activeTabSince"],
  [frontCore("core", "activeGenerationNode")]: ["getActiveGenerationNode"],
  [frontCore("core", "nodeApiKey")]: ["getNodeApiKey"],
  // The memoized chain reads and the page-wide reads over them.
  [relative("oxideTuple")]: [
    "getOxideTuple",
    "getOxideDeployment",
    "getFeeTokenBridgeTuple",
    "getDeploymentTable",
    "getSipaDeploymentTable",
    "getRetiredRollupSources",
    "getOtherManifestSources",
    "getManifestBridges",
    "getManifestDeployments",
    "getPortalTuple",
    "oxideEnvFor",
  ],
  [relative("oxideToken")]: ["currentTxAmountCap"],
}
// The page's static instance, through any import of the class.
const PAGE_STATICS = { "^@obsidion/(sdk|contracts)(?:/.*)?$": { ContractService: "getInstance" } }
// A view reads a service's status, never its value: the flow it starts awaits the value.
const HELD_SERVICE = "Read the service's status with serviceStatus, and let the flow await its value with ready()."
const RESOURCE_HOOK = /^@obsidion\/front-core(\/.*)?$|\/useResource(\.[jt]sx?)?$/
const EFFECT = "Move this effect's work into a screen flow, a runtime task or a store."
const EFFECT_HOOKS = ["useEffect", "useLayoutEffect", "useInsertionEffect"]
const DOM_EFFECTS = "^(useDomEffect|useDomLayoutEffect)$"
const MODULE = "Keep this state in a store that the Page or the Session builds, not at module level."
const TOP = ["Program", "Program > ExportNamedDeclaration"]
const DEFAULT = "Program > ExportDefaultDeclaration"
// A collection, a store, or an instance of a class that holds state: not a value builtin.
const VALUE_CLASSES = "/^(TextEncoder|TextDecoder|URL|RegExp|Date|Error|\\w+Array|ArrayBuffer|DataView)$/"
const HELD = [
  `NewExpression[callee.type='Identifier'][callee.name=/^[A-Z]/]:not([callee.name=${VALUE_CLASSES}])`,
  "CallExpression[callee.name=/^(memoryStore|persistentStore)$/]",
]
// A const typed read-only, or a `memoryStore(…).readonly` sentinel, is not state.
const STATE_CONST =
  "VariableDeclarator:not([id.typeAnnotation.typeAnnotation.typeName.name=/^(ReadonlySet|ReadonlyMap|ReadonlyArray|Readonly)$/])" +
  ":not([id.typeAnnotation.typeAnnotation.operator='readonly'])" +
  ":not([init.type='MemberExpression'][init.property.name='readonly'])"
// An array or object that starts empty, which only a later write fills.
const EMPTY = ["ArrayExpression[elements.length=0]", "ObjectExpression[properties.length=0]"]
const moduleState = (selector) => ({ selector, message: MODULE })
const DEBT_SYNTAX = [
  ...TOP.map((top) => moduleState(`${top} > VariableDeclaration[kind=/^(let|var)$/][declare!=true]`)),
  // Held anywhere in the initializer but inside a function.
  ...TOP.flatMap((top) =>
    HELD.map((held) =>
      moduleState(`${top} > VariableDeclaration[kind='const'] > ${STATE_CONST} ${held}:not(:function ${held})`),
    ),
  ),
  ...TOP.map((top) =>
    moduleState(`${top} > VariableDeclaration[kind='const'] > ${STATE_CONST} > MemberExpression.init[property.name='instance']`),
  ),
  ...TOP.flatMap((top) =>
    EMPTY.flatMap((empty) => [
      moduleState(`${top} > VariableDeclaration[kind='const'] > ${STATE_CONST} > ${empty}.init`),
      moduleState(`${top} > VariableDeclaration[kind='const'] > ${STATE_CONST} > :matches(TSAsExpression, TSSatisfiesExpression).init > ${empty}.expression`),
    ]),
  ),
  ...HELD.map((held) => moduleState(`${DEFAULT} > ${held}`)),
  moduleState("PropertyDefinition[static=true][readonly!=true]"),
  moduleState("PropertyDefinition[static=true][key.name=/^instances?$/]"),
  ...HELD.map((held) => moduleState(`PropertyDefinition[static=true] > ${held}.value`)),
  // `globalThis.x`, `globalThis.a.b` or `(globalThis as T).x`.
  moduleState("AssignmentExpression > MemberExpression.left:has(Identifier[name='globalThis'])"),
  {
    selector: `ImportExpression[source.value=/\\/(${["env", "oxideTuple", "rollupStorage", "wallet", "activeTabSince", "oxideToken"].join("|")})(\\.[jt]sx?)?$/]`,
    message: SINGLETON,
  },
]

// The tagged disables cover every package file; the session rule skips the test directories.
const PACKAGE = ["**/*.{ts,tsx,js,mjs}"]
const TESTS = ["test/**", "e2e/**"]
// Build and test output a package may hold untracked.
const OUTPUT = [
  ...["dist", "dest", "coverage", "storybook-static"],
  ...["test-results", "playwright-report", "test-artifacts"],
].map((dir) => `${dir}/**`)
const CURRENT = "Pass in the session this code runs in, instead of reading the page's current one through current.open."
const STORE = "Move the records kept in {{channel}} into a persistent store on the Database."
const LISTENERS =
  "Write what happened to a Store that readers subscribe to, or build a live Store with liveStore: no listener sets or hand-written subscribe."
// The Store primitive keeps the engine's listeners and `subscribe`, the Database keeps its commit
// listeners, and the Query, whose entries are live Stores, keeps the readers waiting on a load.
const STORE_PRIMITIVES = [
  "src/engine/store/store.ts",
  "src/engine/store/liveStore.ts",
  "src/engine/store/database.ts",
  "src/engine/runtime/query.ts",
]
const HEADER = 'Start the file with "/** Storage migration: <what it carries>. Remove when <condition>. */".'
const MIGRATIONS = ["src/**/storageMigrations/**/*.{ts,tsx,js,mjs}"]
const TIMER = "Move this timer or poll into a runtime task, or read the Page clock instead."
const ERROR_CLASS = "Throw a WalletError with a code from the closed set, instead of declaring an error class."
const ERROR_TEXT_READ =
  "Keep the error's code and show its words. Read an error's text only with diagnosticText, for a report, a log or classifying a library's error at the call that threw it."
const WALL_CLOCK =
  'Take the time from the `now` in deps or an argument, not Date.now, performance.now, new Date() or Date() (internal-docs/conventions/wallet-architecture.md, "The engine").'
const UI_SESSION =
  "Keep ui/parts/ presentational: take this value as a prop, or move the component into the feature that reads the Session."
const L1_EXITS =
  "Send L1 transactions through the page's platform.l1, which refuses one that names the user's own account."
const TEST_EXPORT = "Test through the module's public interface, instead of exporting a hook for tests."
const HOOK_JSX = "Return data from the hook and render it in a component: a hook never returns JSX."
const BARREL =
  "Name the file for what it holds, and import each name from the module that defines it: the wallet has no barrel index files."
// A file's path from the package root, with forward slashes.
const fromPackage = (context) => path.relative(context.cwd, context.filename).split(path.sep).join("/")
// Listeners that hand `visit` each relative import's target as a path from the package root, types included.
function eachRelativeImport(context, visit) {
  const check = (node, source) => {
    const spec =
      source?.type === "TemplateLiteral" && source.expressions.length === 0
        ? source.quasis[0].value.cooked
        : source?.value
    if (typeof spec !== "string" || !spec.startsWith(".")) return
    const target = path.resolve(path.dirname(context.filename), spec)
    visit(node, path.relative(context.cwd, target).split(path.sep).join("/"))
  }
  return {
    "ImportDeclaration, ExportNamedDeclaration[source], ExportAllDeclaration, ImportExpression": (node) =>
      check(node, node.source),
    TSImportType: (node) => check(node, node.argument?.literal ?? node.argument),
  }
}
// The files a package's `exports` name, such as "src/index.ts": a package entry is no barrel.
const entries = new Map()
function packageEntries(dir) {
  if (entries.has(dir)) return entries.get(dir)
  const found = new Set()
  const collect = (value) => {
    if (typeof value === "string") found.add(path.posix.normalize(value))
    else if (value && typeof value === "object") Object.values(value).forEach(collect)
  }
  try {
    collect(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).exports)
  } catch {
    // A directory without a readable package.json names no entry.
  }
  entries.set(dir, found)
  return found
}
// A view is a component file or a file named for a hook.
const isView = (file) => /\.tsx$/.test(file) || /(^|[\\/])use[A-Z]\w*\.ts$/.test(file)
const isHookName = (id) => id?.type === "Identifier" && /^use[A-Z]/.test(id.name)
// Presentational code: any file under a `ui/` folder or in a component's folder.
const isPresentational = (context) => {
  const file = path.relative(context.cwd, context.filename)
  if (/(^|[\\/])ui[\\/]/.test(file)) return true
  return /(^|[\\/])[A-Z]\w*[\\/][^\\/]+$/.test(file)
}
const TIMERS = /^(setInterval|setTimeout|withTimeout|deadline)$/
const POLLS = /^(every|after|wait)$/
// Names a binding or field takes when it holds an error, the types and classes that are errors, and
// the fields that hold an error's text: viem's errors add `details` and `shortMessage`.
const ERROR_NAME = /^(e|err|error|cause|exception|ex)$/
const ERROR_FIELD = /^(err|error|cause|exception)$/
const ERROR_TYPE = /(Error|Exception)$|^ErrorEvent$/
const ERROR_TEXT = /^(message|details|shortMessage)$/
const WRAPPER = /^(ChainExpression|TSNonNullExpression|TSAsExpression|TSTypeAssertion|TSSatisfiesExpression)$/
const unwrap = (node) => (WRAPPER.test(node.type) ? unwrap(node.expression) : node)
const nameOf = (node) =>
  node?.type === "Identifier" ? node.name : node?.type === "MemberExpression" ? memberKey(node) : undefined
// A type annotation that names an error type, alone or in a union.
const namesError = (type) =>
  type?.type === "TSUnionType"
    ? type.types.some(namesError)
    : type?.type === "TSTypeReference" && ERROR_TYPE.test(type.typeName.name ?? type.typeName.right?.name ?? "")
// The checks a test makes true when it passes (each side of an `&&`), and when it fails (`!a`, and
// each side of an `||`).
const affirmed = (test) =>
  test?.type === "LogicalExpression" && test.operator === "&&"
    ? [...affirmed(test.left), ...affirmed(test.right)]
    : [test]
const denied = (test) =>
  test?.type === "LogicalExpression" && test.operator === "||"
    ? [...denied(test.left), ...denied(test.right)]
    : test?.type === "UnaryExpression" && test.operator === "!"
    ? affirmed(test.argument)
    : []
// A statement that never falls through: a return or a throw, or a block that ends in one.
const exits = (node) =>
  /^(ReturnStatement|ThrowStatement)$/.test(node?.type ?? "") ||
  (node?.type === "BlockStatement" && exits(node.body.at(-1)))
/**
 * Whether a guard around `at` checks that `subject` is an error: `x instanceof E ? x.message : …`,
 * `x instanceof E && x.message`, `if (x instanceof E) …`, or an earlier `if (!(x instanceof E)) return`.
 */
function narrowedToError(context, at, subject) {
  const text = context.sourceCode.getText(subject)
  const checks = (tests) =>
    tests.some(
      (test) =>
        test?.type === "BinaryExpression" &&
        test.operator === "instanceof" &&
        ERROR_TYPE.test(nameOf(test.right) ?? "") &&
        context.sourceCode.getText(unwrap(test.left)) === text,
    )
  for (let child = at, node = at.parent; node; child = node, node = node.parent) {
    if (
      node.type === "LogicalExpression" &&
      node.operator === "&&" &&
      node.right === child &&
      checks(affirmed(node.left))
    )
      return true
    if (
      /^(ConditionalExpression|IfStatement)$/.test(node.type) &&
      node.consequent === child &&
      checks(affirmed(node.test))
    )
      return true
    if (/^(BlockStatement|Program|StaticBlock)$/.test(node.type)) {
      const before = node.body.slice(0, node.body.indexOf(child))
      if (before.some((s) => s.type === "IfStatement" && !s.alternate && exits(s.consequent) && checks(denied(s.test))))
        return true
    }
  }
  return false
}
// A function handed an error: a rejection handler (`.catch(h)`, `.then(_, h)`) or an error listener
// (`onerror = h`, `addEventListener("error", h)`).
function handlesError(fn) {
  const { parent } = fn
  if (parent?.type === "AssignmentExpression")
    return parent.right === fn && /^on(error|unhandledrejection|messageerror)$/.test(nameOf(parent.left) ?? "")
  if (parent?.type !== "CallExpression" || parent.callee.type !== "MemberExpression") return false
  const key = memberKey(parent.callee)
  if (key === "addEventListener")
    return (
      parent.arguments[1] === fn && /^(error|unhandledrejection|messageerror)$/.test(parent.arguments[0]?.value ?? "")
    )
  const handler = { catch: 0, then: 1 }[key]
  return handler !== undefined && parent.arguments[handler] === fn
}
// A catch clause's binding, the parameter of a function handed an error, or a binding typed as one.
function declaredError(context, id) {
  let variable
  for (let scope = context.sourceCode.getScope(id); scope && !variable; scope = scope.upper)
    variable = scope.references.find((r) => r.identifier === id)?.resolved
  return (variable?.defs ?? []).some(
    (def) =>
      def.type === "CatchClause" ||
      namesError(def.name.typeAnnotation?.typeAnnotation) ||
      (def.type === "Parameter" && handlesError(def.node)),
  )
}
/**
 * Whether `node` holds an error where `at` reads it: a cast to an error type, a new error or a call
 * named for one (`describeError(e)`), a value an `instanceof` guard narrowed, a field named for an
 * error, or a binding named for one, bound by a catch or a handler, or typed as one. `x ?? {}` holds
 * what `x` does.
 */
function holdsError(context, node, at) {
  if (/^(TSAsExpression|TSTypeAssertion)$/.test(node.type) && namesError(node.typeAnnotation)) return true
  if (WRAPPER.test(node.type)) return holdsError(context, node.expression, at)
  if (node.type === "LogicalExpression" && node.operator !== "&&") return holdsError(context, node.left, at)
  if (node.type === "NewExpression") return ERROR_TYPE.test(nameOf(node.callee) ?? "")
  if (node.type === "CallExpression") return /Error$/.test(nameOf(node.callee) ?? "")
  if (narrowedToError(context, at, node)) return true
  if (node.type === "MemberExpression") return ERROR_FIELD.test(memberKey(node) ?? "")
  return node.type === "Identifier" && (ERROR_NAME.test(node.name) || declaredError(context, node))
}
// The modules that hold and switch the page's current session.
const SESSION_HOLDER = /[\\/]session[\\/](session|currentSession)\.ts$/
const calledAt = (node) => node.parent.type === "CallExpression" && node.parent.callee === node
// `page` or `x.page`: what a bound holder hangs off, so a React ref's `current` is never one.
const pageAt = (node) =>
  (node.type === "Identifier" && node.name === "page") || (node.type === "MemberExpression" && memberKey(node) === "page")
// `x.current` or a binding named `current`: a page's `CurrentSession`.
const currentHolder = (node) =>
  (node.type === "MemberExpression" && memberKey(node) === "current") ||
  (node.type === "Identifier" && node.name === "current")
const memberKey = (member) => member.property.name ?? member.property.value
/**
 * The nodes `pick` returns for each use of react's default or namespace binding ("react") or an
 * effect hook's binding ("hook"). It follows `const alias = binding` and `const alias = R.useEffect`,
 * and passes each such alias to `pick` as well.
 */
function reactBindings(context, node, pick) {
  if (node.source.value !== "react" || node.importKind === "type") return []
  const found = []
  const visit = (variable, kind) => {
    for (const { identifier: id } of variable.references.filter((ref) => ref.isRead())) {
      // A type position, or the JSX pragma's implicit read of the import itself.
      if (/^(TSTypeQuery|TSQualifiedName|Import\w*Specifier)$/.test(id.parent.type)) continue
      const member = id.parent.type === "MemberExpression" && id.parent.object === id && id.parent
      const held = member && EFFECT_HOOKS.includes(memberKey(member)) ? member : id
      const alias = held.parent.type === "VariableDeclarator" && held.parent.init === held && held.parent.id
      if (alias?.type === "Identifier") {
        const hit = pick(kind, held, true)
        if (hit) found.push(hit)
        for (const next of context.sourceCode.getDeclaredVariables(held.parent))
          visit(next, held === member ? "hook" : kind)
        continue
      }
      const hit = pick(kind, id)
      if (hit) found.push(hit)
    }
  }
  for (const spec of node.specifiers) {
    // `import { default as R }` binds the module, like a default or namespace import.
    const key = spec.imported?.name ?? spec.imported?.value
    const named = spec.type === "ImportSpecifier" && key !== "default"
    if (spec.importKind === "type" || (named && !EFFECT_HOOKS.includes(key))) continue
    for (const variable of context.sourceCode.getDeclaredVariables(spec)) visit(variable, named ? "hook" : "react")
  }
  return found
}
const SOURCE_READ = "Test the module through what it exports, instead of reading the package's source files."
const PAGE_EXIT = "Leave or reload the page through the page-exit helpers, which wait for queued writes."
// Calls that read a file or list a directory, by name or as a member: `fs.promises.readFile`, `import.meta.glob`.
const READS = /^(readFileSync|readFile|readdirSync|readdir|opendirSync|opendir|createReadStream|glob|globSync)$/
// Calls that build a path from their arguments.
const PATH_BUILDERS = /^(join|resolve|dirname|fileURLToPath)$/
const calleeName = (callee) =>
  callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" ? memberKey(callee) : undefined
// The initializer of the `const` an identifier names, if any.
function constInit(context, id) {
  let variable
  for (let scope = context.sourceCode.getScope(id); scope && !variable; scope = scope.upper)
    variable = scope.references.find((r) => r.identifier === id)?.resolved
  const def = variable?.defs[0]
  return def?.type === "Variable" && def.parent.kind === "const" ? def.node.init : undefined
}
// A string's text, a template's with `_` for each expression, or `_` for any other path segment.
function segment(context, node) {
  const at = unwrap(node)
  if (at.type === "Literal" && typeof at.value === "string") return at.value
  if (at.type === "TemplateLiteral") return at.quasis.map((q, i) => (i === 0 ? "" : "_") + q.value.cooked).join("")
  const init = at.type === "Identifier" && constInit(context, at)
  return init && /^(Literal|TemplateLiteral)$/.test(init.type) ? segment(context, init) : "_"
}
/**
 * The absolute path an expression names, or undefined. A path starts at the test's own location
 * (`__dirname`, `__filename`, `import.meta.dirname`, `.filename` or `.url`, or `process.cwd()`) and
 * goes through `join`, `resolve`, `dirname`, `fileURLToPath` and `new URL(path, import.meta.url)`. A
 * bare string, or a `const` bound to one, starts nowhere unless `bare` places it.
 */
function pathOf(context, node, bare = () => undefined) {
  const at = unwrap(node)
  const file = context.filename
  const meta = at.type === "MemberExpression" && at.object.type === "MetaProperty" && memberKey(at)
  if (meta === "dirname" || (at.type === "Identifier" && at.name === "__dirname")) return path.dirname(file)
  if (meta === "filename" || meta === "url" || (at.type === "Identifier" && at.name === "__filename")) return file
  if (at.type === "Literal") return typeof at.value === "string" ? bare(at.value) : undefined
  if (at.type === "Identifier") {
    const init = constInit(context, at)
    return init && /^(Literal|TemplateLiteral)$/.test(init.type) ? pathOf(context, init, bare) : undefined
  }
  if (at.type === "TemplateLiteral") {
    if (at.expressions.length === 0 || at.quasis[0].value.cooked !== "") return bare(segment(context, at))
    // A leading expression is where the path starts.
    const start = pathOf(context, at.expressions[0], bare)
    const rest = at.quasis.slice(1).map((q, i) => (i === 0 ? "" : "_") + q.value.cooked)
    return start && path.join(start, rest.join(""))
  }
  if (at.type === "NewExpression" && at.callee.name === "URL" && at.arguments.length === 2) {
    const base = unwrap(at.arguments[1])
    if (base.type !== "MemberExpression" || base.object.type !== "MetaProperty" || memberKey(base) !== "url") return undefined
    return pathOf(context, at.arguments[0], (text) => path.resolve(path.dirname(file), text))
  }
  if (at.type !== "CallExpression") return undefined
  const name = calleeName(at.callee)
  if (name === "cwd" && at.callee.object?.name === "process") return context.cwd
  if (!PATH_BUILDERS.test(name ?? "") || at.arguments.length === 0) return undefined
  const [first, ...more] = at.arguments
  const start = pathOf(context, first, bare)
  if (start === undefined) return undefined
  if (name === "dirname") return path.dirname(start)
  if (name === "fileURLToPath") return start
  return path[name](start, ...more.map((arg) => segment(context, arg)))
}
const RANGE = "Disable one line at a time, with eslint-disable-next-line."
const UNTAGGED = "End the disable with `-- ZKM-<n>`, the issue that removes it."
const RULELESS = "List the rules this disable turns off."
const INLINE = "Configure rules in eslint.config.mjs, not in a comment."
// Each comment that disables or configures rules and breaks the rules above.
function disableProblems(text, filename) {
  let comments
  try {
    comments = tseslint.parser.parseForESLint(text, { jsx: /x$/.test(filename), comment: true, loc: true }).ast.comments
  } catch {
    // ESLint reports the parse error itself.
    return []
  }
  const problems = []
  for (const comment of comments) {
    const [head, reason = ""] = comment.value.trim().split(/\s--+\s/, 2)
    const report = (messageId, message) => problems.push({ loc: comment.loc, messageId, message })
    // No comment reconfigures a rule, quoted or not.
    if (/^eslint\s/.test(head)) report("inline", INLINE)
    const disable = /^eslint-disable(-next-line|-line)?(?:\s+(\S.*))?$/s.exec(head)
    if (!disable) continue
    if (!disable[1]) report("range", RANGE)
    else if (!disable[2]) report("ruleless", RULELESS)
    else if (!/^ZKM-\d+\b/.test(reason.trim())) report("untagged", UNTAGGED)
  }
  return problems
}
// A disable can hide a report on its own line or the next, a wide one every report after it, and an
// inline config can turn a rule off. So this processor checks the comments itself, after ESLint
// applies them, and reports as `local/tagged-disable`.
const sources = new Map()
const disableChecks = {
  meta: { name: "disable-checks" },
  supportsAutofix: true,
  preprocess(text, filename) {
    sources.set(filename, text)
    return [text]
  },
  postprocess([messages], filename) {
    const found = disableProblems(sources.get(filename) ?? "", filename).map(({ loc: { start }, messageId, message }) => ({
      ruleId: "local/tagged-disable",
      messageId,
      severity: 2,
      message,
      line: start.line,
      column: start.column + 1,
    }))
    sources.delete(filename)
    return [...messages, ...found]
  },
}
const VIEW_COPY =
  "Move this text into the feature's copy file in wallet-features, or into a part's or shell view's Foo.copy.ts, and render it from there."
const WORDS = ["Literal[value=/[A-Za-z]/]", "TemplateLiteral:has(TemplateElement[value.raw=/[A-Za-z]/])"]
// JSX text, a copy attribute's literal, and words in a child or copy attribute's `{…}`, directly or
// as a branch of `?:`, `&&`, `||` or `??`.
const JSX_COPY = [
  "JSXText[value=/[A-Za-z]/]",
  `${COPY_ATTR} > ${WORDS[0]}`,
  ...[":matches(JSXElement, JSXFragment) > JSXExpressionContainer", `${COPY_ATTR} > JSXExpressionContainer`]
    .flatMap((slot) => ["", " > ConditionalExpression", " > LogicalExpression"].map((via) => `${slot}${via}`))
    .flatMap((slot) => WORDS.map((words) => `${slot} > ${words}`)),
]
// The processor reports for this rule, so a disable that names it suppresses nothing.
const local = {
  rules: {
    "tagged-disable": { meta: { type: "problem", schema: [] }, create: () => ({}) },
    // A rejection handler that only yields a value and never reads its error.
    "no-swallow": {
      meta: { type: "problem", schema: [], messages: { swallowed: SWALLOWED } },
      create: (context) => {
        const isValue = (n) =>
          n && (VALUE.test(n.type) || (n.type === "UnaryExpression" && n.argument.type === "Literal"))
        const yieldsValue = ({ body }) =>
          body.type === "BlockStatement"
            ? body.body.length === 1 && body.body[0].type === "ReturnStatement" && isValue(body.body[0].argument)
            : isValue(body)
        const check = (fn) => {
          if (!/^(ArrowFunctionExpression|FunctionExpression)$/.test(fn?.type ?? "") || !yieldsValue(fn)) return
          const reads = context.sourceCode
            .getDeclaredVariables(fn)
            .some((v) => v.defs.some((d) => d.type === "Parameter") && v.references.length > 0)
          if (!reads) context.report({ node: fn, messageId: "swallowed" })
        }
        return {
          CallExpression(node) {
            const name = node.callee.type === "MemberExpression" ? node.callee.property.name : undefined
            if (name === "catch") check(node.arguments[0])
            else if (name === "then") check(node.arguments[1])
          },
        }
      },
    },
    // Each call of `useResource`, through any import of the hook.
    "held-service": {
      meta: { type: "problem", schema: [], messages: { held: HELD_SERVICE } },
      create: (context) => ({
        ImportDeclaration(node) {
          if (node.importKind === "type" || !RESOURCE_HOOK.test(node.source.value)) return
          for (const spec of node.specifiers) {
            const whole = spec.type === "ImportNamespaceSpecifier"
            if (spec.importKind === "type" || (!whole && spec.imported?.name !== "useResource")) continue
            const refs = context.sourceCode.getDeclaredVariables(spec).flatMap((v) => v.references)
            for (const { identifier: id } of refs) {
              const hook = whole
                ? id.parent.type === "MemberExpression" && memberKey(id.parent) === "useResource" && id.parent
                : id
              if (!hook) continue
              // An alias of the hook would hide its calls.
              const called = hook.parent.type === "CallExpression" && hook.parent.callee === hook
              context.report({ node: called ? hook.parent : hook, messageId: "held" })
            }
          }
        },
      }),
    },
    // Each read of a page-wide accessor, through any import of its module.
    "page-singleton": {
      meta: { type: "problem", schema: [], messages: { read: SINGLETON } },
      create: (context) => ({
        ImportDeclaration(node) {
          if (node.importKind === "type") return
          const statics = Object.entries(PAGE_STATICS)
            .filter(([regex]) => new RegExp(regex).test(node.source.value))
            .flatMap(([, table]) => Object.entries(table))
          for (const spec of statics.length > 0 ? node.specifiers : []) {
            if (spec.importKind === "type") continue
            const whole = spec.type === "ImportNamespaceSpecifier"
            for (const { references } of context.sourceCode.getDeclaredVariables(spec))
              for (const { identifier: id } of references)
                for (const [name, method] of statics) {
                  // The class itself: the named binding, or `ns.Class`.
                  const cls = whole
                    ? id.parent.type === "MemberExpression" && memberKey(id.parent) === name && id.parent
                    : spec.imported?.name === name && id
                  const read = cls && cls.parent.type === "MemberExpression" && cls.parent.object === cls && cls.parent
                  if (read && memberKey(read) === method) context.report({ node: read, messageId: "read" })
                }
          }
          const names = Object.entries(PAGE_READS)
            .filter(([regex]) => new RegExp(regex).test(node.source.value))
            .flatMap(([, list]) => list)
          for (const spec of names.length > 0 ? node.specifiers : []) {
            const whole = spec.type === "ImportNamespaceSpecifier"
            if (spec.importKind === "type" || (!whole && !names.includes(spec.imported?.name))) continue
            for (const { references } of context.sourceCode.getDeclaredVariables(spec))
              for (const { identifier: id } of references) {
                let type = id.parent
                while (type.type === "TSQualifiedName") type = type.parent
                if (type.type === "TSTypeQuery") continue
                const member = id.parent.type === "MemberExpression" && id.parent.object === id
                const key = member && (id.parent.property.name ?? id.parent.property.value)
                if (!whole || !member) context.report({ node: id, messageId: "read" })
                else if (names.includes(key)) context.report({ node: id.parent, messageId: "read" })
              }
          }
        },
      }),
    },
    // Each use of React's effect hooks, through any import of react.
    // Each use of React's effect hooks, through any import of react and any local alias of it.
    "effect-hook": {
      meta: { type: "problem", schema: [], messages: { effect: EFFECT } },
      create: (context) => ({
        ImportDeclaration(node) {
          reactBindings(context, node, (kind, id, alias) => {
            if (alias) return undefined
            if (kind === "hook") return id
            const member = id.parent.type === "MemberExpression" && id.parent.object === id && id.parent
            if (!member) return undefined
            if (!EFFECT_HOOKS.includes(memberKey(member))) return undefined
            return member
          }).forEach((node) => context.report({ node, messageId: "effect" }))
        },
      }),
    },
    // React itself, or a hook, handed on under another binding: a re-export, an argument, a field.
    "hook-alias": {
      meta: { type: "problem", schema: [], messages: { alias: HOOK_ALIAS } },
      create: (context) => ({
        ImportDeclaration(node) {
          reactBindings(context, node, (kind, id, alias) => {
            if (alias) return id
            if (kind === "hook") return id.parent.type === "CallExpression" && id.parent.callee === id ? undefined : id
            const member = id.parent.type === "MemberExpression" && id.parent.object === id
            return member || id.parent.type === "JSXMemberExpression" ? undefined : id
          }).forEach((node) => context.report({ node, messageId: "alias" }))
        },
      }),
    },
    // Each listener set, and each `subscribe` built by hand: a `Set` of functions or of `…Listener`s,
    // or one held under a `…listeners` name, and a `subscribe` member that takes one listener. A
    // `subscribe` with other parameters, such as a sponsorship step, is no listener.
    "listener-set": {
      meta: { type: "problem", schema: [], messages: { listeners: LISTENERS } },
      create: (context) => {
        const LISTENER_NAME = /[lL]isteners$/
        // A quoted key holds its name in `value`.
        const keyName = (key) => (key.type === "Literal" ? key.value : key.name)
        const heldAs = (parent) => {
          if (parent.type === "PropertyDefinition" || parent.type === "Property") return keyName(parent.key)
          if (parent.type === "VariableDeclarator") return parent.id.name
          if (parent.type !== "AssignmentExpression") return undefined
          return parent.left.type === "MemberExpression" ? memberKey(parent.left) : parent.left.name
        }
        const listenerItem = (item) => item?.type === "TSFunctionType" || /Listener$/.test(item?.typeName?.name ?? "")
        // The item type of the `Set<…>` annotation on the variable or field that holds the set.
        const annotatedItem = (parent) => {
          const holder = parent.type === "VariableDeclarator" ? parent.id : parent
          const type = parent.type === "VariableDeclarator" || parent.type === "PropertyDefinition" ? holder.typeAnnotation?.typeAnnotation : undefined
          if (type?.type !== "TSTypeReference" || type.typeName.name !== "Set") return undefined
          return (type.typeArguments ?? type.typeParameters)?.params[0]
        }
        const report = (node) => context.report({ node, messageId: "listeners" })
        // The function a `subscribe` member names, when this file defines it: `return { get, subscribe }`.
        const localFunction = (id) => {
          let scope = context.sourceCode.getScope(id)
          while (scope && !scope.set.has(id.name)) scope = scope.upper
          const def = scope?.set.get(id.name).defs[0]
          if (def?.type === "FunctionName") return def.node
          return def?.type === "Variable" ? def.node.init : undefined
        }
        return {
          NewExpression(node) {
            if (node.callee.type !== "Identifier" || node.callee.name !== "Set") return
            const item = (node.typeArguments ?? node.typeParameters)?.params[0]
            if (
              listenerItem(item) ||
              listenerItem(annotatedItem(node.parent)) ||
              LISTENER_NAME.test(heldAs(node.parent) ?? "")
            )
              report(node)
          },
          ":matches(Property, MethodDefinition, PropertyDefinition):matches([key.name='subscribe'], [key.value='subscribe'])"(node) {
            const fn = node.value?.type === "Identifier" ? localFunction(node.value) : node.value
            if (!/^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(fn?.type ?? "")) return
            if (fn.params.length === 1 && fn.params[0].type === "Identifier") report(node)
          },
        }
      },
    },
    // Each legacy channel a wallet source file persists state through, at its first use.
    "legacy-store": {
      meta: { type: "problem", schema: [], messages: { store: STORE } },
      create: (context) => ({
        Program() {
          const file = repoPath(context.filename)
          for (const { channel, at } of file ? storeSites(file, context.sourceCode.text) : [])
            context.report({ loc: context.sourceCode.getLocFromIndex(at), messageId: "store", data: { channel } })
        },
      }),
    },
    // A storage migration's first comment, before any code, names it and states when it goes.
    // Guidelines "Error handling": the wallet's errors are codes. Each class that extends an error,
    // and each read of an error's text: a field (`e.message`) or a binding (`const { message } = e`).
    "error-codes": {
      meta: { type: "problem", schema: [], messages: { class: ERROR_CLASS, text: ERROR_TEXT_READ } },
      create: (context) => {
        const reads = (key) => ERROR_TEXT.test(key ?? "")
        return {
          ":matches(ClassDeclaration, ClassExpression)[superClass]"(node) {
            if (ERROR_TYPE.test(nameOf(node.superClass) ?? ""))
              context.report({ node: node.superClass, messageId: "class" })
          },
          MemberExpression(node) {
            if ((node.computed && node.property.type !== "Literal") || !reads(memberKey(node))) return
            if (node.parent.type === "AssignmentExpression" && node.parent.left === node) return
            if (holdsError(context, node.object, node)) context.report({ node, messageId: "text" })
          },
          ObjectPattern(node) {
            const { parent } = node
            const fromError =
              (parent.type === "VariableDeclarator" && parent.init && holdsError(context, parent.init, parent)) ||
              (parent.type === "AssignmentExpression" && holdsError(context, parent.right, parent)) ||
              parent.type === "CatchClause" ||
              namesError(node.typeAnnotation?.typeAnnotation) ||
              (/Function/.test(parent.type) && parent.params.includes(node) && handlesError(parent))
            if (!fromError) return
            for (const prop of node.properties)
              if (prop.type === "Property" && !prop.computed && reads(prop.key.name ?? prop.key.value))
                context.report({ node: prop, messageId: "text" })
          },
        }
      },
    },
    // Each timer (`setTimeout`, `setInterval`, `withTimeout`, `deadline` or `AbortSignal.timeout`) or
    // pace poll a view, a hook's file or presentational code starts, and with `everywhere`, each one
    // any file starts.
    "timer-in-view": {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: { everywhere: { type: "boolean" } },
            additionalProperties: false,
          },
        ],
        messages: { timer: TIMER },
      },
      create: (context) => {
        const everywhere = context.options[0]?.everywhere === true
        let hook = false
        const calls = []
        const key = (node) => (node.type === "MemberExpression" ? memberKey(node) : node.name)
        return {
          FunctionDeclaration: (node) => (hook ||= isHookName(node.id)),
          VariableDeclarator: (node) => (hook ||= isHookName(node.id)),
          CallExpression(node) {
            const callee = node.callee
            if (TIMERS.test(key(callee) ?? "")) calls.push(node)
            else if (callee.type === "MemberExpression" && POLLS.test(memberKey(callee) ?? "")) {
              if (key(callee.object) === "pace") calls.push(node)
            } else if (callee.type === "MemberExpression" && memberKey(callee) === "timeout") {
              if (key(callee.object) === "AbortSignal") calls.push(node)
            }
          },
          "Program:exit"() {
            if (!everywhere && !isView(context.filename) && !hook && !isPresentational(context))
              return
            for (const node of calls) context.report({ node, messageId: "timer" })
          },
        }
      },
    },
    // Each read of the wall clock: `Date.now` or `performance.now` (a call, a default or a
    // fallback), `new Date()` with no argument, or a bare `Date()` call.
    "wall-clock": {
      meta: { type: "problem", schema: [], messages: { clock: WALL_CLOCK } },
      create: (context) => {
        const report = (node) => context.report({ node, messageId: "clock" })
        return {
          "MemberExpression[object.name=/^(Date|performance)$/][property.name='now']": report,
          "NewExpression[callee.name='Date'][arguments.length=0]": report,
          "CallExpression[callee.name='Date']": report,
        }
      },
    },
    "storage-migration-header": {
      meta: { type: "problem", schema: [], messages: { header: HEADER } },
      create: (context) => ({
        Program(node) {
          const [first] = context.sourceCode.getAllComments()
          const opens = first?.type === "Block" && !context.sourceCode.text.slice(0, first.range[0]).trim()
          const text = opens ? first.value : ""
          if (!/Storage\s+(?:\*\s*)?migration:/.test(text) || !/Remove\s+(?:\*\s*)?when/.test(text))
            context.report({ node, loc: { line: 1, column: 0 }, messageId: "header" })
        },
      }),
    },
    // Each reach for the page's current session outside the modules that hold and switch it: its
    // `current.open` store, read, subscribed to or bound.
    "session-accessor": {
      meta: { type: "problem", schema: [], messages: { current: CURRENT } },
      create: (context) => {
        if (SESSION_HOLDER.test(context.filename)) return {}
        const report = (node) => context.report({ node, messageId: "current" })
        // Each use of a variable a holder was bound to.
        const aliases = new Set()
        const holder = (node) => currentHolder(node) || aliases.has(node)
        const bind = (declarator, name) => {
          const variable = context.sourceCode.getDeclaredVariables(declarator).find((v) => v.name === name)
          for (const { identifier } of variable?.references ?? []) aliases.add(identifier)
        }
        // A page's holder bound to another name: `page.current`, `x.page.current`, a `current` or an alias.
        const bound = (node) =>
          aliases.has(node) ||
          (node.type === "Identifier" && node.name === "current") ||
          (node.type === "MemberExpression" && memberKey(node) === "current" && pageAt(node.object))
        const keyOf = (prop) => prop.type === "Property" && (prop.key.name ?? prop.key.value)
        return {
          MemberExpression(node) {
            if (memberKey(node) === "open" && holder(node.object) && !calledAt(node)) report(node)
          },
          // `const { open } = page.current`, `const held = page.current` and `const { current: held } = page`.
          VariableDeclarator(node) {
            if (!node.init) return
            if (bound(node.init) && node.id.type === "Identifier") bind(node, node.id.name)
            if (node.id.type !== "ObjectPattern") return
            for (const prop of node.id.properties) {
              if (keyOf(prop) === "open" && holder(node.init)) report(prop)
              if (keyOf(prop) === "current" && pageAt(node.init) && prop.value.type === "Identifier") bind(node, prop.value.name)
            }
          },
        }
      },
    },
    // Each import of the web wallet's session/ from a file under ui/parts/, types included.
    "ui-session": {
      meta: { type: "problem", schema: [], messages: { session: UI_SESSION } },
      create: (context) => {
        if (!fromPackage(context).startsWith("src/ui/parts/")) return {}
        return eachRelativeImport(context, (node, target) => {
          if (/^src\/session(\/|$)/.test(target)) context.report({ node, messageId: "session" })
        })
      },
    },
    // Each import of the web wallet's raw L1 channels outside the page's exits, types included.
    "l1-exits": {
      meta: { type: "problem", schema: [], messages: { exits: L1_EXITS } },
      create: (context) => {
        if (fromPackage(context) === "src/app/browserHost.ts") return {}
        return eachRelativeImport(context, (node, target) => {
          if (/^src\/session\/l1ExitChannels(\.ts)?$/.test(target)) context.report({ node, messageId: "exits" })
        })
      },
    },
    // Each export, and each class member, whose name ends in ForTests.
    "test-export": {
      meta: { type: "problem", schema: [], messages: { tests: TEST_EXPORT } },
      create: (context) => {
        const check = (id) => {
          const name = id?.name ?? id?.value
          if (typeof name === "string" && name.endsWith("ForTests"))
            context.report({ node: id, messageId: "tests" })
        }
        const bindings = (pattern) => {
          if (!pattern) return []
          if (pattern.type === "ObjectPattern") return pattern.properties.flatMap((p) => bindings(p.value ?? p.argument))
          if (pattern.type === "ArrayPattern") return pattern.elements.flatMap(bindings)
          if (pattern.type === "RestElement") return bindings(pattern.argument)
          if (pattern.type === "AssignmentPattern") return bindings(pattern.left)
          return [pattern]
        }
        return {
          "ExportNamedDeclaration > :matches(FunctionDeclaration, ClassDeclaration)": (node) => check(node.id),
          "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator": (node) =>
            bindings(node.id).forEach(check),
          "ExportSpecifier, ExportAllDeclaration": (node) => check(node.exported),
          ":matches(MethodDefinition, PropertyDefinition, TSAbstractMethodDefinition)[computed=false]": (node) =>
            check(node.key),
        }
      },
    },
    // Each JSX a function named for a hook creates in its own body or in a useMemo inside it. A render
    // function the hook returns is a component, and is not checked.
    "hook-jsx": {
      meta: { type: "problem", schema: [], messages: { jsx: HOOK_JSX } },
      create: (context) => {
        const isHook = (fn) =>
          fn.type === "FunctionDeclaration"
            ? isHookName(fn.id)
            : fn.parent.type === "VariableDeclarator" && fn.parent.init === fn && isHookName(fn.parent.id)
        const isMemo = (fn) =>
          fn.parent.type === "CallExpression" &&
          fn.parent.arguments[0] === fn &&
          /^useMemo$/.test(fn.parent.callee.name ?? fn.parent.callee.property?.name)
        return {
          ":matches(JSXElement, JSXFragment)"(node) {
            const ancestors = context.sourceCode.getAncestors(node)
            const [fn, outer] = ancestors.filter((n) => /Function/.test(n.type)).reverse()
            const inside = ancestors.slice(ancestors.indexOf(fn) + 1)
            if (inside.some((n) => /^JSX(Element|Fragment)$/.test(n.type))) return
            if (fn && (isHook(fn) || (isMemo(fn) && outer && isHook(outer))))
              context.report({ node, messageId: "jsx" })
          },
        }
      },
    },
    // An index file under src/ that its package's exports do not name.
    barrel: {
      meta: { type: "problem", schema: [], messages: { barrel: BARREL } },
      create: (context) => {
        const file = fromPackage(context)
        if (!/^src\/(.*\/)?index\.[cm]?[jt]sx?$/.test(file) || packageEntries(context.cwd).has(file)) return {}
        return {
          Program: (node) => context.report({ node: node.body[0] ?? node, messageId: "barrel" }),
        }
      },
    },
    /**
     * Each read of a path in the package's own `src/`: a read call (see READS) of a path into it, or
     * a path into it that the test builds from its own location (see pathOf), read or not. Another
     * package's files, fixtures and build output pass. A bare string counts as a read's path from
     * the package root, where fs resolves it as the tests run. It is a heuristic, so it misses a
     * path that reaches the read through a function's parameter, another module or a computed
     * value, and it takes a template's expression for one path segment. An import passes, `?raw`
     * included.
     */
    "source-read": {
      meta: { type: "problem", schema: [], messages: { read: SOURCE_READ } },
      create: (context) => {
        const src = path.join(context.cwd, "src")
        const inSrc = (at) => at !== undefined && (at === src || at.startsWith(src + path.sep))
        const dir = path.dirname(context.filename)
        // `import.meta.glob` reads `/…` from the package root, and `./…` from the test's folder.
        const globbed = (text) => (text.startsWith("/") ? path.join(context.cwd, text) : path.resolve(dir, text))
        const fromRoot = (text) => path.resolve(context.cwd, text)
        // The path a read or a path builder names; undefined for any other node.
        const target = (node) => {
          if (node.type === "NewExpression") return pathOf(context, node)
          if (node.type !== "CallExpression") return undefined
          const name = calleeName(node.callee) ?? ""
          if (PATH_BUILDERS.test(name)) return pathOf(context, node)
          if (!READS.test(name)) return undefined
          const bare = node.callee.object?.type === "MetaProperty" ? globbed : fromRoot
          const [arg] = node.arguments
          const paths = arg?.type === "ArrayExpression" ? arg.elements.filter(Boolean) : arg ? [arg] : []
          return paths.map((p) => pathOf(context, p, bare)).find(inSrc)
        }
        const check = (node) => {
          if (!inSrc(target(node))) return
          // The read or the builder that takes this path reports it.
          const outer = node.parent
          if (/^(CallExpression|NewExpression)$/.test(outer.type) && outer.arguments.includes(node) && inSrc(target(outer)))
            return
          context.report({ node, messageId: "read" })
        }
        return { CallExpression: check, NewExpression: check }
      },
    },
    // Each direct navigation or reload: `location.assign`, `.replace` or `.reload`, and a write to
    // `location.href`, on `location` or any `x.location`, or to `window.location` itself.
    "page-exit": {
      meta: { type: "problem", schema: [], messages: { exit: PAGE_EXIT } },
      create: (context) => {
        const isLocation = (node) =>
          (node.type === "Identifier" && node.name === "location") ||
          (node.type === "MemberExpression" && memberKey(node) === "location")
        const report = (node) => context.report({ node, messageId: "exit" })
        return {
          MemberExpression(node) {
            if (/^(assign|replace|reload)$/.test(memberKey(node) ?? "") && isLocation(node.object)) report(node)
          },
          AssignmentExpression(node) {
            const { left } = node
            if (left.type !== "MemberExpression") return
            // A write to `window.location` navigates the way a write to its `href` does.
            const page = /^(window|document|globalThis|self)$/.test(left.object.name ?? "")
            if (memberKey(left) === "href" ? isLocation(left.object) : memberKey(left) === "location" && page)
              report(node)
          },
        }
      },
    },
    // User-facing text written into a component's JSX instead of its copy file.
    "view-copy": {
      meta: { type: "problem", schema: [], messages: { copy: VIEW_COPY } },
      create: (context) =>
        Object.fromEntries(
          JSX_COPY.map((selector) => [selector, (node) => context.report({ node, messageId: "copy" })]),
        ),
    },
  },
}
/**
 * @param {object} migrated
 * @param {string} migrated.tsconfigRootDir the package directory (`import.meta.dirname`)
 * @param {string[]} [migrated.engine] framework-free code: no React, no event emitters, no floating promises
 * @param {string[]} [migrated.react] hooks and components
 * @param {string[]} [migrated.hooks] framework-free code that also holds hooks: it may import React, and React's hook rules cover it
 * @param {string[]} [migrated.views] components: also no user-facing text in their JSX (`local/view-copy`)
 * @param {string[]} [migrated.copyBaseline] components that still hold text of their own; may only shrink
 * @param {string[]} [migrated.tests] tests: no module mocks, and no reads of the package's source files
 * @param {boolean} [migrated.copyFreeTests] tests also never assert copy
 * @param {string[]} [migrated.platformStorage] the platform storage code, which may touch storage directly
 * @param {string[]} [migrated.storageBaseline] migrated files that still touch storage directly; may only shrink
 * @param {string[]} [migrated.browserStorage] dev code, which may touch browser storage but not walletStorage
 * @param {boolean} [migrated.debt] the debt rules cover all of `src/`, the throw ban every Error class but WalletError, and the tagged disables every package file
 * @param {string[]} [migrated.domEffects] the useDomEffect wrappers, which may import React's effect hooks
 * @param {string[]} [migrated.effectPrimitives] primitives and dev code that may run React's effect hooks
 * @param {string[]} [migrated.pageTime] code that takes the time as an input: no Date.now
 * @param {string[]} [migrated.timerFree] flows, Tasks and engine code: no timer or pace poll, as in a view
 * @param {string[]} [migrated.timerOwners] the files in `timerFree` that own timers by design
 * @param {boolean} [migrated.allowBarrels] the package's index files are exempt from the barrel check
 * @param {string[]} [migrated.moduleStateIgnores] source files that keep module state, each saying why beside it
 */
export function migrated({
  tsconfigRootDir,
  engine = [],
  react = [],
  hooks = [],
  views = [],
  copyBaseline = [],
  tests = [],
  copyFreeTests = false,
  platformStorage = [],
  storageBaseline = [],
  browserStorage = [],
  debt = false,
  domEffects = [],
  effectPrimitives = [],
  pageTime = [],
  timerFree = [],
  timerOwners = [],
  allowBarrels = false,
  moduleStateIgnores = [],
}) {
  const all = [...engine, ...react, ...hooks, ...views, ...tests]
  const debtSyntax = debt ? DEBT_SYNTAX : []
  const NO_THROW = noThrow(debt ? ERROR_CLASSES : BUILTIN_ERRORS)
  const storageExempt = [...platformStorage, ...storageBaseline]
  // The rule for `files`, with the storage bans added for each file that is not storage-exempt.
  const exempting = (files, rule, options) =>
    files.length === 0
      ? []
      : [
          { files, rules: { [rule]: options(false) } },
          { files, ignores: storageExempt, rules: { [rule]: options(true) } },
        ]
  // engine, react and views are source files, so their rules carry the debt rules too.
  const syntax = (selectors) => (storage) => [
    "error",
    ...selectors,
    ...NO_HOOK_REEXPORT,
    ...debtSyntax,
    ...(storage ? [NO_STORAGE_IMPORT] : []),
  ]
  const imports = (...patterns) => ["error", { patterns }]
  return tseslint.config(
    { ignores: OUTPUT },
    {
      files: SOURCE,
      languageOptions: { parser: tseslint.parser },
      // Registered so the disable comments in files outside `all` resolve.
      plugins: { "@typescript-eslint": tseslint.plugin, "react-hooks": reactHooks, local },
      rules: {
        "local/hook-alias": "error",
        "no-restricted-syntax": ["error", ...NO_HOOK_REEXPORT, ...debtSyntax],
        "no-restricted-imports": imports(),
      },
    },
    debt
      ? {
          files: [...PACKAGE, ...all],
          languageOptions: { parser: tseslint.parser },
          plugins: { "@typescript-eslint": tseslint.plugin, "react-hooks": reactHooks, local },
          processor: disableChecks,
          linterOptions: { reportUnusedDisableDirectives: "error" },
          rules: { "local/tagged-disable": "error" },
        }
      : { files: SOURCE, ignores: all, linterOptions: { reportUnusedDisableDirectives: "off" } },
    debt && {
      files: SOURCE,
      rules: { "local/page-singleton": "error", "local/effect-hook": "error", "local/held-service": "error" },
    },
    // Browser storage stays in platform storage, storage migrations and dev code.
    debt && {
      files: SOURCE,
      ignores: [...storageExempt, ...browserStorage, ...MIGRATIONS],
      rules: STORAGE_RULES,
    },
    debt && { files: MIGRATIONS, rules: { "local/storage-migration-header": "error" } },
    debt && { files: SOURCE, rules: { "local/legacy-store": "error" } },
    debt && { files: SOURCE, ignores: STORE_PRIMITIVES, rules: { "local/listener-set": "error" } },
    // Guidelines "Repository structure" and "Component structure", and the preamble's rules.
    debt && {
      files: SOURCE,
      rules: {
        "local/ui-session": "error",
        "local/l1-exits": "error",
        "local/test-export": "error",
        "local/hook-jsx": "error",
        ...(allowBarrels ? {} : { "local/barrel": "error" }),
      },
    },
    debt && {
      files: ["**/*.{ts,tsx}"],
      ignores: TESTS,
      rules: { "local/session-accessor": "error" },
    },
    // The view rules skip tests wherever they live.
    debt && {
      files: ["**/*.{ts,tsx}"],
      ignores: [...TESTS, "**/*.{test,spec}.{ts,tsx}"],
      rules: { "local/timer-in-view": "error" },
    },
    // Guidelines "Error handling": no error class, and no read of an error's text but diagnosticText.
    debt && { files: SOURCE, ignores: ["**/*.{test,spec}.{ts,tsx}"], rules: { "local/error-codes": "error" } },
    debt &&
      timerFree.length > 0 && {
        files: timerFree,
        ignores: [...TESTS, "**/*.{test,spec}.{ts,tsx}", ...timerOwners],
        rules: { "local/timer-in-view": ["error", { everywhere: true }] },
      },
    debt &&
      domEffects.length + effectPrimitives.length > 0 && {
        files: [...domEffects, ...effectPrimitives],
        rules: { "local/effect-hook": "off" },
      },
    {
      files: all,
      extends: [js.configs.recommended, ...tseslint.configs.recommended],
      plugins: { prettier, local },
      rules: {
        "prettier/prettier": "error",
        "local/no-swallow": "error",
        "no-empty": ["error", { allowEmptyCatch: false }],
        "no-restricted-syntax": ["error", ...NO_SWALLOW, ...NO_HOOK_REEXPORT],
        // tsc's noUnused* checks miss tests outside a tsconfig; a rest sibling names what it drops.
        "@typescript-eslint/no-unused-vars": [
          "error",
          { argsIgnorePattern: "^_", ignoreRestSiblings: true },
        ],
        // An empty interface is an augmentation target; `{}` as a type stays banned.
        "@typescript-eslint/no-empty-object-type": ["error", { allowInterfaces: "always" }],
        ...STYLE_OFF,
        // `import { type A }` keeps a side-effect import under verbatimModuleSyntax.
        "@typescript-eslint/no-import-type-side-effects": "error",
      },
    },
    engine.length > 0 && {
      files: engine,
      languageOptions: { parserOptions: { projectService: true, tsconfigRootDir } },
      rules: { "@typescript-eslint/no-floating-promises": "error" },
    },
    ...exempting(engine, "no-restricted-syntax", syntax([...NO_SWALLOW, ...NO_THROW])),
    ...exempting(engine, "no-restricted-imports", (storage) =>
      imports(
        { group: ["react", "react-dom", "react/*"], message: "Keep React out of framework-free code, and move this into a hook or a view." },
        EMITTER_IMPORTS,
        ...(storage ? [STORAGE_IMPORTS] : []),
      ),
    ),
    // Framework-free code that holds hooks keeps the engine list's import bans but the one on React.
    ...exempting(hooks, "no-restricted-imports", (storage) =>
      imports(EMITTER_IMPORTS, ...(storage ? [STORAGE_IMPORTS] : [])),
    ),
    engine.length + react.length + views.length > 0 && {
      files: [...engine, ...react, ...views],
      ignores: [...storageExempt, ...browserStorage],
      rules: STORAGE_RULES,
    },
    react.length + views.length > 0 && {
      files: [...react, ...views],
      ignores: [...storageExempt, ...engine],
      rules: { "no-restricted-imports": imports(STORAGE_IMPORTS) },
    },
    react.length + hooks.length + views.length > 0 && {
      files: [...react, ...hooks, ...views],
      plugins: { "react-hooks": reactHooks },
      rules: {
        ...reactHooks.configs.recommended.rules,
        "react-hooks/exhaustive-deps": ["warn", { additionalHooks: DOM_EFFECTS }],
      },
    },
    ...exempting([...react, ...views], "no-restricted-syntax", syntax([...NO_SWALLOW, ...NO_THROW])),
    ...exempting(moduleStateIgnores, "no-restricted-syntax", (storage) =>
      syntax([...NO_SWALLOW, ...NO_THROW])(storage).filter((option) => option.message !== MODULE),
    ),
    views.length > 0 && { files: views, ignores: copyBaseline, rules: { "local/view-copy": "error" } },
    tests.length > 0 && {
      files: tests,
      rules: {
        // A test patches a fake onto a real object; production code keeps its types.
        "@typescript-eslint/no-explicit-any": "off",
        "no-restricted-syntax": [
          "error",
          ...NO_SWALLOW,
          NO_MODULE_MOCKS,
          ...NO_HOOK_REEXPORT,
          ...(copyFreeTests ? NO_COPY : []),
        ],
      },
    },
    // The wallet's tests never read its source, listed or not.
    debt && { files: TESTS, plugins: { local }, rules: { "local/source-read": "error" } },
    pageTime.length > 0 && { files: pageTime, plugins: { local }, rules: { "local/wall-clock": "error" } },
    // The wrappers call React's effect hooks with their callers' deps, which the callers check.
    domEffects.length > 0 && {
      files: domEffects,
      rules: {
        "no-restricted-imports": ["error", { patterns: [STORAGE_IMPORTS] }],
        "react-hooks/exhaustive-deps": "off",
      },
    },
  ).filter(Boolean)
}
