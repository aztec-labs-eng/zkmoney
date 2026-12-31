// The page's stores in a real browser, for pageStores.browser.mjs, which drives them through
// `window.stores`. Keys cross as hex, and the absence of a key as null.
import { SqliteEncryptionError } from "@aztec-labs/kv-store/sqlite-opfs"
import { openPageStores, removePageData } from "../../src/platform/pageStores"
import { openPxeStore } from "../../src/platform/pxeStore"
import { openWalletStore } from "../../src/platform/walletStore"

const PROBE = "probe"
const bytes = (hex: string | null) =>
  hex === null ? undefined : Uint8Array.from(Buffer.from(hex, "hex"))

async function failureOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run()
    return undefined
  } catch (e) {
    return e instanceof SqliteEncryptionError ? `SqliteEncryptionError:${e.code}` : String(e)
  }
}

const stores = {
  /** Writes `marker` many times into each store, each opened on its own with its own key. */
  async write(rollup: string, keys: { pxe: string | null; wallet: string | null }, marker: string) {
    const pxe = await openPxeStore(rollup, bytes(keys.pxe))
    const map = pxe.store.openMap<string, string>(PROBE)
    await pxe.store.transactionAsync(async () => {
      for (let i = 0; i < 500; i++) await map.set(`k${i}`, marker + i)
    })
    await pxe.store.close()
    const wallet = await openWalletStore(rollup, bytes(keys.wallet))
    await wallet.backend.apply(
      Array.from({ length: 500 }, (_, i) => [`k${i}`, marker + i] as const),
    )
    await wallet.close()
  },

  /** Opens both stores as the boot does, and reads back what `write` put in each. */
  async read(rollup: string, key: string | null) {
    const { pxe, saved } = await openPageStores(rollup, bytes(key))
    try {
      return {
        pxe: (await pxe.store.openMap<string, string>(PROBE).getAsync("k0")) ?? null,
        wallet: (await saved.backend.get("k0")) ?? null,
      }
    } finally {
      await pxe.store.close()
      await saved.close()
    }
  },

  /** How opening the PXE's store with `key` fails, without the page's recovery. */
  openPxeFailure: (rollup: string, key: string | null) =>
    failureOf(async () => (await openPxeStore(rollup, bytes(key))).store.close()),

  /** Every file in the page's OPFS, and whether its bytes hold `marker`. */
  async files(marker: string) {
    const found: { path: string; size: number; marker: boolean }[] = []
    const walk = async (dir: FileSystemDirectoryHandle, path: string) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle instanceof FileSystemDirectoryHandle) {
          await walk(handle, `${path}/${name}`)
          continue
        }
        const file = await (handle as FileSystemFileHandle).getFile()
        const text = new TextDecoder("latin1").decode(await file.arrayBuffer())
        found.push({ path: `${path}/${name}`, size: file.size, marker: text.includes(marker) })
      }
    }
    await walk(await navigator.storage.getDirectory(), "")
    return found
  },

  /**
   * Signs out as the page does: with the PXE's store still open under `key`, so that the delete
   * fails, when `holdOpen` is set, and with an app that cannot forget its key when `forgetFails`
   * is. Says whether the sign-out rejected, how many files OPFS held when the app was asked to
   * forget the key, and how many it holds after.
   */
  async removePageData(
    rollup: string,
    key: string | null,
    holdOpen: boolean,
    forgetFails: boolean,
  ) {
    const held = holdOpen ? await openPxeStore(rollup, bytes(key)) : undefined
    let filesAtForget: number | undefined
    const failure = await failureOf(() =>
      removePageData({
        read: () => Promise.reject(new Error("not read")),
        forget: async () => {
          filesAtForget = (await stores.files("")).length
          if (forgetFails) throw new Error("the app could not delete the key")
        },
      }),
    )
    await held?.store.close()
    return {
      rejected: failure !== undefined,
      filesAtForget,
      files: (await stores.files("")).length,
    }
  },

  /** Empties the page's OPFS, so each test starts from nothing. */
  clear: () => removePageData(),
}

Object.assign(window, { stores })
