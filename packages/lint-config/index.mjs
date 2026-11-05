// The one criterion for code migrated to the refactor's rules (docs/proposals/web-wallet-refactor-preamble.md):
// ESLint rules plus the repo's Prettier format, reported by one `eslint` run. Each package passes the paths it has
// migrated; a slice grows those lists and never weakens the rules.
import js from "@eslint/js"
import prettier from "eslint-plugin-prettier"
import reactHooks from "eslint-plugin-react-hooks"
import tseslint from "typescript-eslint"

// A rejection handler swallows when its body is empty, or when it only yields a value without
// reading its error (local/no-swallow). `(e) => e` hands the error on.
const HANDLERS = [
  "CallExpression[callee.property.name='catch'] > :matches(ArrowFunctionExpression, FunctionExpression)",
  "CallExpression[callee.property.name='then'] > :matches(ArrowFunctionExpression, FunctionExpression):nth-child(2)",
]
const SWALLOWED = "Do not swallow errors."
const VALUE = /^(Literal|Identifier|MemberExpression|ObjectExpression|ArrayExpression|TemplateLiteral)$/
const NO_SWALLOW = [
  ...HANDLERS.map((handler) => ({
    selector: `${handler}[body.type='BlockStatement'][body.body.length=0]`,
    message: SWALLOWED,
  })),
  // `no-empty` lets a comment fill a catch.
  {
    selector: "CatchClause > BlockStatement.body[body.length=0]",
    message: "Do not swallow errors: log them through bestEffort or bestEffortSync.",
  },
]
const THROWN = 'Throw WalletError(code) instead of new Error("…")'
const BUILTIN_ERRORS =
  "/^(Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError|AggregateError|DOMException)$/"
// A throw, or a rejection through `Promise.reject` or a `reject` callback.
const NO_THROW = [
  "ThrowStatement",
  "CallExpression[callee.name='reject']",
  "CallExpression[callee.property.name='reject']",
].flatMap((site) =>
  ["NewExpression", "CallExpression"].map((made) => ({
    selector: `${site} > ${made}[callee.name=${BUILTIN_ERRORS}]`,
    message: THROWN,
  })),
)
const NO_MODULE_MOCKS = {
  selector: "CallExpression[callee.object.name='vi'][callee.property.name=/^(mock|doMock)$/]",
  message: "Inject an in-memory fake of the public interface instead of mocking modules.",
}
// A negated matcher asserts absence, as a privacy check does, so it pins no wording.
const MATCHER =
  "CallExpression[callee.property.name=/^(toBe|toEqual|toStrictEqual|toContain|toContainEqual|toMatch|toMatchObject|toThrow|toThrowError|toHaveProperty|toHaveTextContent)$/]" +
  ":not([callee.object.property.name='not'])"
// `expect.objectContaining(…)` and its kin; `expect.not.…` is negated.
const ASYMMETRIC =
  "CallExpression[callee.object.name='expect'][callee.property.name=/^(objectContaining|arrayContaining|stringContaining|stringMatching)$/]"
const copy = (target) => ({
  selector: [MATCHER, ASYMMETRIC]
    .flatMap((m) => [`${m} > ${target}`, `${m} > :matches(ObjectExpression, ArrayExpression) ${target}`])
    .join(", "),
  message: "Assert copy through the constant or error that owns it, not a literal.",
})
// Prose is a literal with a space.
const NO_COPY = [
  copy("Literal[value=/\\s/]"),
  copy("Literal[regex.pattern=/ /]"),
  copy("TemplateLiteral:has(TemplateElement[value.raw=/\\s/])"),
]
const COPY_ATTR = "JSXAttribute[name.name=/^(title|label|placeholder|aria-label|alt)$/]"
// Preamble "Storage": only platform storage touches browser storage or walletStorage's copy.
const STORAGE = "Read and write through a persistent store on the Database, or the platform storage helpers."
const STORAGE_GLOBALS = ["localStorage", "sessionStorage", "indexedDB"]
const STORAGE_IMPORTS = {
  group: ["**/walletStorage", "**/walletStorage.js"],
  importNames: ["walletStorage"],
  message: STORAGE,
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
const hookBan = (selector) => ({
  selector,
  message: "Import React's state and effect hooks from react where they run; do not re-export or alias them.",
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
// Style the preamble does not ask for.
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
const SINGLETON = "A page singleton (ZKM-1778): take it from openPage or openSession."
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
  [relative("savingsGateway")]: [
    "getSkySavings",
    "getSavingsTuple",
    "prefetchLiveSavingsApy",
    "useLiveSavingsApy",
    "useSavingsAvailable",
  ],
  [relative("withdrawalFee")]: ["activeWithdrawalExecutor", "activeWithdrawalFee", "useActiveWithdrawalFee"],
  [relative("oxideToken")]: ["currentTxAmountCap"],
}
const EFFECT = "Effect state (ZKM-1720): run the work in a screen flow, a runtime task or a store."
const EFFECT_HOOKS = ["useEffect", "useLayoutEffect", "useInsertionEffect"]
// Outside the useDomEffect wrappers, which hold the DOM-only effects.
const EFFECT_IMPORTS = [{ name: "react", importNames: EFFECT_HOOKS, message: EFFECT }]
const DOM_EFFECTS = "^(useDomEffect|useDomLayoutEffect)$"
const DEBT_PROPERTIES = [
  { object: "ContractService", property: "getInstance", message: SINGLETON },
  ...EFFECT_HOOKS.map((property) => ({ object: "React", property, message: EFFECT })),
]
const MODULE = "Module state: keep it in a store the session builds."
const TOP = ["Program", "Program > ExportNamedDeclaration"]
const DEFAULT = "Program > ExportDefaultDeclaration"
const HELD = [
  "NewExpression[callee.name=/^(Map|Set|WeakMap|WeakSet)$/]",
  "CallExpression[callee.name=/^(memoryStore|persistentStore|createExternalState)$/]",
]
// A const typed read-only, or a `memoryStore(…).readonly` sentinel, is not state.
const STATE_CONST =
  "VariableDeclarator:not([id.typeAnnotation.typeAnnotation.typeName.name=/^(ReadonlySet|ReadonlyMap|Readonly)$/])" +
  ":not([init.type='MemberExpression'][init.property.name='readonly'])"
const moduleState = (selector) => ({ selector, message: MODULE })
const DEBT_SYNTAX = [
  ...TOP.map((top) => moduleState(`${top} > VariableDeclaration[kind=/^(let|var)$/][declare!=true]`)),
  // Held anywhere in the initializer but inside a function.
  ...TOP.flatMap((top) =>
    HELD.map((held) =>
      moduleState(`${top} > VariableDeclaration[kind='const'] > ${STATE_CONST} ${held}:not(:function ${held})`),
    ),
  ),
  ...HELD.map((held) => moduleState(`${DEFAULT} > ${held}`)),
  moduleState("PropertyDefinition[static=true][readonly!=true]"),
  moduleState("PropertyDefinition[static=true][key.name=/^instances?$/]"),
  ...HELD.map((held) => moduleState(`PropertyDefinition[static=true] > ${held}.value`)),
  // `globalThis.x`, `globalThis.a.b` or `(globalThis as T).x`.
  moduleState("AssignmentExpression > MemberExpression.left:has(Identifier[name='globalThis'])"),
  // React's default import under another name would hide `X.useEffect`.
  {
    selector: "ImportDeclaration[source.value='react'] > ImportDefaultSpecifier[local.name!='React']",
    message: EFFECT,
  },
  {
    selector: `ImportExpression[source.value=/\\/(${["env", "oxideTuple", "savingsGateway", "withdrawalFee", "rollupStorage", "wallet", "activeTabSince", "oxideToken"].join("|")})(\\.[jt]sx?)?$/]`,
    message: SINGLETON,
  },
]

// Every disable turns named rules off for one line and names the issue that removes it.
const local = {
  rules: {
    "tagged-disable": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          untagged: "Name the issue that removes this disable: `-- ZKM-<n>`.",
          range: "Disable one line, with eslint-disable-next-line.",
          ruleless: "Name the rules this disable turns off.",
          inline: "Do not configure rules in a comment.",
        },
      },
      create: (context) => ({
        Program() {
          for (const comment of context.sourceCode.getAllComments()) {
            const [head, reason = ""] = comment.value.trim().split(/\s--+\s/, 2)
            const report = (messageId) => context.report({ loc: comment.loc, messageId })
            // No comment reconfigures a rule, quoted or not.
            if (/^eslint\s/.test(head)) report("inline")
            const disable = /^eslint-disable(-next-line|-line)?(?:\s+(\S.*))?$/s.exec(head)
            if (!disable) continue
            if (!disable[1]) report("range")
            else if (!disable[2]) report("ruleless")
            else if (!/^ZKM-\d+\b/.test(reason.trim())) report("untagged")
          }
        },
      }),
    },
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
    // Each read of a page-wide accessor, through any import of its module.
    "page-singleton": {
      meta: { type: "problem", schema: [], messages: { read: SINGLETON } },
      create: (context) => ({
        ImportDeclaration(node) {
          if (node.importKind === "type") return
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
  },
}
const jsxCopy = (selector) => ({ selector, message: "Render copy from the component's Foo.copy.ts." })
const WORDS = ["Literal[value=/[A-Za-z]/]", "TemplateLiteral:has(TemplateElement[value.raw=/[A-Za-z]/])"]
// Words in a child or copy attribute's `{…}`, directly or as a branch of `?:`, `&&`, `||` or `??`.
const NO_JSX_COPY = [
  jsxCopy("JSXText[value=/[A-Za-z]/]"),
  jsxCopy(`${COPY_ATTR} > ${WORDS[0]}`),
  ...[":matches(JSXElement, JSXFragment) > JSXExpressionContainer", `${COPY_ATTR} > JSXExpressionContainer`]
    .flatMap((slot) => ["", " > ConditionalExpression", " > LogicalExpression"].map((via) => `${slot}${via}`))
    .flatMap((slot) => WORDS.map((words) => jsxCopy(`${slot} > ${words}`))),
]

/**
 * @param {object} migrated
 * @param {string} migrated.tsconfigRootDir the package directory (`import.meta.dirname`)
 * @param {string[]} [migrated.engine] framework-free code: no React, no event emitters, no floating promises
 * @param {string[]} [migrated.react] hooks and components
 * @param {string[]} [migrated.views] components in folders: also no copy literals in JSX
 * @param {string[]} [migrated.tests] tests: no module mocks
 * @param {boolean} [migrated.copyFreeTests] tests also never assert copy
 * @param {string[]} [migrated.platformStorage] the platform storage code, which may touch storage directly
 * @param {string[]} [migrated.storageBaseline] migrated files that still touch storage directly; may only shrink
 * @param {string[]} [migrated.browserStorage] dev code, which may touch browser storage but not walletStorage
 * @param {boolean} [migrated.debt] the refactor's debt rules and tagged disables cover all of `src/`
 * @param {string[]} [migrated.domEffects] the useDomEffect wrappers, which may import React's effect hooks
 */
export function migrated({
  tsconfigRootDir,
  engine = [],
  react = [],
  views = [],
  tests = [],
  copyFreeTests = false,
  platformStorage = [],
  storageBaseline = [],
  browserStorage = [],
  debt = false,
  domEffects = [],
}) {
  const all = [...engine, ...react, ...views, ...tests]
  const debtSyntax = debt ? DEBT_SYNTAX : []
  const debtProperties = debt ? DEBT_PROPERTIES : []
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
  const imports = (...patterns) => ["error", { paths: debt ? EFFECT_IMPORTS : [], patterns }]
  return tseslint.config(
    { ignores: ["dist/**"] },
    {
      files: SOURCE,
      languageOptions: { parser: tseslint.parser },
      // Registered so the disable comments in files outside `all` resolve.
      plugins: { "@typescript-eslint": tseslint.plugin, "react-hooks": reactHooks },
      rules: {
        "no-restricted-syntax": ["error", ...NO_HOOK_REEXPORT, ...debtSyntax],
        "no-restricted-imports": imports(),
        "no-restricted-properties": ["error", ...debtProperties],
      },
    },
    debt
      ? {
          files: [...SOURCE, ...all],
          plugins: { local },
          linterOptions: { reportUnusedDisableDirectives: "error" },
          rules: { "local/tagged-disable": "error" },
        }
      : { files: SOURCE, ignores: all, linterOptions: { reportUnusedDisableDirectives: "off" } },
    debt && { files: SOURCE, rules: { "local/page-singleton": "error" } },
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
        { group: ["react", "react-dom", "react/*"], message: "The engine runs without React." },
        { group: ["eventemitter3", "**/GlobalEventEmitter"], message: "State changes go through stores." },
        ...(storage ? [STORAGE_IMPORTS] : []),
      ),
    ),
    engine.length + react.length + views.length > 0 && {
      files: [...engine, ...react, ...views],
      ignores: [...storageExempt, ...browserStorage],
      rules: {
        ...STORAGE_RULES,
        "no-restricted-properties": [...STORAGE_RULES["no-restricted-properties"], ...debtProperties],
      },
    },
    react.length + views.length > 0 && {
      files: [...react, ...views],
      ignores: [...storageExempt, ...engine],
      rules: { "no-restricted-imports": imports(STORAGE_IMPORTS) },
    },
    react.length + views.length > 0 && {
      files: [...react, ...views],
      plugins: { "react-hooks": reactHooks },
      rules: {
        ...reactHooks.configs.recommended.rules,
        "react-hooks/exhaustive-deps": ["warn", { additionalHooks: DOM_EFFECTS }],
      },
    },
    ...exempting([...react, ...views], "no-restricted-syntax", syntax([...NO_SWALLOW, ...NO_THROW])),
    ...exempting(views, "no-restricted-syntax", syntax([...NO_SWALLOW, ...NO_THROW, ...NO_JSX_COPY])),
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
