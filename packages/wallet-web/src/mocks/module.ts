// Mock for Node.js 'module' module in browser
// createRequire is a Node.js-only API for creating require functions

export const createRequire = () => {
  return () => {
    throw new Error("createRequire() is a Node.js-only API and cannot be used in browser")
  }
}

export default {
  createRequire,
}
