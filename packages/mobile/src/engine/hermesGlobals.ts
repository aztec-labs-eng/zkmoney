// Globals the engine's code reads at load that Hermes lacks.
// Oxide's libraries read Node's global Buffer.
globalThis.Buffer ??= require("buffer").Buffer
// Labs' L1 deploy code, which the engine never runs, adds an exit listener.
process.once ??= () => process
// ponytail: Latin digits only; amount input in other numbering systems needs Hermes Intl support.
Intl.supportedValuesOf ??= () => ["latn"]
