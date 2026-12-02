"""The onset net's input, exactly as the app computes it (createAnalyzer in
app.js): 4096-sample Hann windows every 512 samples (the window ending at
sample k*512, k = 1, 2, ...; silence before the start), FFT magnitudes of the
bins from 60 Hz to 5 kHz, FB_N bands two per semitone from MIDI FB_LO (a
triangle in cents over the bins, at least as wide as the bins, weights summing
to 1), log1p(100 * band). Frame time: the window's center."""

import math

import numpy as np

N, HOP = 4096, 512
FB_LO, FB_N = 38, 124


def bands(sr):
    lo, hi = math.ceil(60 * N / sr), math.floor(5000 * N / sr)
    W = np.zeros((N // 2, FB_N))
    for b in range(FB_N):
        fc = 440 * 2 ** ((FB_LO + b / 2 - 69) / 12)
        for k in range(lo, hi + 1):
            f = k * sr / N
            d = abs(1200 * math.log2(f / fc))
            width = max(50, 1200 * math.log2((f + sr / N) / f))
            if d < width:
                W[k, b] = 1 - d / width
        s = W[:, b].sum()
        if s:
            W[:, b] /= s
    return W


_W = {}


def features(x, sr=44100):
    """x: mono float samples -> (features [T, FB_N] float32, frame times [T])."""
    if sr not in _W:
        _W[sr] = bands(sr)
    xp = np.concatenate([np.zeros(N), np.asarray(x, np.float64)])
    T = len(x) // HOP
    win = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N) / N)
    out = np.empty((T, FB_N), np.float32)
    for c in range(0, T, 512):
        idx = (np.arange(c, min(T, c + 512)) + 1)[:, None] * HOP + np.arange(N)[None, :]
        mag = np.abs(np.fft.rfft(xp[idx] * win, axis=1))[:, : N // 2]
        out[c: c + len(idx)] = np.log1p(100 * (mag @ _W[sr]))
    times = ((np.arange(T) + 1) * HOP - N / 2) / sr
    return out, times
