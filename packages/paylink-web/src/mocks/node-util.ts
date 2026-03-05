export const inspect = (obj: unknown): string => {
  try {
    return JSON.stringify(obj, null, 2)
  } catch {
    return String(obj)
  }
}

export const format = (input: string, ...args: unknown[]): string => {
  let i = 0
  return input.replace(/%[sdj%]/g, (token) => {
    if (token === "%%") return "%"
    const arg = args[i++]
    if (token === "%s") return String(arg)
    if (token === "%d") return Number(arg).toString()
    if (token === "%j") return JSON.stringify(arg)
    return token
  })
}

export default { inspect, format }
