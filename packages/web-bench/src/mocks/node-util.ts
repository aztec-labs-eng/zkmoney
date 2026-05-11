/* eslint-disable @typescript-eslint/no-explicit-any */
export const inspect = (obj: any): string => {
  try {
    return JSON.stringify(obj, null, 2)
  } catch {
    return String(obj)
  }
}

export const format = (fmt: string, ...args: any[]): string => {
  return fmt.replace(/%[sdj%]/g, (match) => {
    if (match === "%%") return "%"
    if (args.length === 0) return match
    const arg = args.shift()
    switch (match) {
      case "%s":
        return String(arg)
      case "%d":
        return Number(arg).toString()
      case "%j":
        return JSON.stringify(arg)
      default:
        return match
    }
  })
}

export const deprecate = (fn: (...args: any[]) => any) => fn

export const promisify = (fn: (...args: any[]) => any) => {
  return (...args: any[]) =>
    new Promise((resolve, reject) => {
      fn(...args, (err: any, result: any) => {
        if (err) reject(err)
        else resolve(result)
      })
    })
}

export default { inspect, format, deprecate, promisify }
