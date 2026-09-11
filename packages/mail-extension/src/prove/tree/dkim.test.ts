/**
 * `dkimKeyHash` against `invoice_dkim::dkim_key_hash`, pinned to the same entry in both: the key of
 * the circuit's own DKIM vectors, published for `telcom.example`.
 */

import { describe, expect, it } from "vitest"

import { barrettReduction, dkimKeyHash, toLimbs } from "./dkim"

/** `invoice_dkim::vectors::MODULUS`, as one integer. */
const MODULUS = BigInt(
  "0xd0478ca1adfa6c9f4f09e08142a31f02d34f8f60e858cf03bbf3cc8d3ef0b6f5a45f22b19278aa731b4510c2ea235cf527d449ac8c35f8a902221d1879b4349641a5588dd8bd2e9318444ad3acf8bdc36bf35bf935926a853f72d7eff4ebe8e5a3cc858e5eefaa4cb40be46e8b93cb20975303a3d97d5157ae7ac1458da7941497638511e915639020789ab4e87775f7dbe55f1f765c6b5a4dfe8ccd01835ef76f99d377ec1c52423132f199cb492112cc53dee223726a11c12890ab602585d349de4e99bed5759c212867e54d00036851553d3d06add76e70eae12cb5e02d595b738eca3596afd4b363ebafb537c7ffd93334c155afd896fdb8c0279b757a67",
)

const LIMBS = toLimbs(MODULUS)
const REDC = toLimbs(barrettReduction(MODULUS))

describe("dkimKeyHash", () => {
  it("is the registry entry `the_key_entry_is_bound_to_the_signing_domain` pins", () => {
    expect(dkimKeyHash("telcom.example", LIMBS, REDC)).toBe(
      0x1eb65afbed5b1cd86b069ebeed6f8e0a46ebea9ed642c412dad1c01cb2468633n,
    )
  })

  it("is a different entry under another d=", () => {
    expect(dkimKeyHash("mail.telcom.example", LIMBS, REDC)).not.toBe(
      dkimKeyHash("telcom.example", LIMBS, REDC),
    )
  })
})
