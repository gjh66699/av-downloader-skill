#!/usr/bin/env bash
# 用便携 MinGW-w64 编译 kf.exe（目录结构见同目录 README.md）
set -e
cd "$(dirname "$0")"
MINGW=${MINGW_ROOT:-g++}
export PATH="$(dirname "$MINGW"):$PATH"
GXX=$("$MINGW" --version >/dev/null 2>&1 && echo "$MINGW" || echo g++)
if [ "$MINGW" != "g++" ] && [ -x "$MINGW/g++.exe" ]; then GXX="$MINGW/g++.exe"; fi

mkdir -p build
if [ ! -f fftw/libfftw3.a ]; then
  BIN_DIR=$(dirname "$GXX")
  (cd fftw && "$BIN_DIR/gendef.exe" fftw3.dll >/dev/null && "$BIN_DIR/dlltool.exe" -d fftw3.def -D fftw3.dll -l libfftw3.a)
fi

"$GXX" -O2 -s -std=gnu++14 -static -static-libgcc -static-libstdc++ -DUSE_KISS_FFT \
  -I. -Ifftw -Ibtrack -Ibtrack/shim -Ibtrack/kiss \
  -o build/kf.exe \
  kf_cli.cpp audiodata.cpp chromagram.cpp chromatransform.cpp chromatransformfactory.cpp \
  fftadapter.cpp keyclassifier.cpp keyfinder.cpp lowpassfilter.cpp lowpassfilterfactory.cpp \
  spectrumanalyser.cpp temporalwindowfactory.cpp toneprofiles.cpp windowfunctions.cpp \
  workspace.cpp constants.cpp \
  btrack/BTrack.cpp btrack/OnsetDetectionFunction.cpp btrack/kiss/kiss_fft.c \
  -Lfftw -lfftw3

cp -f fftw/fftw3.dll build/
ls -la build/kf.exe build/fftw3.dll
