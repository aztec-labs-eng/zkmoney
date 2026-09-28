import type { SipaOrigin } from "@obsidion/front-core"

/** The origin capture deposits derive from; the observer fixture maps its implementation to the demo portal. */
export const DEMO_ORIGIN: SipaOrigin = {
  sipaFactory: "0xfac7fac7fac7fac7fac7fac7fac7fac7fac7fac7",
  implementation: "0x1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e",
  intentHash: "0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
  rollupVersion: "1821665230",
  resweepable: false,
  protocol: "legacy-eoa",
  recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
}
