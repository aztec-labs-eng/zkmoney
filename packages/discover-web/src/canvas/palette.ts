import { hexToRgb, type RGB } from "../engine/math"

/** Canvas palette derived from the zk.money design tokens (src/styles/tokens.css). */
export const P: Record<string, RGB> = {
  purple: hexToRgb("#a000ff"),
  purpleSoft: hexToRgb("#ad33ff"),
  blue: hexToRgb("#0099ff"),
  blueSoft: hexToRgb("#47b3ff"),
  ink: hexToRgb("#070707"),
  text: hexToRgb("#fdfdfd"),
  textDim: hexToRgb("#bfc2d7"),
  gold: hexToRgb("#eed04e"),
  green: hexToRgb("#56e79d"),
  pink: hexToRgb("#fe708b"),
  indigo: hexToRgb("#1a1046"),
  violetDeep: hexToRgb("#3b1d84"),
}

export const FONT_STACK = `"Sen", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`
