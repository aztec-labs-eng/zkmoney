// Mock for Node.js 'os' module in browser

export const tmpdir = () => "/tmp"
export const homedir = () => "/home/user"
export const platform = () => "browser"
export const arch = () => "x64"
export const cpus = () => []
export const totalmem = () => 0
export const freemem = () => 0
export const hostname = () => "localhost"
export const type = () => "Browser"
export const release = () => "1.0.0"
export const EOL = "\n"

export default {
  tmpdir,
  homedir,
  platform,
  arch,
  cpus,
  totalmem,
  freemem,
  hostname,
  type,
  release,
  EOL,
}
