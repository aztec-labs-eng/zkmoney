export const createRequire = () => {
  return () => {
    throw new Error("createRequire() is a Node.js-only API and cannot be used in browser")
  }
}

export default { createRequire }
