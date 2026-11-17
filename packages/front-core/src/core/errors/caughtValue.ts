/** Whether `e` is the runtime out of memory, in every branch of an aggregate. */
export function isOutOfMemory(e: unknown): boolean {
  if (e instanceof AggregateError) return e.errors.length > 0 && e.errors.every(isOutOfMemory)
  return e instanceof Error && e.message === "Out of memory"
}

/** A report's text for a thrown value that is not an `Error`. It never prints the value's data. */
export function nonErrorMessage(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return String(raw)
  try {
    return objectMessage(raw as Record<string, unknown>)
  } catch {
    return "Non-Error object that cannot be read"
  }
}

function objectMessage(raw: Record<string, unknown>): string {
  const { message, shortMessage, code } = raw
  const text = [message, shortMessage].find(
    (v): v is string => typeof v === "string" && v.trim() !== "",
  )
  const codeText = typeof code === "number" || typeof code === "string" ? String(code) : undefined
  if (text) return codeText ? `${text} (code ${codeText})` : text
  if (codeText) return `Error code ${codeText}`
  const keys = Object.keys(raw).filter((k) => /^[A-Za-z_$][\w$]{0,31}$/.test(k))
  if (keys.length === 0) return "Non-Error object with no named keys"
  return `Non-Error object with keys: ${keys.slice(0, 10).join(", ")}`
}
