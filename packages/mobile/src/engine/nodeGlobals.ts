// Oxide's libraries read Node's global Buffer, which Hermes lacks.
globalThis.Buffer ??= require("buffer").Buffer
// Labs' L1 deploy code, which the engine never runs, adds an exit listener at load.
process.once ??= () => process
