"""Spike: faster-whisper on the CPU against short clips (load once, then warm runs).

usage: python bench_whisper.py <model> <threads> <models_dir> <wav>...
Prints one line per clip and run: model, clip, language, wall ms, text.
"""

import sys
import time
import wave

import numpy as np
from faster_whisper import WhisperModel


def read(path):
    with wave.open(path) as w:
        assert w.getframerate() == 16000 and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), "<i2").astype(np.float32) / 32768


def main():
    model, threads, models_dir, *clips = sys.argv[1:]
    t0 = time.monotonic()
    m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=int(threads), download_root=models_dir)
    print(f"LOAD|{model}|{round((time.monotonic() - t0) * 1000)} ms", flush=True)
    for clip in clips:
        audio = read(clip)
        for run in range(3):
            t = time.monotonic()
            segs, info = m.transcribe(audio, beam_size=1, vad_filter=True, condition_on_previous_text=False)
            text = " ".join(s.text.strip() for s in segs)
            ms = round((time.monotonic() - t) * 1000)
            print(f"RUN|{model}|{clip.rsplit('/', 1)[-1]}|{run}|{info.language}|{ms} ms|{text}", flush=True)


main()
