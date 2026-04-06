const customInspectSymbol = Symbol.for("nodejs.util.inspect.custom")

function inspect(obj, options) {
  if (obj && typeof obj[customInspectSymbol] === "function") {
    return obj[customInspectSymbol]()
  }
  try {
    return JSON.stringify(obj, null, 2)
  } catch (e) {
    return String(obj)
  }
}

inspect.custom = customInspectSymbol

function format(formatStr, ...args) {
  if (typeof formatStr !== "string") {
    return [formatStr, ...args]
      .map((arg) => {
        if (typeof arg === "object") {
          try { return JSON.stringify(arg) } catch (e) { return String(arg) }
        }
        return String(arg)
      })
      .join(" ")
  }
  let str = formatStr
  let argIndex = 0
  str = str.replace(/%[sdjo]/g, (match) => {
    if (argIndex >= args.length) return match
    const arg = args[argIndex++]
    switch (match) {
      case "%s": return String(arg)
      case "%d": return Number(arg)
      case "%j": try { return JSON.stringify(arg) } catch (e) { return "[Circular]" }
      case "%o": return inspect(arg)
      default: return match
    }
  })
  if (argIndex < args.length) {
    str += " " + args.slice(argIndex).map((arg) => {
      if (typeof arg === "object") {
        try { return JSON.stringify(arg) } catch (e) { return String(arg) }
      }
      return String(arg)
    }).join(" ")
  }
  return str
}

module.exports = { inspect, format, default: { inspect, format } }
