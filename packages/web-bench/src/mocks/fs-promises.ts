export const mkdir = () => Promise.resolve()
export const mkdtemp = () => Promise.resolve("/tmp/mock-temp-dir")
export const readFile = () => Promise.resolve("")
export const writeFile = () => Promise.resolve()
export const readdir = () => Promise.resolve([])
export const stat = () => Promise.resolve({ isDirectory: () => false })
export const rm = () => Promise.resolve()
export const existsSync = () => false
// Node-only executable probes may be imported transitively by Aztec even though the browser never
// invokes Foundry. Report every candidate as unavailable so the probe cannot select a host binary.
export const constants = { F_OK: 0, X_OK: 1 }
export const accessSync = () => {
  throw new Error("filesystem executable probes are unavailable in the browser")
}
export const readFileSync = () => ""
export const writeFileSync = () => {}
export const mkdirSync = () => {}
export const rmSync = () => {}
export const rmdirSync = () => {}
export const unlinkSync = () => {}
export const readdirSync = () => []
export const statSync = () => ({ isDirectory: () => false })
export const mkdtempSync = () => "/tmp/mock-temp-dir"
export const cpSync = () => {}
export const realpathSync = (p: string) => p
export const utimesSync = () => {}
export const appendFileSync = () => {}
export const access = () => Promise.resolve()
export const unlink = () => Promise.resolve()
export const rmdir = () => Promise.resolve()

export const promises = {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  stat,
  rm,
  access,
  unlink,
  rmdir,
}

export default {}
