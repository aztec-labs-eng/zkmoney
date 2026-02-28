export const createRequire = () => {
  return () => {
    throw new Error("createRequire() is not available in the browser")
  }
}

export default { createRequire }
