---
category: Payments
---
A QR code drawn as the web wallet's `StyledQr` draws it: round modules, rounded finder corners and the app's brand tile in the middle. `value` is what a scanner gets, unchanged. `busy` puts a spinner in the tile's place while the code is about to change.

A value too long for a code shows a line asking for a shorter note instead. Set the code on white so any camera reads it, as `QrCard` does.
