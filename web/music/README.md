# Music for the office

The office ships without music, on purpose. Tracks that may be given away on their own, in a public repository, are
rare, and the licences of free lo-fi sites (Pixabay among them) forbid exactly that. So this folder is yours to fill.

Put any `*.mp3` here (names: lowercase letters, digits and dashes, like `rainy-desk.mp3`). The page plays them
shuffled, each fading into the next; the music button in the top bar turns it on and off. Files named `xmas-*.mp3`
play only from 1 December to 7 January. The quick start mounts this folder read-only, so new tracks need only a reload
of the page, not a rebuild.

Even the loudness out on the way in, so no track jumps out:

```bash
ffmpeg -i in.mp3 -map 0:a:0 -map_metadata -1 -af loudnorm=I=-18:TP=-2:LRA=11 -ar 44100 -ac 2 -c:a libmp3lame -b:a 160k out.mp3
```

What plays in the original office is listed, as links only, in THIRD_PARTY.md, "Music". Download them yourself under
the Pixabay Content License if you like them; they are not in this repository and must not be.

The tracks never go into git (`.gitignore`), and nothing in the office sends them anywhere: the page fetches them from
the office service on your own network.
