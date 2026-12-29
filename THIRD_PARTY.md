# Third-party material

Every source below was read again on 2026-12-03. What this repository carries is listed first; what it never carries
(paid art, music, voice models) is listed after it, with where to get it.

## In this repository

| What | Source | Licence | Where |
|---|---|---|---|
| Character wardrobe layers (128×96 sheets: body, hair, clothes, shoes), coloured and stacked at build time into 16 looks | [pixel-agents-hq/pixel-agents](https://github.com/pixel-agents-hq/pixel-agents), `webview-ui/src/characters/art`, commit 4dd14d6 | MIT, © 2026 Pablo De Lucca ([docs/Pixel-Agents-MIT-LICENSE.txt](docs/Pixel-Agents-MIT-LICENSE.txt)). Its README says the pixel art is based on the work of JIK-A-4 | `web/assets.js` (`cast`) |
| JIK-A-4, MetroCity Free Top Down Character Pack, the base of those characters | [jik-a-4.itch.io/metrocity-free-topdown-character-pack](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack) | CC0 1.0 (stated on the page); credit not required, given here | credited |
| Furniture: desk, chairs, monitors, plants, shelves, clock, sofa and others (29 PNGs) | pixel-agents-hq/pixel-agents, `webview-ui/public/assets/furniture`, commit 4dd14d6 (its v1.1.0 replaced a proprietary tileset with these) | MIT, © 2026 Pablo De Lucca | `web/assets.js` (`furniture`) |
| The two side chairs at the built-in look's small tables: the Pixel Agents side chair cut to 12×23, and its mirror | pixel-agents-hq/pixel-agents, `WOODEN_CHAIR_SIDE`, commit 4dd14d6 | MIT, © 2026 Pablo De Lucca | `web/assets.js` (`SIDE_CHAIR_A`, `SIDE_CHAIR_B`), cut by `tools/draw_props.py` |
| Ideas, not code: 16×32 sheets of 8 frames × 3 directions, tile BFS walking, z-sort by the feet line | pixel-agents-hq/pixel-agents | MIT | `web/office.js` |
| Press Start 2P (CodeMan38), every text on the page; `web/officepixel.ttf` is a modified copy named Office Pixel (the lowercase t redrawn, `tools/build_font.py`), as the licence asks of a modified font | [google/fonts, ofl/pressstart2p](https://github.com/google/fonts/tree/main/ofl/pressstart2p) | SIL Open Font License 1.1 ([docs/Press-Start-2P-OFL.txt](docs/Press-Start-2P-OFL.txt), [docs/OFL-1.1.txt](docs/OFL-1.1.txt)) | `fonts/`, `web/officepixel.ttf`, embedded in `web/assets.js` |

Everything else (the hook, the service, the renderer and every room, prop, light, season, era and holiday it draws in
code, the built-in look's kitchen, meeting-room and lounge props drawn by `tools/draw_props.py`, the page, the tests, the
tools) was written for this project and is under the [MIT licence](LICENSE).

## Never in this repository

### The LimeZu look (paid, optional)

The office can draw itself with LimeZu's art. Buy the packs on itch.io, then `tools/import_limezu.sh <folder>` cuts
them into `web/assets-limezu.js` on your machine (README, "Art"). Their licence lets you use the art in any commercial
or non-commercial project and forbids reselling or redistributing it, and asks for credit: the page then shows
"Art: LimeZu · limezu.itch.io". So the cut file is git-ignored here, and must never be committed, published or baked
into an image you share.

| Pack (16×16) | Page | Price, read on 2026-12-03 |
|---|---|---|
| Modern Office Revamped | [limezu.itch.io/modernoffice](https://limezu.itch.io/modernoffice) | $5.00 ($2.50 in a sale that day) |
| Modern Interiors (the full version; the free one is non-commercial and lacks the pieces) | [limezu.itch.io/moderninteriors](https://limezu.itch.io/moderninteriors) | pay what you want from $1.50 (in a sale that day; the full price was not shown) |
| Modern User Interface | [limezu.itch.io/modernuserinterface](https://limezu.itch.io/modernuserinterface) | $6.00 ($3.90 in a sale that day) |
| Modern Exteriors (optional: the houses across the street, a pigeon) | [limezu.itch.io/modernexteriors](https://limezu.itch.io/modernexteriors) | $5.00 ($2.50 in a sale that day) |

Prices are the author's and change; the page is the source. The import was checked with Modern Office Revamped v1.2.

### Music

None. `web/music/` is yours to fill ([web/music/README.md](web/music/README.md)). The original office plays these
lo-fi tracks from Pixabay under the [Pixabay Content License](https://pixabay.com/service/license-summary/), which
allows free use and forbids distributing a track on its own; so here they are links, nothing more:

| Track | Author | Page |
|---|---|---|
| Cozy lofi background music | lofidreams | [pixabay.com/music/lofi-cozy-lofi-background-music-457199](https://pixabay.com/music/lofi-cozy-lofi-background-music-457199/) |
| Coffee Lofi - Chill Lofi Ambient | Lofi_Music_Library | [pixabay.com/music/lofi-coffee-lofi-chill-lofi-ambient-458901](https://pixabay.com/music/lofi-coffee-lofi-chill-lofi-ambient-458901/) |
| Coffee Lofi - Lofi Music Chill Ambient | Lofi_Music_Library | [pixabay.com/music/lofi-coffee-lofi-lofi-music-chill-ambient-458900](https://pixabay.com/music/lofi-coffee-lofi-lofi-music-chill-ambient-458900/) |
| Chill & Relaxing Lofi Music | Lofi_Music_Library | [pixabay.com/music/lofi-chill-amp-relaxing-lofi-music-455381](https://pixabay.com/music/lofi-chill-amp-relaxing-lofi-music-455381/) |
| lofi ambient study | Lofi_Music_Library | [pixabay.com/music/lofi-lofi-ambient-study-lofi-music-455378](https://pixabay.com/music/lofi-lofi-ambient-study-lofi-music-455378/) |
| Lofi Night | PulseBox | [pixabay.com/music/lofi-lofi-night-522890](https://pixabay.com/music/lofi-lofi-night-522890/) |
| Lofi Melody | PulseBox | [pixabay.com/music/lofi-lofi-melody-522894](https://pixabay.com/music/lofi-lofi-melody-522894/) |
| Slow Jazz | The_Mountain | [pixabay.com/music/traditional-jazz-slow-jazz-618232](https://pixabay.com/music/traditional-jazz-slow-jazz-618232/) |
| Good Night - Lofi Cozy Chill Music | FASSounds | [pixabay.com/music/beats-good-night-lofi-cozy-chill-music-160166](https://pixabay.com/music/beats-good-night-lofi-cozy-chill-music-160166/) |
| Lofi Polaroids - Lofi Music | FASSounds | [pixabay.com/music/beats-lofi-polaroids-lofi-music-632981](https://pixabay.com/music/beats-lofi-polaroids-lofi-music-632981/) |
| A quiet courtyard ( Lofi ) | Artur_Aravidi_Music | [pixabay.com/music/beats-a-quiet-courtyard-lofi-621847](https://pixabay.com/music/beats-a-quiet-courtyard-lofi-621847/) |
| Coverless book ( Lofi ) | AmbientAUDIOVISION | [pixabay.com/music/beats-coverless-book-lofi-186307](https://pixabay.com/music/beats-coverless-book-lofi-186307/) |
| Jazz Coffee Cozy Soothing Relaxing Atmosphere | Denis-Pavlov-Music | [pixabay.com/music/traditional-jazz-jazz-coffee-cozy-soothing-relaxing-atmosphere-642377](https://pixabay.com/music/traditional-jazz-jazz-coffee-cozy-soothing-relaxing-atmosphere-642377/) |
| Lay Back | Grumpynora | [pixabay.com/music/lofi-lay-back-619255](https://pixabay.com/music/lofi-lay-back-619255/) |
| Lofi Chill | danyvin | [pixabay.com/music/lofi-lofi-chill-638526](https://pixabay.com/music/lofi-lofi-chill-638526/) |
| Serendipity | PurrpleCat | [pixabay.com/music/beats-serendipity-635081](https://pixabay.com/music/beats-serendipity-635081/) |
| Lofi Christmas (save as `xmas-…`) | ZephiraMusic | [pixabay.com/music/lofi-lofi-christmas-613825](https://pixabay.com/music/lofi-lofi-christmas-613825/) |
| Christmas Lofi | ZephiraMusic | [pixabay.com/music/christmas-christmas-lofi-599786](https://pixabay.com/music/christmas-christmas-lofi-599786/) |
| LoFi Christmas | The_Mountain | [pixabay.com/music/christmas-lofi-christmas-129029](https://pixabay.com/music/christmas-lofi-christmas-129029/) |
| Christmas Eve Coffee | Gajju_M | [pixabay.com/music/christmas-christmas-eve-coffee-417646](https://pixabay.com/music/christmas-christmas-eve-coffee-417646/) |
| Snowy Window Lofi | Turning_Pages | [pixabay.com/music/lofi-snowy-window-lofi-455028](https://pixabay.com/music/lofi-snowy-window-lofi-455028/) |
| Frosty Morning Coffee | Turning_Pages | [pixabay.com/music/lofi-frosty-morning-coffee-448293](https://pixabay.com/music/lofi-frosty-morning-coffee-448293/) |
| Winter Loft | Turning_Pages | [pixabay.com/music/lofi-winter-loft-455029](https://pixabay.com/music/lofi-winter-loft-455029/) |
| Jazzy Christmas | 99Instrumentals | [pixabay.com/music/christmas-jazzy-christmas-642096](https://pixabay.com/music/christmas-jazzy-christmas-642096/) |

### Voices (optional, `--profile voices`)

The speech server (`tts/server.py`) runs in a container of its own on an internal network; the office talks to it over
HTTP, and nothing below is linked into the service or the page. Model files are fetched by `tts/fetch_models.py` from
their publishers into a folder on your machine, each pinned by size and sha256 in `tts/models.json`; none is in git, and
no image is published. Without the speech server the page speaks with the device's own voices.

| What | Source | Licence | On by default |
|---|---|---|---|
| Kokoro-82M v1.0 (int8 ONNX) and eight female English styles: af_heart, af_bella, af_nicole, bf_emma, af_aoede, af_kore, af_sarah, bf_isabella | [hexgrad/Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M); ONNX files from [thewh1teagle/kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) release model-files-v1.1 | Apache-2.0 | yes |
| Piper voice `ru_RU-denis-medium` | [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices) at 7d19129, MODEL_CARD | dataset CC0 (OHF-Voice/voice-datasets), fine-tuned from a CC0 base | no: `--include ru-denis` (any use) |
| Piper voice `ru_RU-dmitri-medium` | the same | dataset CC0, fine-tuned from the hifi_tts_92 base (Hi-Fi TTS, reader 92, Cori Samuel; CC BY 4.0, credited here) | no: `--include ru-dmitri` (any use) |
| Piper voice `ru_RU-irina-medium` | the same | the model card says "Unknown" (trained on RHVoice's Irina) | no: `--include ru-irina` |
| Piper voice `ru_RU-ruslan-medium` | the same | RUSLAN corpus, CC BY-NC-SA 4.0: non-commercial only | no: `--include ru-ruslan` |
| Silero `v5_6_ru` (speakers baya, kseniya, xenia) | [snakers4/silero-models](https://github.com/snakers4/silero-models) | CC BY-NC-SA 4.0 (its LICENSE file): non-commercial only | no: `--include ru-baya` and so on |
| `piper-tts` 1.8.0 | [OHF-Voice/piper1-gpl](https://github.com/OHF-Voice/piper1-gpl) | GPL-3.0-or-later | installed into the speech image you build |
| `phonemizer` 3.6.0, espeak-ng in `espeakng-loader` 0.2.4 | bootphon/phonemizer, thewh1teagle/espeakng-loader | GPL-3.0 (phonemizer, espeak-ng); MIT (the loader) | the same |
| `kokoro-onnx` 0.6.1, `onnxruntime` 1.32.0, `numpy` 2.5.5, `torch` 2.15.0+cpu | thewh1teagle/kokoro-onnx, microsoft/onnxruntime, numpy, pytorch | MIT; MIT; BSD-3-Clause; BSD-3-Clause | the same |

The GPL parts run only inside the speech container, a separate program the office reaches over HTTP; this repository
contains none of their code. If you publish an image of the speech container, the GPL applies to that image.
