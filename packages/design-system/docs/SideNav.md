---
title: SideNav
category: Navigation
---
Desktop vertical navigation rail: an optional brand slot on top, icon + label nav items, a flexible
spacer, and a footer slot (typically the connected account). The active item gets the brighter pill
treatment; items take an optional `badge` string for counts. This is the desktop counterpart of
`TabBar`, which stays the phone-width bottom bar.

`collapsed` forces the 72px icon rail: labels and badges hide, and only the first child of the
brand and footer slots stays visible, so lead those slots with an icon or avatar. The component
does not watch the viewport itself; drive `collapsed` from a `matchMedia` hook, or re-apply the
`zkm-sidenav--collapsed` class from a wrapper media query.
