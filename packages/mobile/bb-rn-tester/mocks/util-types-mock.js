function isAnyArrayBuffer(value) {
  return (
    value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer)
  )
}

module.exports = { isAnyArrayBuffer, default: { isAnyArrayBuffer } }
