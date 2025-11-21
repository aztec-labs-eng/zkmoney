// Mock for Node.js 'util' module in browser
// inspect is used for debugging/logging objects

export const inspect = (obj: any, options?: any): string => {
  // Simple mock - just stringify the object
  try {
    return JSON.stringify(obj, null, 2)
  } catch (e) {
    return String(obj)
  }
}

export const format = (format: string, ...args: any[]): string => {
  // Simple mock for util.format
  return format.replace(/%[sdj%]/g, (match) => {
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

export const deprecate = (fn: (...args: any[]) => any, _msg: string) => {
  return fn
}

export const promisify = (fn: (...args: any[]) => any) => {
  return (...args: any[]) => {
    return new Promise((resolve, reject) => {
      fn(...args, (err: any, result: any) => {
        if (err) reject(err)
        else resolve(result)
      })
    })
  }
}

export default {
  inspect,
  format,
  deprecate,
  promisify,
}
