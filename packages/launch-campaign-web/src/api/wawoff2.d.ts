declare module "wawoff2/decompress.js" {
  /** WOFF2 font bytes to plain sfnt (TTF/OTF) bytes. */
  export default function decompress(woff2: Uint8Array): Promise<Uint8Array>
}
