#!/usr/bin/env bash
# Reproducible WASM build for @wa2port/movie-wasm:
#   1. wa2movie.{js,wasm}  — decode-only, single-threaded, non-SIMD FFmpeg 7.0.2
#      (libavcodec + libavutil only; NO libavformat, swscale, swresample,
#      ASYNCIFY, or SharedArrayBuffer/pthreads). LGPL v2.1+ only.
#   2. wa2vorbis.{js,wasm} — clean-room streaming Ogg Vorbis decoder compiled
#      from csrc/wa2_core/ogg_vorbis.{h,cc} (zero FFmpeg headers or linkage).
#
# Usage:
#   packages/movie-wasm/build.sh                # build non-SIMD wa2movie + wa2vorbis
#   packages/movie-wasm/build.sh --vorbis-only  # build wa2vorbis only
#   packages/movie-wasm/build.sh --simd         # also build SIMD variant into $CACHE_DIR/simd-bench
#
# Environment:
#   EMSDK           Path to emsdk root (default: $HOME/emsdk), pinned to 3.1.64
#   WA2_BUILD_CACHE Tarball + build cache (default: $HOME/.cache/wa2port-build)
#   JOBS            Parallel make jobs (default: nproc)
set -euo pipefail

EMSDK_VERSION="3.1.64"
FFMPEG_VERSION="7.0.2"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
FFMPEG_SHA256="8646515b638a3ad303e23af6a3587734447cb8fc0a0c064ecdb8e95c4fd8b389"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CSRC_DIR="${SCRIPT_DIR}/csrc"
DIST_DIR="${SCRIPT_DIR}/dist"
EMSDK_DIR="${EMSDK:-$HOME/emsdk}"
CACHE_DIR="${WA2_BUILD_CACHE:-$HOME/.cache/wa2port-build}"
JOBS="${JOBS:-$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)}"

BUILD_MOVIE=1
BUILD_VORBIS=1
BUILD_SIMD=0

for arg in "$@"; do
  case "$arg" in
    --vorbis-only) BUILD_MOVIE=0 ;;
    --movie-only)  BUILD_VORBIS=0 ;;
    --simd)        BUILD_SIMD=1 ;;
    -h|--help)
      sed -n '2,18p' "$0" | sed 's/^# \?//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

# --- activate pinned emsdk ---------------------------------------------------
if [[ -f "${EMSDK_DIR}/emsdk_env.sh" ]]; then
  EMSDK_QUIET=1 source "${EMSDK_DIR}/emsdk_env.sh"
fi
if ! command -v emcc >/dev/null 2>&1; then
  echo "emcc not found. Install pinned emsdk ${EMSDK_VERSION} under ${EMSDK_DIR}:" >&2
  echo "  git clone --depth 1 https://github.com/emscripten-core/emsdk.git ${EMSDK_DIR}" >&2
  echo "  ${EMSDK_DIR}/emsdk install ${EMSDK_VERSION} && ${EMSDK_DIR}/emsdk activate ${EMSDK_VERSION}" >&2
  exit 1
fi

ACTUAL_EMCC="$(emcc --version | head -n 1)"
if [[ "${ACTUAL_EMCC}" != *"${EMSDK_VERSION}"* ]]; then
  echo "ERROR: expected emcc ${EMSDK_VERSION}, got: ${ACTUAL_EMCC}" >&2
  exit 1
fi
echo "== Using ${ACTUAL_EMCC}"

mkdir -p "${CACHE_DIR}" "${DIST_DIR}"

# --- 1. wa2vorbis.{js,wasm} (clean-room, zero FFmpeg) ------------------------
if [[ "${BUILD_VORBIS}" -eq 1 ]]; then
  echo "== Building wa2vorbis.{js,wasm}"
  em++ -O3 -std=c++20 -fno-exceptions -fno-rtti \
    -I"${CSRC_DIR}" \
    "${CSRC_DIR}/wa2_core/ogg_vorbis.cc" \
    "${CSRC_DIR}/wa2vorbis_wasm.cc" \
    -sMODULARIZE=1 \
    -sEXPORT_ES6=1 \
    -sEXPORT_NAME=createWa2VorbisModule \
    -sENVIRONMENT=web,worker \
    -sUSE_PTHREADS=0 \
    -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=4194304 \
    -sMAXIMUM_MEMORY=134217728 \
    -sFILESYSTEM=0 \
    -sSINGLE_FILE=0 \
    -sEXPORTED_FUNCTIONS=_malloc,_free,_vorbis_open,_vorbis_sample_rate,_vorbis_channels,_vorbis_total_frames,_vorbis_decode_s16,_vorbis_decode_f32,_vorbis_rewind,_vorbis_close,_vorbis_last_error \
    -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAPF32,UTF8ToString \
    -o "${DIST_DIR}/wa2vorbis.js"
  chmod 644 "${DIST_DIR}/wa2vorbis.js" "${DIST_DIR}/wa2vorbis.wasm"
  ls -lh "${DIST_DIR}/wa2vorbis.js" "${DIST_DIR}/wa2vorbis.wasm"
fi

# --- 2. FFmpeg 7.0.2 decode-only -> wa2movie.{js,wasm} -----------------------
fetch_ffmpeg() {
  local tarball="${CACHE_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz"
  if [[ ! -f "${tarball}" ]]; then
    echo "== Downloading ${FFMPEG_URL}"
    curl -fL --retry 3 -o "${tarball}.part" "${FFMPEG_URL}"
    mv "${tarball}.part" "${tarball}"
  fi
  echo "${FFMPEG_SHA256}  ${tarball}" | sha256sum -c -
  local src="${CACHE_DIR}/ffmpeg-${FFMPEG_VERSION}"
  if [[ ! -f "${src}/configure" ]]; then
    echo "== Extracting ffmpeg-${FFMPEG_VERSION}"
    tar -xJf "${tarball}" -C "${CACHE_DIR}"
  fi
  cp "${src}/COPYING.LGPLv2.1" "${SCRIPT_DIR}/COPYING.LGPLv2.1"
}

build_movie_variant() {
  local variant="$1"   # "scalar" or "simd"
  local out_dir="$2"
  local out_base="$3"
  local extra_cflags="$4"
  local extra_ldflags="$5"

  local src="${CACHE_DIR}/ffmpeg-${FFMPEG_VERSION}"
  local build="${CACHE_DIR}/build-ffmpeg-${FFMPEG_VERSION}-wasm-${variant}"
  local prefix="${CACHE_DIR}/install-ffmpeg-${FFMPEG_VERSION}-wasm-${variant}"

  mkdir -p "${out_dir}"
  if [[ ! -f "${prefix}/lib/libavcodec.a" || ! -f "${prefix}/lib/libavutil.a" ]]; then
    echo "== Configuring & building FFmpeg ${FFMPEG_VERSION} (${variant})"
    rm -rf "${build}" "${prefix}"
    mkdir -p "${build}"
    (
      cd "${build}"
      # h263 is enabled solely to satisfy FFmpeg 7.0.x's vc1 -> intrax8 ->
      # msmpeg4data link dependency (ff_mpeg4_intra_* / ff_inter_* tables).
      emconfigure "${src}/configure" \
        --prefix="${prefix}" \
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
        --extra-cflags="-O3 -fno-exceptions ${extra_cflags}" \
        --extra-ldflags="${extra_ldflags}"
      emmake make -j"${JOBS}"
      emmake make install
    )
  else
    echo "== Reusing cached FFmpeg ${FFMPEG_VERSION} (${variant}) at ${prefix}"
  fi

  echo "== Linking ${out_dir}/${out_base}.{js,wasm} (${variant})"
  emcc -O3 -fno-exceptions ${extra_cflags} \
    -I"${prefix}/include" \
    "${CSRC_DIR}/wa2movie_decode.c" \
    "${prefix}/lib/libavcodec.a" \
    "${prefix}/lib/libavutil.a" \
    ${extra_ldflags} \
    -sMODULARIZE=1 \
    -sEXPORT_ES6=1 \
    -sEXPORT_NAME=createWa2MovieModule \
    -sENVIRONMENT=web,worker \
    -sUSE_PTHREADS=0 \
    -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=25165824 \
    -sMAXIMUM_MEMORY=67108864 \
    -sFILESYSTEM=0 \
    -sSINGLE_FILE=0 \
    -sEXPORTED_FUNCTIONS=_malloc,_free,_video_init,_video_send,_video_receive,_video_decode,_video_flush,_video_close,_video_width,_video_height,_video_pix_fmt,_video_is_yuv420p,_video_y_ptr,_video_u_ptr,_video_v_ptr,_video_y_stride,_video_u_stride,_video_v_stride,_video_pts_ms,_video_is_keyframe,_video_sar_num,_video_sar_den,_video_copy_yuv420p,_audio_init,_audio_send,_audio_receive,_audio_decode,_audio_flush,_audio_close,_audio_nb_samples,_audio_channels,_audio_sample_rate,_audio_sample_fmt,_audio_plane_f32,_audio_pts_ms,_audio_copy_interleaved_f32 \
    -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32 \
    -o "${out_dir}/${out_base}.js"
  chmod 644 "${out_dir}/${out_base}.js" "${out_dir}/${out_base}.wasm"
  ls -lh "${out_dir}/${out_base}.js" "${out_dir}/${out_base}.wasm"
}

if [[ "${BUILD_MOVIE}" -eq 1 || "${BUILD_SIMD}" -eq 1 ]]; then
  fetch_ffmpeg
fi

if [[ "${BUILD_MOVIE}" -eq 1 ]]; then
  build_movie_variant "scalar" "${DIST_DIR}" "wa2movie" "" ""
fi

if [[ "${BUILD_SIMD}" -eq 1 ]]; then
  build_movie_variant "simd" "${CACHE_DIR}/simd-bench" "wa2movie-simd" "-msimd128" "-msimd128"
fi

echo "== Done."
