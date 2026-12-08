#!/usr/bin/env bash
# Spike #88: speech to text on the host CPU against public-domain clips.
#   ./run.sh clips     fetch two LibriVox chapters (public domain) and cut 5-10 s clips (+ ADPCM round trips)
#   ./run.sh whisper   faster-whisper base and small, int8, 4 threads (uv; models into work/models)
#   ./run.sh parakeet  Parakeet TDT 0.6B v3 int8 through sherpa-onnx's Node addon, in Bun (no Python)
# Everything lands in work/ (git-ignored). Tools come from nixpkgs; LD_LIBRARY_PATH is cleared
# because a stale one breaks nixpkgs' ffmpeg, and the prebuilt addon needs libstdc++ from nixpkgs.
set -euo pipefail
cd "$(dirname "$0")"
W=$PWD/work; mkdir -p "$W/audio/adpcm" "$W/models"
nixrun() { env -u LD_LIBRARY_PATH nix shell "nixpkgs#$1" -c "${@:2}"; }

case "${1:-}" in
  clips)
    curl -sL -o "$W/de.mp3" https://archive.org/download/das_marchen_vom_karfunkelstein_1412_librivox/karfunkelstein_01_ganghofer_64kb.mp3
    curl -sL -o "$W/en.mp3" https://archive.org/download/adventures_sherlockholmes_1007_librivox/adventuresherlockholmes_01_doyle_64kb.mp3
    cut() { nixrun ffmpeg ffmpeg -loglevel error -y -ss "$2" -t "$3" -i "$W/$1.mp3" -ar 16000 -ac 1 -c:a pcm_s16le "$W/audio/$4.wav"; }
    cut en 60 5 en_60; cut en 140 5 en_140; cut en 139 7 en_139_7s; cut en 300 5 en_300
    cut de 60 5 de_60; cut de 140 5 de_140; cut de 200 10 de_200_10s
    for f in en_60 en_139_7s en_300 de_60 de_140 de_200_10s; do
      nixrun ffmpeg ffmpeg -loglevel error -y -i "$W/audio/$f.wav" -c:a adpcm_ima_wav "$W/audio/adpcm/$f.ima.wav"
      nixrun ffmpeg ffmpeg -loglevel error -y -i "$W/audio/adpcm/$f.ima.wav" -c:a pcm_s16le "$W/audio/adpcm/$f.wav"
    done ;;
  whisper)
    for m in base small; do
      nixrun uv uv run python bench_whisper.py "$m" 4 "$W/models" "$W"/audio/*.wav
    done ;;
  parakeet)
    d=$W/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8
    [ -d "$d" ] || (cd "$W/models" && curl -sL https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2 | tar xj)
    nixrun bun bun install --silent
    cc=$(nix build --no-link --print-out-paths nixpkgs#stdenv.cc.cc.lib)
    env -u LD_LIBRARY_PATH nix shell nixpkgs#bun -c env LD_LIBRARY_PATH="$PWD/node_modules/sherpa-onnx-linux-x64:$cc/lib" \
      bun bench_sherpa.ts "$d" 4 "$W"/audio/*.wav "$W"/audio/adpcm/*.wav ;;
  *) echo "usage: run.sh clips | whisper | parakeet" >&2; exit 2 ;;
esac
