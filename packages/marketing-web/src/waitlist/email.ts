export type EmailProblem = "missing" | "invalid"

// The HTML spec's valid email address, with at least one dot in the domain: a list needs a
// top-level domain to email.
const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/i

/** What is wrong with an address the visitor typed, or undefined when it can join a list. */
export function emailProblem(value: string): EmailProblem | undefined {
  const email = value.trim()
  if (!email) return "missing"
  if (email.length > 254 || !EMAIL.test(email)) return "invalid"
  return undefined
}
