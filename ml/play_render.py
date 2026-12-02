#!/usr/bin/env python3
"""Simulated play-along takes: a guitarist playing an extracted score, with a
frame-exact record of where in the score they are.

Input: scores from `ml/play_bench.py scores` (DATA/scores/<set>/<name>.json:
notes [onset beat, duration beats, midi, string, fret], bars [start, length]
in playing order). Output per take, in DATA/takes/:
  <set>__<name>__<level><k>.wav   mono, 16 bit, 44.1 kHz
  <set>__<name>__<level><k>.json  the label: the true position as segments
                                   of (time s, beat) knots (a new segment
                                   where the player jumps: a restart or a
                                   skipped bar), every sounded note, tempo,
                                   tuning shift, the tempo the follower is
                                   given, and what was simulated.

1. The player (perform): a tempo that drifts from bar to bar, slower phrase
   ends and a ritardando at the end, timing jitter, strummed chords; by level,
   also hesitations and pauses at bar lines, notes left out, wrong and extra
   notes, a bar started again after a slip, a skipped bar, notes played
   legato (hammer-on/slide: no pick attack), a guitar tuned away from the
   score (E♭, D, a capo).
2. The guitar (synth): every note on its tab string, plucked-string
   synthesis (Karplus-Strong with fractional delay, two polarisations, pluck
   position, brightness by velocity, decay by string and fret); a note rings
   until its string is struck again or the player damps it.
3. The room and microphone: body resonances, room reverb, microphone band
   limits, background noise and hum, input level.

Levels: clean (steady, no mistakes), natural (a real player having a good
day), hard (mistakes, pauses, restarts, skips).

Usage: ml/.venv/bin/python ml/play_render.py [--levels clean,natural,hard]
          [--takes 1] [--sets ...] [--max-secs 150] [--workers 8] [--limit N]
"""

import argparse
import glob
import hashlib
import json
import math
import os
import sys
import wave
from multiprocessing import Pool

import numpy as np
from numba import njit
from scipy.signal import butter, fftconvolve, sosfilt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'ml/data/play')
SR = 44100
OPEN = [0, 64, 59, 55, 50, 45, 40]  # standard tuning, string 1 = high e

# Player: drift (σ of log tempo per bar), rubato, jitter (s), strum (s), hesitate,
# pause, restart, skip (per bar), drop, wrong, extra (per note), legato (share of
# notes without a pick attack; more in fast passages), vel_sd, noodle (chance of
# a few notes before the piece).
# What is played vs the extracted score (extraction errors the player doesn't
# make): warp (bars whose true rhythm differs), unscored (events with a note the
# score lacks), mispitch (notes the score has at a wrong pitch), slap (chance of a
# percussive style: hits on the backbeat, like the X dead notes fingerstyle tabs
# print, which the extraction doesn't read).
# Guitar and room: detune (σ cents, whole guitar), string_detune (σ cents per
# string), squeak (per note; squeak_shift when the hand moves 4+ frets), thump
# (when a note is damped), ghost (percussive hits per second), buzz (per note),
# symp (open strings ringing along), noise (rms range), room (wet range), rt60
# (reverb time range, s; default 0.15-0.8).
QUIET = dict(warp=0.0, unscored=0.0, mispitch=0.0, slap=0.0, vel_sd=0.12, noodle=0.0, string_detune=0.0, squeak=0.0,
             squeak_shift=0.0, thump=0.0, ghost=0.0, buzz=0.0, symp=0.0)
LEVELS = {
    'clean': dict(QUIET, drift=0.0, rubato=0.0, jitter=0.004, strum=(0.0, 0.015), hesitate=0.0, pause=0.0,
                  drop=0.0, wrong=0.0, extra=0.0, restart=0.0, skip=0.0, legato=0.0, shift=0.0,
                  detune=0.0, noise=(0.0002, 0.001), room=(0.02, 0.1)),
    'natural': dict(drift=0.04, rubato=0.1, jitter=0.018, strum=(0.005, 0.04), hesitate=0.04, pause=0.0,
                    drop=0.08, wrong=0.0, extra=0.01, restart=0.0, skip=0.0, legato=0.1, shift=0.2,
                    vel_sd=0.18, noodle=0.3, warp=0.3, unscored=0.2, mispitch=0.05, slap=0.35,
                    detune=10.0, string_detune=6.0, squeak=0.03, squeak_shift=0.5, thump=0.3, ghost=0.3,
                    buzz=0.03, symp=0.5, noise=(0.0003, 0.004), room=(0.05, 0.3)),
    'hard': dict(drift=0.07, rubato=0.18, jitter=0.03, strum=(0.01, 0.06), hesitate=0.08, pause=0.03,
                 drop=0.1, wrong=0.03, extra=0.03, restart=0.03, skip=0.01, legato=0.15, shift=0.3,
                 vel_sd=0.22, noodle=0.5, warp=0.4, unscored=0.25, mispitch=0.07, slap=0.45,
                 detune=15.0, string_detune=10.0, squeak=0.05, squeak_shift=0.7, thump=0.5, ghost=0.6,
                 buzz=0.06, symp=0.7, noise=(0.001, 0.012), room=(0.1, 0.4)),
}
MESSY = {'unscored': 0.6, 'ghost': None, 'squeak': 0.3, 'squeak_shift': 1.0, 'warp': 0.8, 'buzz': 0.3, 'extra': 0.2}


def vary(lv, rng):
    """One take's level: real recordings differ a lot in how much happens
    besides the score (2-44 % of detected onsets match no note), so each take
    gets its own factor, ×0.5 to ×3 (log-uniform), on those rates (capped)."""
    f = math.exp(rng.uniform(math.log(0.5), math.log(3.0)))
    return dict(lv, **{k: (lv[k] * f if cap is None else min(cap, lv[k] * f)) for k, cap in MESSY.items()}, messy=round(f, 2))


SHIFTS = [-2, -1, 2, 3]  # D tuning, E♭ tuning, capo 2, capo 3 (relative to the score)


# --- 1. the player ------------------------------------------------------------

def string_for(midi):
    """A plausible string for a note without one: the highest string it fits on."""
    for s in range(1, 7):
        if OPEN[s] <= midi:
            return s
    return 6


def perform(score, lv, rng, max_secs, bpm=None, shift=None):
    bars = score['bars']
    notes = sorted(score['notes'], key=lambda n: (n[0], n[2]))
    # Notes per bar, grouped into events (notes starting together).
    per_bar = [[] for _ in bars]
    k = 0
    for i, (start, length) in enumerate(bars):
        while k < len(notes) and notes[k][0] < start + length - 1e-6:
            if notes[k][0] >= start - 1e-6:
                on = notes[k][0] - start
                if per_bar[i] and abs(per_bar[i][-1][0] - on) < 1e-6:
                    per_bar[i][-1][1].append(notes[k])
                else:
                    per_bar[i].append((on, [notes[k]]))
            k += 1

    # Tempo: a guitarist's tempo for this piece, not faster than about 9
    # notes per second on its typical note distance.
    on = np.unique(np.round([n[0] for n in notes], 6))
    ioi = np.diff(on)
    med = float(np.median(ioi[ioi > 1e-6])) if len(ioi) else 1.0
    bpm = bpm or min(rng.uniform(55, 130), max(40.0, 60 * med / 0.11))
    spb0 = 60 / bpm
    if shift is None:
        shift = int(rng.choice(SHIFTS)) if rng.random() < lv['shift'] else 0

    played = []  # (time, midi, string, seconds, velocity, soft)
    segments, cur = [], []
    t = rng.uniform(0.5, 2.5)
    x, i, restarted = 0.0, 0, set()
    if rng.random() < lv['noodle']:  # trying a few notes before starting
        t += rng.uniform(1.0, 3.0)
        for _ in range(rng.integers(1, 5)):
            m = int(rng.integers(40, 72))
            played.append((rng.uniform(0.2, t - 0.6), m + shift, string_for(m), rng.uniform(0.2, 1.0), rng.uniform(0.2, 0.6), False))
    last_on = -1.0  # time of the previous event (fast passages are played more legato)
    perc = []  # (time, loudness) of percussive hits
    slap = rng.random() < lv['slap']
    slap_beats = [1, 3] if rng.random() < 0.7 else [0, 1, 2, 3]

    def knot(time, beat):
        if cur and time <= cur[-1][0] + 1e-4:  # same moment: keep the later beat
            cur[-1][1] = round(max(beat, cur[-1][1]), 4)
            return
        cur.append([round(time, 4), round(beat, 4)])

    # Bars of rest before the first note and after the last (another
    # instrument's part) aren't counted through: the player starts at the
    # first note and stops after the last.
    filled = [j for j, ev in enumerate(per_bar) if ev]
    first_bar, last_bar = (filled[0], filled[-1]) if filled else (0, len(bars) - 1)
    i = first_bar
    while i <= last_bar and t < max_secs:
        start, L = bars[i]
        x = 0.8 * x + (rng.normal(0, lv['drift']) if lv['drift'] else 0.0)
        spb = spb0 * math.exp(x)
        rit = 1.0
        if lv['rubato'] and (i + 1) % 4 == 0:
            rit += rng.uniform(0, lv['rubato'])
        if lv['rubato'] and i >= last_bar - 1:
            rit += rng.uniform(0.1, 0.4)

        def local(b):  # beat in the bar -> seconds since the bar started
            lin = max(0.0, L - 1)
            return (min(b, lin) + max(0.0, b - lin) * rit) * spb

        first = i == first_bar
        # Skip a bar: the player jumps over it.
        if not first and i < last_bar and rng.random() < lv['skip']:
            knot(t, start)
            segments.append(cur)
            cur = []
            i += 1
            continue
        # Pause or hesitation at the bar line: the position holds.
        if not first and rng.random() < lv['pause']:
            knot(t, start)
            t += rng.uniform(1.0, 4.0)
        elif not first and rng.random() < lv['hesitate']:
            knot(t, start)
            t += rng.uniform(0.1, 0.5)
        # A slip: the bar breaks off and is started again (or the one before).
        stop = L
        restart = not first and i not in restarted and rng.random() < lv['restart']
        if restart:
            stop = rng.uniform(0.3, 0.9) * L

        knot(t, start)
        # The true rhythm of the bar may differ from the extracted one: the
        # events come at other places in the bar (in order).
        true_b = {}
        if rng.random() < lv['warp'] and len(per_bar[i]) > 1:
            bs = [b for b, _ in per_bar[i]]
            moved = np.sort(np.clip(np.array(bs) + rng.normal(0, 0.35, len(bs)), 0, max(0.0, L - 0.1)))
            moved[0] = min(moved[0], bs[0])
            for k2 in range(1, len(moved)):
                moved[k2] = max(moved[k2], moved[k2 - 1] + 0.05)
            true_b = dict(zip(bs, moved))
        bar_pitches = [n[2] for _, ev in per_bar[i] for n in ev]
        if slap:
            for sb in slap_beats:
                if sb < min(L, stop) and rng.random() < 0.85:
                    perc.append((t + local(sb) + rng.normal(0, lv['jitter']), float(rng.uniform(0.3, 0.8))))
        for e_i, (b, ev) in enumerate(per_bar[i]):
            if b >= stop - 1e-6:
                break
            te = t + local(true_b.get(b, b))
            knot(te, start + b)
            te += rng.normal(0, lv['jitter'])
            ev = sorted(ev, key=lambda n: -(n[3] or string_for(n[2])))  # low string first
            if rng.random() < 0.3:
                ev = ev[::-1]  # an upstroke
            width = rng.uniform(*lv['strum']) if len(ev) > 1 else 0.0
            fast = te - last_on < 0.15
            last_on = te
            soft = rng.random() < lv['legato'] + (0.3 if fast and lv['legato'] else 0.0) and len(ev) == 1 and not (first and b == 0)
            for j, n in enumerate(ev):
                if rng.random() < lv['drop']:
                    continue
                midi = n[2]
                if rng.random() < lv['wrong']:
                    midi += int(rng.choice([-2, -1, 1, 2]))
                if rng.random() < lv['mispitch']:  # the score has it at a wrong pitch
                    midi += int(rng.choice([-12, 12, -5, 5, -4, 4, -2, 2, -1, 1]))
                s = n[3] if 1 <= n[3] <= 6 else string_for(midi)
                vel = float(np.clip(rng.normal(0.7, lv['vel_sd']) * (1.15 if b == 0 else 1.0) * (1.1 if s >= 4 else 1.0), 0.15, 1.0))
                tn = te + (width * j / (len(ev) - 1) if len(ev) > 1 else 0.0)
                secs = max(0.08, n[1] * spb)
                played.append((tn, midi + shift, s, secs, vel, soft))
                if rng.random() < lv['extra']:
                    m2 = midi + int(rng.choice([-5, -3, -2, 2, 3, 5]))
                    played.append((tn + rng.uniform(0.03, 0.25), m2 + shift, string_for(m2), 0.15, vel * 0.6, False))
            if rng.random() < lv['unscored']:  # a note the extracted score lacks
                m = int(rng.choice(bar_pitches)) + int(rng.choice([0, 0, 12, -12]))
                m = int(np.clip(m, 40, 84))
                nxt = per_bar[i][e_i + 1][0] if e_i + 1 < len(per_bar[i]) else L
                tu = te if rng.random() < 0.5 else t + local(true_b.get(b, b) + 0.5 * (nxt - b))
                played.append((tu, m + shift, string_for(m), max(0.1, 0.5 * (nxt - b) * spb), float(rng.uniform(0.3, 0.8)), False))
        if restart:
            t_stop = t + local(stop)
            knot(t_stop, start + stop)
            segments.append(cur)
            cur = []
            restarted.add(i)
            t = t_stop + rng.uniform(0.3, 1.5)
            if i > first_bar + 1 and rng.random() < 0.3:
                i -= 1
            continue
        t += local(L)
        knot(t, start + L)
        i += 1
    if cur:
        segments.append(cur)
    return dict(played=played, segments=segments, bpm=bpm, shift=shift, end=t, perc=perc)


# --- 2. the guitar ------------------------------------------------------------

@njit(cache=True)
def _ks(exc, n_out, D, g):
    """Karplus-Strong: loop delay D samples (fractional), loss g per period."""
    y = np.zeros(n_out)
    N = int(D - 0.5)
    fr = D - 0.5 - N
    ne = len(exc)
    for n in range(n_out):
        v = exc[n] if n < ne else 0.0
        i = n - N
        if i >= 2:
            a = (1 - fr) * y[i] + fr * y[i - 1]
            b = (1 - fr) * y[i - 1] + fr * y[i - 2]
            v += g * 0.5 * (a + b)
        y[n] = v
    return y


@njit(cache=True)
def _onepole(x, a):
    y = np.empty_like(x)
    p = 0.0
    for n in range(len(x)):
        p = (1 - a) * x[n] + a * p
        y[n] = p
    return y


def pluck(midi, secs, vel, string, soft, guitar, rng):
    f0 = 440 * 2 ** ((midi + (guitar['detune'] + guitar['strings'][string]) / 100 - 69) / 12)
    D = SR / f0
    fret = max(0, midi - OPEN[string])
    t60 = guitar['t60'][string] * max(0.5, 1 - 0.02 * fret) * rng.uniform(0.85, 1.15)
    # Loss per period for that T60, less what the loop's averaging and
    # fractional-delay filters already take away at f0.
    w = 2 * np.pi * f0 / SR
    fr = D - 0.5 - int(D - 0.5)
    g = 10 ** (-3 / (t60 * f0)) / (abs(np.cos(w / 2)) * abs((1 - fr) + fr * np.exp(-1j * w)))
    g = min(g, 0.99995)
    P = max(2, int(round(D)))
    exc = rng.uniform(-1, 1, P)
    exc = _onepole(exc, 0.75 if soft else guitar['dark'] + 0.4 * (1 - vel))
    k = max(1, int(round(rng.uniform(0.08, 0.25) * P)))  # pluck position
    exc = exc - np.concatenate([np.zeros(k), exc[:-k]])
    exc -= exc.mean()
    exc *= vel / (np.sqrt((exc ** 2).mean()) + 1e-9) * (0.35 if soft else 1.0)
    tau = rng.uniform(0.01, 0.05)  # damping when the note ends
    n_out = int((secs + 6 * tau) * SR)
    y = _ks(exc, n_out, D, g) * 0.6 + _ks(exc, n_out, D * (1 + rng.uniform(2e-4, 1e-3)), g ** 1.1) * 0.4
    n_on = int(secs * SR)
    if n_out > n_on:
        y[n_on:] *= np.exp(-np.arange(n_out - n_on) / (tau * SR))
    y -= _onepole(y, math.exp(-2 * np.pi * 20 / SR))  # no DC (the loop keeps it at high notes)
    if not soft:  # the pick
        c = int(rng.uniform(0.002, 0.005) * SR)
        y[:c] += rng.normal(0, 0.15 * vel, c) * np.linspace(1, 0, c)
    return y


def body_ir(rng):
    n = int(0.12 * SR)
    t = np.arange(n) / SR
    ir = np.zeros(n)
    ir[0] = 1.0
    for f, amp in ((rng.uniform(90, 115), 0.5), (rng.uniform(180, 240), 0.4), (rng.uniform(380, 460), 0.25), (rng.uniform(550, 750), 0.15)):
        ir += amp * np.sin(2 * np.pi * f * t) * np.exp(-t / rng.uniform(0.015, 0.05)) * 2 * np.pi * f / SR * 20
    return ir / np.abs(ir).sum() * 4


def room_ir(rng, rt60):
    n = int(rt60 * SR)
    t = np.arange(n) / SR
    ir = rng.normal(0, 1, n) * np.exp(-6.9 * t / rt60)
    ir = _onepole(ir, 0.5)
    ir[: int(0.003 * SR)] = 0  # first reflections arrive a little later
    return ir / np.sqrt((ir ** 2).sum())


def pink(n, rng):
    X = np.fft.rfft(rng.normal(0, 1, n))
    f = np.arange(len(X))
    X[1:] /= np.sqrt(f[1:])
    X[0] = 0
    y = np.fft.irfft(X, n)
    return y / (np.sqrt((y ** 2).mean()) + 1e-12)


def render(perf, lv, rng):
    guitar = {
        'detune': float(np.clip(rng.normal(0, lv['detune']), -30, 30)) if lv['detune'] else 0.0,
        't60': {s: base * rng.uniform(0.6, 1.3) for s, base in zip(range(1, 7), (3.0, 3.5, 4.0, 5.0, 6.0, 7.0))},
        'dark': rng.uniform(0.1, 0.5),
        'strings': {s: float(rng.normal(0, lv['string_detune'])) if lv['string_detune'] else 0.0 for s in range(1, 7)},
    }
    let_ring = rng.random() < 0.5  # fingerstyle: notes ring until their string is struck again
    played = sorted(perf['played'])
    n = int((perf['end'] + 3) * SR)
    mix = np.zeros(n)
    next_on = {}
    ends = [0.0] * len(played)
    for j in range(len(played) - 1, -1, -1):  # when each string is struck next
        tn, midi, s = played[j][:3]
        nxt = next_on.get(s, 1e9)
        secs = played[j][3] * (rng.uniform(1.0, 1.5) if not let_ring else 1e9)
        ends[j] = min(tn + min(secs, 5.0), nxt - 0.005)
        next_on[s] = tn
    perf['sounding'] = [(p[0], p[1], e, p[5]) for p, e in zip(played, ends)]  # (onset, midi, end, soft): the labels
    def add(y, t0):
        i0 = int(max(0, t0) * SR)
        m = min(len(y), n - i0)
        if m > 0:
            mix[i0: i0 + m] += y[:m]

    peaks = []
    for j, (tn, midi, s, _, vel, soft) in enumerate(played):
        y = pluck(midi, max(0.04, ends[j] - tn), vel, s, soft, guitar, rng)
        add(y, tn)
        peaks.append(np.abs(y[: int(0.05 * SR)]).max() if len(y) else 0.0)
    ref = float(np.median(peaks)) if peaks else 1.0
    noises(played, ends, perf, lv, guitar, rng, add, ref)
    mix = fftconvolve(mix, body_ir(rng))[:n]
    wet = rng.uniform(*lv['room'])
    mix = mix + wet * fftconvolve(mix, room_ir(rng, rng.uniform(*lv.get('rt60', (0.15, 0.8)))))[:n]
    mix = sosfilt(butter(2, rng.uniform(60, 200), 'highpass', fs=SR, output='sos'), mix)
    mix = sosfilt(butter(2, rng.uniform(4000, 14000), 'lowpass', fs=SR, output='sos'), mix)
    mix *= rng.uniform(0.25, 0.8) / (np.abs(mix).max() + 1e-9)
    lo, hi = lv['noise']
    noise = pink(n, rng) * math.exp(rng.uniform(math.log(lo), math.log(hi)))
    if rng.random() < 0.2:  # mains hum
        tt = np.arange(n) / SR
        f = rng.choice([50, 60])
        noise += sum(np.sin(2 * np.pi * f * h * tt) / h for h in (1, 2, 3)) * rng.uniform(0.0005, 0.003)
    mix = np.tanh(mix + noise)
    return mix, guitar, let_ring


def burst(rng, secs, lo, hi, shape='hump'):
    """Band-limited noise with an envelope (a squeak, a thump, a tap)."""
    k = max(8, int(secs * SR))
    x = rng.normal(0, 1, k)
    x = sosfilt(butter(2, [lo, hi], 'bandpass', fs=SR, output='sos'), x)
    env = np.sin(np.linspace(0, np.pi, k)) ** 2 if shape == 'hump' else np.exp(-np.arange(k) / (0.25 * k))
    x *= env
    return x / (np.abs(x).max() + 1e-9)


def noises(played, ends, perf, lv, guitar, rng, add, ref):
    """What a guitar makes besides its notes, relative to a note's peak (ref)."""
    shift = perf['shift']
    last_fret = {}
    for j, (tn, midi, s, secs, vel, soft) in enumerate(played):
        fret = midi - shift - OPEN[s]
        moved = s in last_fret and abs(fret - last_fret[s]) >= 4
        last_fret[s] = fret
        # A finger sliding along a wound string to the new position.
        if rng.random() < (lv['squeak_shift'] if moved else lv['squeak']):
            lo = rng.uniform(800, 2500)
            add(burst(rng, rng.uniform(0.04, 0.15), lo, lo * rng.uniform(1.5, 3)) * ref * rng.uniform(0.05, 0.3), tn - rng.uniform(0.03, 0.12))
        # Damping a ringing string.
        if ends[j] - tn < secs * 1.6 and rng.random() < lv['thump']:
            add(burst(rng, rng.uniform(0.01, 0.03), 60, 600, 'decay') * ref * rng.uniform(0.05, 0.2), ends[j])
        # Fret buzz: a rattle while the note is loud.
        if rng.random() < lv['buzz']:
            b = burst(rng, rng.uniform(0.05, 0.15), 2000, 6000, 'decay')
            add(b * ref * vel * rng.uniform(0.1, 0.3), tn + 0.005)
        # Open strings ringing along with a note of their pitch class.
        if rng.random() < lv['symp']:
            for o in range(1, 7):
                if o != s and (OPEN[o] + shift - midi) % 12 == 0:
                    y = pluck(OPEN[o] + shift, rng.uniform(0.5, 2.0), 0.15, o, True, guitar, rng)
                    add(y * rng.uniform(0.05, 0.2), tn + 0.01)
    # Percussive style: slaps on the strings or the body, in time.
    for tp, amp in perf.get('perc', []):
        y = burst(rng, rng.uniform(0.02, 0.05), 80, 1500, 'decay')
        if rng.random() < 0.5:  # strings slapped against the frets
            z = pluck(int(rng.integers(40, 60)), 0.04, 0.7, int(rng.integers(4, 7)), False, guitar, rng)
            y = y + 0.7 * z[: len(y)] / (np.abs(z).max() + 1e-9) if len(z) >= len(y) else y
        add(y * ref * amp, tp)
    # Percussive ghost hits: muted strums, taps on the body.
    if lv['ghost'] and played:
        t0, t1 = played[0][0], played[-1][0]
        for tg in rng.uniform(t0, t1, rng.poisson(lv['ghost'] * max(0.0, t1 - t0))):
            if rng.random() < 0.5:
                y = burst(rng, rng.uniform(0.02, 0.05), 80, 400, 'decay')
            else:
                y = pluck(int(rng.integers(40, 65)), 0.03, 0.5, int(rng.integers(1, 7)), False, guitar, rng)
                y /= np.abs(y).max() + 1e-9
            add(y * ref * rng.uniform(0.1, 0.5), tg)


def write_wav(path, x):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes())


# --- driver -------------------------------------------------------------------

def job(args):
    score_path, set_name, level, k, max_secs = args
    name = os.path.splitext(os.path.basename(score_path))[0]
    out = os.path.join(DATA, 'takes', f'{set_name}__{name}__{level}{k}')
    if os.path.exists(out + '.json'):
        return None
    score = json.load(open(score_path))
    seed = int(hashlib.md5(f'{set_name}/{name}/{level}/{k}'.encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    lv = vary(LEVELS[level], rng) if level != 'clean' else LEVELS[level]
    perf = perform(score, lv, rng, max_secs)
    audio, guitar, let_ring = render(perf, lv, rng)
    if level == 'clean':
        bpm_set = 5 * round(perf['bpm'] / 5)
    else:  # the player sets the tempo roughly, or leaves the default
        bpm_set = 100 if rng.random() < 0.4 else 5 * round(perf['bpm'] * rng.uniform(0.85, 1.15) / 5)
    write_wav(out + '.wav', audio)
    label = {
        'pdf': score['pdf'], 'score': os.path.relpath(score_path, ROOT), 'set': set_name, 'level': level, 'seed': seed,
        'bpm_true': round(perf['bpm'], 2), 'bpm_set': bpm_set, 'shift': perf['shift'], 'detune': round(guitar['detune'], 1),
        'let_ring': let_ring, 'messy': lv.get('messy', 1.0), 'seconds': round(len(audio) / SR, 2), 'events': score['events'],
        'beatsPerBar': score['beatsPerBar'],
        'segments': perf['segments'],
        'notes': [[round(p[0], 4), p[1], p[2], round(p[3], 3), round(p[4], 2), int(p[5])] for p in sorted(perf['played'])],
    }
    with open(out + '.json.tmp', 'w') as f:
        json.dump(label, f)
    os.replace(out + '.json.tmp', out + '.json')
    return f"{set_name}/{name} {level}: {label['seconds']:.0f} s, ♩{perf['bpm']:.0f}, shift {perf['shift']}, {len(perf['segments'])} segment(s)"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--levels', default='clean,natural,hard')
    ap.add_argument('--takes', type=int, default=1, help='takes per piece and level')
    ap.add_argument('--sets', default='')
    ap.add_argument('--max-secs', type=float, default=150)
    ap.add_argument('--min-events', type=int, default=8)
    ap.add_argument('--limit', type=int, default=0, help='pieces per set')
    ap.add_argument('--workers', type=int, default=8)
    a = ap.parse_args()
    os.makedirs(os.path.join(DATA, 'takes'), exist_ok=True)
    jobs = []
    for d in sorted(glob.glob(os.path.join(DATA, 'scores', '*'))):
        s = os.path.basename(d)
        if a.sets and s not in a.sets.split(','):
            continue
        paths = sorted(glob.glob(os.path.join(d, '*.json')))
        paths = [p for p in paths if json.load(open(p)).get('events', 0) >= a.min_events]
        for p in paths[: a.limit or None]:
            for lv in a.levels.split(','):
                for k in range(a.takes):
                    jobs.append((p, s, lv, k, a.max_secs))
    print(f'{len(jobs)} takes', flush=True)
    with Pool(a.workers) as pool:
        for i, msg in enumerate(pool.imap_unordered(job, jobs), 1):
            if msg:
                print(f'[{i}/{len(jobs)}] {msg}', flush=True)


if __name__ == '__main__':
    sys.exit(main())
