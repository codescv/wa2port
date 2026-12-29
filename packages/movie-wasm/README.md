# `@wa2port/movie-wasm`

Pure-TypeScript ASF demuxer, main-thread-proxied movie worker runtime, and two
separately loaded, single-threaded WebAssembly decoder modules:

| Artifact | License | Role |
|---|---|---|
| `dist/wa2movie.{js,wasm}` | **LGPL v2.1+** (`COPYING.LGPLv2.1`) | Decode-only FFmpeg 7.0.2 (`libavcodec` + `libavutil` only; `wmv3`, `vc1`, `wmav2`, plus `h263` for 7.0.x `vc1` table linkage; `vc1` parser). Dynamically fetched at runtime; never inlined into the app bundle. |
| `dist/wa2vorbis.{js,wasm}` | **MIT** (`LICENSE.vorbis-wasm`) | Clean-room streaming Ogg Vorbis I decoder compiled from `csrc/wa2_core/ogg_vorbis.{h,cc}` with zero FFmpeg headers or linkage (`Open / Decode / Rewind / Close`). |

Neither module uses `ASYNCIFY`, `SharedArrayBuffer`, `pthreads`, `libavformat`,
`swscale`, `swresample`, or `AVIOContext`. All game-asset reads in workers flow
strictly through the main-thread I/O proxy (`{ type: 'read', id, path, offset, length }`
→ transferred `ArrayBuffer`, `<= 4` in-flight, `<= 8 MiB` per read).

## Reproducible Build

### Prerequisites

- Pinned Emscripten SDK **`3.1.64`** installed at `~/emsdk`:
  ```bash
  git clone --depth 1 https://github.com/emscripten-core/emsdk.git ~/emsdk
  cd ~/emsdk && ./emsdk install 3.1.64 && ./emsdk activate 3.1.64
  ```
- Standard POSIX tools (`bash`, `curl`, `sha256sum`, `tar`, `xz`, `make`).
- FFmpeg source archive (automatically fetched and verified by `build.sh` into
  `~/.cache/wa2port-build/`):
  - URL: `https://ffmpeg.org/releases/ffmpeg-7.0.2.tar.xz`
  - SHA-256: `8646515b638a3ad303e23af6a3587734447cb8fc0a0c064ecdb8e95c4fd8b389`

### Build Commands

```bash
# Build non-SIMD -O3 wa2movie.{js,wasm} and wa2vorbis.{js,wasm} into dist/
packages/movie-wasm/build.sh

# Build wa2vorbis only
packages/movie-wasm/build.sh --vorbis-only

# Optional: also build an experimental -msimd128 variant into
# ~/.cache/wa2port-build/simd-bench/ for benchmarking (not shipped by default)
packages/movie-wasm/build.sh --simd
```

To replace or relink `wa2movie.{js,wasm}` with a modified LGPL-compatible FFmpeg
build (per LGPL v2.1 §6), place your rebuilt `wa2movie.js` and `wa2movie.wasm`
exposing the C ABI in `csrc/wa2movie_decode.c` into `packages/movie-wasm/dist/`
(or serve them at runtime and pass `jsUrl` / `wasmUrl` to `loadWa2MovieModule()`).

## SIMD Evaluation Note

With `--disable-asm`, `-msimd128` relies solely on LLVM auto-vectorization and
measured only `+8.4%` avg speedup on `IC/mv020.pak` HD (300 mid-file frames,
HeadlessChrome/159 Linux x86_64: `12.28 ms` scalar vs `11.25 ms` SIMD), below
the `>= 20%` threshold required to justify shipping a second `1.15 MB` WASM
binary. Non-SIMD `-O3` passes the decode gate (`avg <= 15 ms`, `p95 <= 30 ms`)
and is shipped as the single default module.

## Tests

```bash
# Unit tests only (synthetic ASF/WAV/Ogg fixtures; zero game assets)
scripts/dev-env.sh pnpm --filter @wa2port/movie-wasm test

# Including 32-file ffprobe parity & end-to-end WASM decode
WA2_RESOURCE_DIR=/path/to/WA2 scripts/dev-env.sh pnpm --filter @wa2port/movie-wasm test
```
