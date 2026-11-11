import { copy } from "./copy"

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export const fillCopy = (html: string) =>
  html.replace(/\{\{([\w.]+)\}\}/g, (_, path: string) => {
    const value = path.split(".").reduce((node: any, key) => node?.[key], copy)
    if (typeof value !== "string") throw new Error(`{{${path}}} is not a string in copy.ts`)
    return escape(value)
  })
