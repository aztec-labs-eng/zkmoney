/** The build-time profile module as `vite dev` serves it: nothing baked, unless a test sets a pin. */
export default undefined

export let bakedOhttpPin: unknown = undefined

export function setBakedOhttpPin(pin: unknown) {
  bakedOhttpPin = pin
}
