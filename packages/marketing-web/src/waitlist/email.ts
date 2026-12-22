export type EmailProblem = "missing" | "invalid"

const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/i

export function emailProblem(value: string): EmailProblem | undefined {
  const email = value.trim()
  if (!email) return "missing"
  if (email.length > 254 || !EMAIL.test(email)) return "invalid"
  return undefined
}
