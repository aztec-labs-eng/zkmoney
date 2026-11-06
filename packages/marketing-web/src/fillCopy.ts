import { copy } from "./copy"

export const placeholder = /\{\{([\w.]+)\}\}/

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export const fillCopy = (html: string) =>
  html.replace(new RegExp(placeholder, "g"), (_, path: string) => {
    const value = path.split(".").reduce((node: any, key) => node?.[key], copy)
    if (typeof value !== "string") throw new Error(`{{${path}}} is not a string in copy.ts`)
    return escape(value)
  })
