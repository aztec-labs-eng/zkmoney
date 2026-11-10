# payjoin's ohttp-relay at a pinned crate version and its own lock file. No default features: they
# open GET and CONNECT tunnels to the gateway. 0.0.11 does not compile without the optional
# `futures` and `rustls` dependencies, which turn on no tunnel.
FROM rust:1.87-slim-bookworm@sha256:437507c3e719e4f968033b88d851ffa9f5aceeb2dcc2482cc6cb7647811a55eb AS build
RUN cargo install ohttp-relay@0.0.11 --locked --no-default-features --features futures,rustls \
  --root /out

FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc
COPY --from=build /out/bin/ohttp-relay /usr/local/bin/ohttp-relay
USER 65534:65534
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/ohttp-relay"]
