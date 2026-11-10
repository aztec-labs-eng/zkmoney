import assert from "node:assert/strict"
import { test } from "node:test"
import { classesOf, classUsersOf, hasOwnStyles } from "./debt-check-styles.mjs"

const shared = `<div className="ww-send-to__note">x</div>`
const ownStylesOf = (component) => hasOwnStyles(component, classUsersOf([component, shared]))

test("reads only className values, not other attributes", () => {
  const row = `<div className="ww-send-to__note" data-testid="broadcast-status" data-status="unknown">`
  assert.deepEqual([...classesOf(row)], ["ww-send-to__note"])
})

test("a component with shared classes and a unique data-testid needs no CSS module", () => {
  const component = `<div className="ww-send-to__note" data-testid="broadcast-status" data-status="unknown">`
  assert.equal(ownStylesOf(component), false)
})

test("a class no other file uses is a style of its own", () => {
  assert.equal(ownStylesOf(`<div className="ww-send-to__note ww-only-here">`), true)
  assert.equal(ownStylesOf(`import styles from "./Foo.module.css"`), true)
  assert.equal(ownStylesOf(`import flow from "../../ui/flow/flow.module.css"`), false)
})

test("reads template text, ternary branches and arrays, but not comparison operands", () => {
  const text = [
    '<a className={`zkm-field${error ? " zkm-field--error" : ""} ${styles.box}`} />',
    `<b className={phase === "confirm" ? "ww-warning" : "ww-plain"} />`,
    `<c className={["ww-entry", open && "ww-entry--open"].join(" ")} />`,
    `<d overlayClassName="ww-overlay" title="Not a class" />`,
  ].join("\n")
  assert.deepEqual([...classesOf(text)].sort(), [
    "ww-entry",
    "ww-entry--open",
    "ww-overlay",
    "ww-plain",
    "ww-warning",
    "zkm-field",
    "zkm-field--error",
  ])
})
