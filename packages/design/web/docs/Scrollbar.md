---
category: Foundations
---

One scrollbar for the whole wallet, set once in `styles.css` and inherited by every scroll container
with no class to add: the page, the side rail, the phone drawer, sheets and dialogs, popovers and
menus, lists and threads, and text areas. It is the Contacts thread's bar from the frames
(`2643:54602`): a 6px thumb with a 3px radius on a faint track.

The tokens are `--scrollbar-size` (6px), `--scrollbar-radius` (3px), `--scrollbar-thumb` (ink at
35%), `--scrollbar-thumb-hover` (ink at 50%) and `--scrollbar-track` (ink at 6%). The ink follows
the theme. Chromium and Safari draw the bar with `::-webkit-scrollbar`. Firefox has no such
pseudo-elements, so it gets `scrollbar-width: thin` and `scrollbar-color` from the same tokens, at
its own thin width. The rule applies only with a fine pointer (`hover: hover` and `pointer: fine`),
so touch screens keep their native overlay bars.

Do not style a scrollbar locally. In Chromium, `scrollbar-width` or `scrollbar-color` on an element
switches off the shared `::-webkit-scrollbar` rules for it, so a local "thin" bar comes out wider
than this one. To keep content from moving sideways when the bar appears, give a scroll container
`scrollbar-gutter: stable`, as the page (`.ww-main`) and the rail's body do. The rail puts that
gutter in its own padding, so its entries keep their width.

Hidden by design, each with `scrollbar-width: none` and `display: none` on its
`::-webkit-scrollbar`: the Explore carousel's track (`.zkm-promo-carousel__track`), the Wallet
page's quick slides (`.quickSlides`) and the phone's payment method banners (`.ww-method-banners`).
Sheets (`.ww-modal`) only inset the track by 24px at each end, to clear their rounded corners. The
tab bar does not scroll.
