/** A page the circuit has no witness for. Named before a proof pays for finding out. */
export class PageRefused extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "PageRefused"
  }
}
