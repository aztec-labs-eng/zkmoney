// A lint rule written as the code it rejects. `$name` matches any expression and must read the same
// at each use; `$_` matches anything. Type annotations and parentheses do not affect a match, and a
// function may return its value from a block.
import { parser } from "typescript-eslint"

const IGNORED = new Set([
  "parent",
  "loc",
  "range",
  "raw",
  "optional",
  "typeAnnotation",
  "returnType",
  "typeArguments",
  "typeParameters",
])
const FUNCTION = /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/

const parse = (code) => parser.parseForESLint(`(${code})`, { range: true }).ast.body[0].expression

const returned = (body) =>
  body.type !== "BlockStatement"
    ? body
    : body.body.length === 1 && body.body[0].type === "ReturnStatement"
      ? body.body[0].argument
      : undefined

function matches(want, got, source, captured = new Map()) {
  const text = (node) => (node.type === "Identifier" ? node.name : source.getText(node))
  const match = (w, g) => {
    if (Array.isArray(w))
      return Array.isArray(g) && w.length === g.length && w.every((item, i) => match(item, g[i]))
    if (w === null || typeof w !== "object") return w === g
    if (g === null || typeof g !== "object") return false
    if (w.type === "Identifier" && w.name.startsWith("$")) {
      if (w.name === "$_") return true
      if (captured.has(w.name)) return captured.get(w.name) === text(g)
      captured.set(w.name, text(g))
      return true
    }
    if (FUNCTION.test(w.type) && FUNCTION.test(g.type)) {
      const body = returned(g.body)
      return w.async === g.async && match(w.params, g.params) && !!body && match(w.body, body)
    }
    return w.type === g.type && Object.keys(w).every((k) => IGNORED.has(k) || match(w[k], g[k]))
  }
  return match(want, got)
}

/**
 * @param {object} rule
 * @param {string[]} rule.invalid the rejected code, one expression each
 * @param {string} rule.message what to do instead
 * @param {string[]} [rule.homes] path suffixes of the files that implement the preferred call
 */
export function codePatternRule({ invalid, message, homes = [] }) {
  const patterns = invalid.map(parse)
  const selectorOf = ({ type }) => (FUNCTION.test(type) ? ":function" : type)
  return {
    meta: { type: "problem", schema: [], messages: { rejected: message } },
    create(context) {
      if (homes.some((home) => context.filename.endsWith(home))) return {}
      const check = (selector) => (node) => {
        const hit = patterns.some(
          (p) => selectorOf(p) === selector && matches(p, node, context.sourceCode),
        )
        if (hit) context.report({ node, messageId: "rejected" })
      }
      return Object.fromEntries(
        [...new Set(patterns.map(selectorOf))].map((selector) => [selector, check(selector)]),
      )
    },
  }
}
