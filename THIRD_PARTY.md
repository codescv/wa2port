# Third-Party Licenses & Notices

This file documents third-party software bundled with or dynamically loaded by
WA2Port, together with source provenance and reproducible build instructions.

---

## 1. FFmpeg 7.0.2 (LGPL v2.1 or later)

- **Upstream project**: FFmpeg (<https://ffmpeg.org/>)
- **Version**: `7.0.2` (unmodified upstream release)
- **Source archive**: `https://ffmpeg.org/releases/ffmpeg-7.0.2.tar.xz`
- **SHA-256**: `8646515b638a3ad303e23af6a3587734447cb8fc0a0c064ecdb8e95c4fd8b389`
- **License**: GNU Lesser General Public License, Version 2.1 or later (LGPL-2.1-or-later)
- **Full license text**: [`packages/movie-wasm/COPYING.LGPLv2.1`](packages/movie-wasm/COPYING.LGPLv2.1)
  (also mirrored at [`app/src/main/cpp/ffmpeg/COPYING.LGPLv2.1`](app/src/main/cpp/ffmpeg/COPYING.LGPLv2.1)
  for legacy Android native builds)

### LGPL v2.1 Notice

> FFmpeg is free software; you can redistribute it and/or modify it under the
> terms of the GNU Lesser General Public License as published by the Free
> Software Foundation; either version 2.1 of the License, or (at your option)
> any later version.
>
> FFmpeg is distributed in the hope that it will be useful, but WITHOUT ANY
> WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
> A PARTICULAR PURPOSE. See the GNU Lesser General Public License for more
> details.
>
> You should have received a copy of the GNU Lesser General Public License
> along with this program; if not, write to the Free Software Foundation, Inc.,
> 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

### WebAssembly Module Separation & Relinking (LGPL v2.1 §6)

In WA2Port v2.0.0 (`packages/movie-wasm`), FFmpeg 7.0.2 is compiled **strictly**
with `--disable-gpl --disable-nonfree` into a **standalone, dynamically loaded**
WebAssembly module:

- `packages/movie-wasm/dist/wa2movie.js`
- `packages/movie-wasm/dist/wa2movie.wasm`

It is **never** inlined into the MIT-licensed application JavaScript bundle and
is loaded dynamically at runtime via `loadWa2MovieModule()` in
`packages/movie-wasm/src/movie-wasm-module.ts`. Users may substitute any
compatible FFmpeg build implementing the C wrapper API in
`packages/movie-wasm/csrc/wa2movie_decode.c` by replacing `wa2movie.{js,wasm}`
or overriding `jsUrl` / `wasmUrl`.

### Enabled Configuration (Decode-Only)

- Libraries: `libavcodec`, `libavutil` only (`--disable-avdevice`,
  `--disable-avfilter`, `--disable-avformat`, `--disable-postproc`,
  `--disable-swscale`, `--disable-swresample`).
- Decoders: `wmv3`, `vc1`, `wmav2`, and `h263` (enabled solely to satisfy
  FFmpeg 7.0.x's `vc1` → `intrax8` → `msmpeg4data` static-table link
  dependency; no encoders, muxers, demuxers, filters, protocols, or network
  support).
- Parsers: `vc1` (and implicit `h263` dependency).
- Runtime: single-threaded, non-SIMD `-O3`, `--disable-pthreads`,
  `--disable-asm --disable-inline-asm`, no `ASYNCIFY`, no `SharedArrayBuffer`,
  no `AVIOContext`.

### Reproducible Build Instructions

1. Install and activate pinned Emscripten SDK **`3.1.64`**:
   ```bash
   git clone --depth 1 https://github.com/emscripten-core/emsdk.git ~/emsdk
   cd ~/emsdk && ./emsdk install 3.1.64 && ./emsdk activate 3.1.64
   ```
2. Run the reproducible build script (downloads and SHA-256 verifies
   `ffmpeg-7.0.2.tar.xz` into `~/.cache/wa2port-build/`):
   ```bash
   packages/movie-wasm/build.sh
   ```
3. Exact FFmpeg configure flags executed by `packages/movie-wasm/build.sh`:
   ```bash
   emconfigure ./configure \
     --target-os=none --arch=x86_32 --enable-cross-compile \
     --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
     --enable-static --disable-shared \
     --disable-everything --disable-autodetect \
     --disable-gpl --disable-nonfree \
     --disable-programs --disable-doc --disable-debug --disable-network \
     --disable-pthreads --disable-w32threads --disable-os2threads \
     --disable-asm --disable-inline-asm --disable-stripping \
     --disable-avdevice --disable-avfilter --disable-avformat \
     --disable-postproc --disable-swscale --disable-swresample \
     --enable-avcodec --enable-avutil \
     --enable-decoder=wmv3,vc1,wmav2,h263 \
     --enable-parser=vc1 \
     --extra-cflags="-O3 -fno-exceptions"
   ```
4. Environment overrides supported by `packages/movie-wasm/build.sh`:
   - `EMSDK` (default `$HOME/emsdk`, verified to be `3.1.64`)
   - `WA2_BUILD_CACHE` (default `$HOME/.cache/wa2port-build`)
   - `JOBS` (default `nproc`)

*(Legacy Android native FFmpeg 7.0.2 shared libraries, while `app/` remains
present during migration, are built separately via `app/src/main/cpp/build_ffmpeg.sh`
using the same unmodified upstream tarball and SHA-256.)*

---

## 2. `wa2vorbis.{js,wasm}` (MIT — Clean-Room, Zero FFmpeg)

- **Source**: `packages/movie-wasm/csrc/wa2_core/ogg_vorbis.{h,cc}` (copied from
  `ios/Native/wa2_core/ogg_vorbis.{h,cc}`) and
  `packages/movie-wasm/csrc/wa2vorbis_wasm.cc`.
- **Origin**: Clean-room Ogg + Vorbis I decoder implemented from the public
  Xiph.Org specifications (RFC 3533 and the Vorbis I specification), compiled
  completely independently from FFmpeg with zero FFmpeg headers or linkage.
- **License**: MIT — see [`packages/movie-wasm/LICENSE.vorbis-wasm`](packages/movie-wasm/LICENSE.vorbis-wasm).
