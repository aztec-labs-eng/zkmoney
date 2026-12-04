// Which components have styles of their own, for debt-check's component-folder rule. Tests:
// `node --test scripts/debt-check-styles.test.mjs`.

const CLASS = /^[a-z][\w-]*$/i
const COMPARED_BEFORE = /[!=]==?\s*$/
const COMPARED_AFTER = /^\s*[!=]==?/

// Adds the literals of the `{…}` expression opening at `start`; returns the index of its `}`.
// Literals are quoted strings and template text, except the operands of a comparison.
const scanExpression = (text, start, add) => {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === "{") depth++
    else if (c === "}" && --depth === 0) return i
    else if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1)
      if (end < 0) return text.length
      const compared =
        COMPARED_BEFORE.test(text.slice(Math.max(0, i - 6), i)) ||
        COMPARED_AFTER.test(text.slice(end + 1, end + 6))
      if (!compared) add(text.slice(i + 1, end))
      i = end
    } else if (c === "`") {
      let j = i + 1
      let chunk = ""
      while (j < text.length && text[j] !== "`") {
        if (text.startsWith("${", j)) {
          add(chunk)
          chunk = ""
          j = scanExpression(text, j + 1, add) + 1
        } else chunk += text[j++]
      }
      add(chunk)
      i = j
    }
  }
  return text.length
}

// The class names in a file's `className` (and `fooClassName`) values: a quoted value, or the
// literals of a `{…}` value (template text, ternary branches, array items). Other attributes, such
// as `data-testid`, are not read.
export const classesOf = (text) => {
  const names = new Set()
  const add = (value) => {
    for (const name of value.split(/\s+/)) if (CLASS.test(name)) names.add(name)
  }
  for (const m of text.matchAll(/\b\w*[cC]lassName\s*[=:]\s*/g)) {
    const at = m.index + m[0].length
    const open = text[at]
    if (open === '"' || open === "'") add(text.slice(at + 1, text.indexOf(open, at + 1)))
    else if (open === "{") scanExpression(text, at, add)
  }
  return names
}

// How many files use each class name.
export const classUsersOf = (texts) => {
  const users = new Map()
  for (const text of texts)
    for (const name of classesOf(text)) users.set(name, (users.get(name) ?? 0) + 1)
  return users
}

// A CSS module beside the component is its own; one from another folder is a shared sheet.
export const hasOwnStyles = (text, classUsers) =>
  /from\s+["']\.\/[^"'/]*\.module\.css["']/.test(text) ||
  [...classesOf(text)].some((name) => classUsers.get(name) === 1)
