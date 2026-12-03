# Cuts the LimeZu art you bought into web/assets-limezu.js (tools/import_limezu.sh): ImageMagick 7 and Python, no
# network at run time (the script runs it with --network none), your own user id, the packs mounted read-only.
FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
RUN apk add --no-cache python3 imagemagick
WORKDIR /repo
