/** Sen, the one typeface. The files sit in this package's fonts folder, with their license (OFL.txt). */
export const fontFamily = "Sen"

/** The variable font the web serves: one file for every weight from 400 to 800. */
export const variableFont = { file: "Sen-VariableFont.ttf", weights: [400, 800] } as const

/**
 * Static instances of the variable font, one per weight, for a platform that picks a file by weight, as React
 * Native does on iOS. `name` is the family the platform registers the file under.
 */
export const staticFonts = {
  400: { name: "Sen-Regular", file: "Sen-Regular.ttf" },
  500: { name: "Sen-Medium", file: "Sen-Medium.ttf" },
  600: { name: "Sen-SemiBold", file: "Sen-SemiBold.ttf" },
  700: { name: "Sen-Bold", file: "Sen-Bold.ttf" },
} as const

export type FontWeight = keyof typeof staticFonts
