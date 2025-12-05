/**
 * Mock for node:util module
 *
 * This mock provides the `inspect` and `format` functions used by foundation's
 * JSON-RPC client and other modules.
 *
 * In React Native, we provide compatible implementations that work with console.log.
 */

// Create a symbol for custom inspection (compatible with Node.js util.inspect.custom)
const customInspectSymbol = Symbol.for("nodejs.util.inspect.custom")

/**
 * Mock inspect function for React Native
 * In Node.js, util.inspect() formats objects for display.
 * In React Native, we just stringify the object.
 */
function inspect(obj, options) {
  // If the object has a custom inspect method, use it
  if (obj && typeof obj[customInspectSymbol] === "function") {
    return obj[customInspectSymbol]()
  }

  // Otherwise, just stringify it
  try {
    return JSON.stringify(obj, null, 2)
  } catch (e) {
    return String(obj)
  }
}

// Attach the custom symbol to the inspect function (Node.js compatibility)
inspect.custom = customInspectSymbol

/**
 * Mock format function for React Native
 * In Node.js, util.format() is like printf-style formatting.
 * We provide a simple implementation that handles basic cases.
 */
function format(formatStr, ...args) {
  if (typeof formatStr !== "string") {
    // If first arg is not a string, just join all args
    return [formatStr, ...args]
      .map((arg) => {
        if (typeof arg === "object") {
          try {
            return JSON.stringify(arg)
          } catch (e) {
            return String(arg)
          }
        }
        return String(arg)
      })
      .join(" ")
  }

  // Simple placeholder replacement
  let str = formatStr
  let argIndex = 0

  // Replace %s, %d, %j, %o placeholders
  str = str.replace(/%[sdjo]/g, (match) => {
    if (argIndex >= args.length) return match

    const arg = args[argIndex++]

    switch (match) {
      case "%s": // string
        return String(arg)
      case "%d": // number
        return Number(arg)
      case "%j": // JSON
        try {
          return JSON.stringify(arg)
        } catch (e) {
          return "[Circular]"
        }
      case "%o": // object
        return inspect(arg)
      default:
        return match
    }
  })

  // Append remaining args
  if (argIndex < args.length) {
    str +=
      " " +
      args
        .slice(argIndex)
        .map((arg) => {
          if (typeof arg === "object") {
            try {
              return JSON.stringify(arg)
            } catch (e) {
              return String(arg)
            }
          }
          return String(arg)
        })
        .join(" ")
  }

  return str
}

// Export both named and default for compatibility
export { inspect, format }

export default {
  inspect,
  format,
}
