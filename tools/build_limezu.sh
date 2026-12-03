#!/bin/sh
# Builds web/assets-limezu.js from Vladimir's own copy of LimeZu Modern Office Revamped and Modern Interiors (16x16);
# Modern Exteriors is optional (the pigeon on the window sill). Never commit the output or the pack files (see THIRD_PARTY.md).
#   tools/build_limezu.sh <Modern_Office_Revamped dir> <moderninteriors-win dir> [out.js] [--ext <modernexteriors-win dir>]
exec python3 -I "$(dirname "$0")/build_limezu.py" "$@"
