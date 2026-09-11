//! One glyph-table slot, justified against its font's objects. The step is
//! `pdf_objects::steps::font`.

use inflate::InflateWitness;
use pdf_objects::fold::{commit, State, Step};
use pdf_objects::steps::{CMAP_B, CMAP_C, CMAP_P, CMAP_T, font, FontAt, FontRegions, STM_P, stm_of};
use pdf_text::font::FontTable;

fn main(
    state: State,
    stm: [u8; STM_P],
    table: FontTable,
    at: FontAt,
    regions: FontRegions,
    cmap: InflateWitness<CMAP_C, CMAP_P, CMAP_T, CMAP_B>,
    keys_commit: Field,
) -> pub Step {
    let s = font(state, stm_of(state, stm), table, at, regions, cmap);
    Step { state_in: commit(state), state_out: commit(s), keys_commit }
}
