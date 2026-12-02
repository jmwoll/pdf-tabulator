#!/usr/bin/env python3
"""The play-along follower on real recordings: your own takes, videos of a
tab being played, recordings of yourself.

Real recordings have no record of where in the score the player is, so it
is worked out offline here, independently of the follower: the extracted
score is rendered (ml/play_render.py, steady tempo, no mistakes), both
signals become per-semitone pitch + onset features, and dynamic time warping
aligns them (the recording may have talking or other sound before and after
the piece; the score is played from its start, in order, possibly not to its end). The tuning offset in
cents and the shift in semitones (capo, E♭ tuning) are estimated first.
Alignment quality: the share of aligned score events that have an onset in
the recording within 100 ms, and the path cost.

A hand review (ml/review.js: listen with the caret on the tab, click to
correct) replaces both: its corrected positions are the truth, and only the
stretches listened to are scored.

Then the app's follower runs on the recording, once with the tempo the
alignment found (rounded to 5, what a player would set) and once with the
app's default (100), and is measured like the simulated takes.

Input: DATA/real/manifest.json, a list of {name, pdf, audio, kind} (paths
relative to the repository; audio as mono 44.1 kHz WAV in DATA/real/<name>.wav,
e.g. made with ffmpeg -i in.mp4 -ac 1 -ar 44100 out.wav). Recordings and the
manifest stay local (ml/data/ is not committed).

Usage: ml/.venv/bin/python ml/play_real.py [--only NAME,...] [--realign]
"""

import argparse
import json
import math
import os
import sys
import threading
import wave

import numpy as np
from numba import njit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import play_bench as pb  # noqa: E402
import play_render as pr  # noqa: E402

ROOT = pb.ROOT
REAL = os.path.join(pb.DATA, 'real')
SR = 44100
WIN = 8192
THETA = 30  # percentile of the cost matrix below which a match counts as good


def read_wav(path):
    with wave.open(path) as w:
        assert w.getframerate() == SR and w.getnchannels() == 1 and w.getsampwidth() == 2
        return np.frombuffer(w.readframes(w.getnframes()), '<i2').astype(np.float32) / 32768


# --- features -----------------------------------------------------------------

def spectrogram(x, hop):
    n = 1 + max(0, (len(x) - WIN) // hop)
    win = np.hanning(WIN).astype(np.float32)
    out = np.empty((n, WIN // 2 + 1), np.float32)
    for k in range(0, n, 256):
        idx = np.arange(k, min(n, k + 256))[:, None] * hop + np.arange(WIN)[None, :]
        out[k: k + len(idx)] = np.abs(np.fft.rfft(x[idx] * win, axis=1))
    return out


def tuning_cents(S):
    """Deviation of the recording from A440 equal temperament, in cents."""
    f = np.arange(S.shape[1]) * SR / WIN
    lo, hi = np.searchsorted(f, 80), np.searchsorted(f, 1200)
    frames = S[:: max(1, len(S) // 400)]
    angles, weights = [], []
    for s in frames:
        seg = s[lo - 1: hi + 1]
        pk = np.where((seg[1:-1] > seg[:-2]) & (seg[1:-1] >= seg[2:]) & (seg[1:-1] > 0.1 * seg.max()))[0] + 1
        for p in pk:
            a, b, c = np.log(seg[p - 1] + 1e-9), np.log(seg[p] + 1e-9), np.log(seg[p + 1] + 1e-9)
            d = 0.5 * (a - c) / (a - 2 * b + c) if a - 2 * b + c != 0 else 0
            freq = (lo - 1 + p + d) * SR / WIN
            cents = 1200 * math.log2(freq / 440)
            angles.append(2 * math.pi * cents / 100)
            weights.append(seg[p])
    if not angles:
        return 0.0
    angles, weights = np.array(angles), np.array(weights)
    return float(100 * math.atan2((weights * np.sin(angles)).sum(), (weights * np.cos(angles)).sum()) / (2 * math.pi))


def pitch_features(S, cents=0.0):
    """Per frame: energy per semitone C2..D♯7 (log, relative to the frame's
    loudest, unit length; zero in silence), the same for what is new (onsets),
    and which frames are silent. Per semitone rather than per pitch class:
    the guitar's range is narrow, and octaves tell passages apart."""
    f = np.arange(S.shape[1]) * SR / WIN
    midi = 69 + 12 * np.log2(np.maximum(f, 1e-6) / 440) - cents / 100
    pitch = np.round(midi).astype(int)
    ok = (f > 70) & (f < 5000) & (pitch >= 36) & (pitch < 100)
    P = np.zeros((len(S), 100), np.float32)
    np.add.at(P.T, pitch[ok], (S[:, ok] ** 2).T)
    P = P[:, 36:]
    V = np.log1p(100 * P / (P.max(1, keepdims=True) + 1e-12))
    O = np.maximum(0, np.diff(np.log1p(1000 * P / (P.max() + 1e-12)), axis=0, prepend=P[:1] * 0))
    energy = P.sum(1)
    quiet = energy < 0.01 * np.percentile(energy, 95)
    norm = lambda A: A / (np.linalg.norm(A, axis=1, keepdims=True) + 1e-9)
    V = norm(V)
    V[quiet] = 0
    return V.astype(np.float32), norm(O + 1e-3).astype(np.float32), quiet


def shifted(A, s):
    """Pitch features moved up s semitones (what falls off the range is dropped)."""
    out = np.roll(A, s, axis=1)
    if s > 0:
        out[:, :s] = 0
    elif s < 0:
        out[:, s:] = 0
    return out


@njit(cache=True)
def _dtw(C):
    """Rows: reference, columns: recording. Steps (1,1), (2,1), (1,2): the
    recording's tempo stays within 1/2..2x the reference's. The reference
    starts at its first frame, anywhere in the recording (talking or other
    sound before it); the path ends where its total is lowest. C has a
    threshold subtracted (good matches negative), so the path runs as long as
    the music keeps matching and stops where the recording does (a take that
    covers only part of the piece)."""
    n, m = C.shape
    INF = np.float32(1e30)
    D = np.full((n, m), INF, np.float32)
    B = np.zeros((n, m), np.int8)
    for j in range(m):
        D[0, j] = C[0, j]
    bi, bj, bv = 0, 0, INF
    for i in range(1, n):
        for j in range(1, m):
            best = D[i - 1, j - 1]
            b = 0
            if i >= 2:
                v = D[i - 2, j - 1] + C[i - 1, j]
                if v < best:
                    best, b = v, 1
            if j >= 2:
                v = D[i - 1, j - 2] + C[i, j - 1]
                if v < best:
                    best, b = v, 2
            if best < INF:
                D[i, j] = best + C[i, j]
                B[i, j] = b
                if D[i, j] < bv:
                    bv, bi, bj = D[i, j], i, j
    path = []
    i, j = bi, bj
    while True:
        path.append((i, j))
        if i == 0:
            break
        b = B[i, j]
        if b == 0:
            i, j = i - 1, j - 1
        elif b == 1:
            path.append((i - 1, j))
            i, j = i - 2, j - 1
        else:
            path.append((i, j - 1))
            i, j = i - 1, j - 2
    return path[::-1], bv


def onsets_of(x, hop=512):
    """Onset times (s) from spectral flux, for checking an alignment."""
    n = 1 + (len(x) - 2048) // hop
    idx = np.arange(n)[:, None] * hop + np.arange(2048)[None, :]
    S = np.log1p(100 * np.abs(np.fft.rfft(x[idx] * np.hanning(2048), axis=1)))
    flux = np.maximum(0, np.diff(S, axis=0)).sum(1)
    med = np.convolve(flux, np.ones(41) / 41, mode='same')
    pk = np.where((flux[1:-1] > flux[:-2]) & (flux[1:-1] >= flux[2:]) & (flux[1:-1] > 1.5 * med[1:-1] + 1e-6))[0] + 1
    return (pk + 1) * hop / SR + 1024 / SR


def align(score, x):
    """True position in the recording: (time, beat) knots, plus quality."""
    rng = np.random.default_rng(0)
    lv = dict(pr.LEVELS['clean'], jitter=0.0, strum=(0.0, 0.0), noise=(1e-5, 1e-5), room=(0.0, 0.0))
    perf = pr.perform(score, lv, rng, 1e9, bpm=90.0)
    ref_audio, _, _ = pr.render(perf, lv, rng)
    ref_knots = np.array(perf['segments'][0])
    hop = 2048
    while (len(ref_audio) / hop) * (len(x) / hop) > 70e6:
        hop *= 2
    Sx, Sr = spectrogram(x, hop), spectrogram(ref_audio.astype(np.float32), hop)
    cents = tuning_cents(Sx)
    Vx, Ox, qx = pitch_features(Sx, cents)
    Vr, Or, qr = pitch_features(Sr, 0.0)
    best = None
    for s in range(-5, 6):  # semitones the recording sounds above the score
        sim = np.einsum('ik,jk->ij', shifted(Vr, s), Vx)
        sim[np.ix_(qr, qx)] = 1.0  # silence matches silence
        cost_m = (1 - sim) + 0.5 * (1 - np.einsum('ik,jk->ij', shifted(Or, s), Ox))
        path, cost = _dtw((cost_m - np.percentile(cost_m, THETA)).astype(np.float32))
        path = np.array(path)
        if best is None or cost < best[1]:
            best = (s, cost, path, float(cost_m[path[:, 0], path[:, 1]].mean()))
    shift, _, path, norm_cost = best
    # Reference time -> recording time (mean of the recording frames on the path).
    t_ref = (path[:, 0] * hop + WIN / 2) / SR
    t_rec = (path[:, 1] * hop + WIN / 2) / SR
    uniq = np.unique(path[:, 0])
    rec_of = np.array([t_rec[path[:, 0] == i].mean() for i in uniq])
    ref_t = (uniq * hop + WIN / 2) / SR
    # Knots at every note event of the reference.
    ev_beats = np.unique(np.round([n[0] for n in score['notes']], 6))
    ev_ref_t = np.interp(ev_beats, ref_knots[:, 1], ref_knots[:, 0])
    ev_rec_t = np.interp(ev_ref_t, ref_t, rec_of)
    knots, last = [], -1.0
    for t, b in zip(ev_rec_t, ev_beats):
        if t > last + 1e-3:
            knots.append([round(float(t), 4), round(float(b), 4)])
            last = t
    # Quality: aligned events with an onset in the recording within 100 ms.
    on = onsets_of(x)
    k = np.searchsorted(on, ev_rec_t)
    near = np.minimum(np.abs(on[np.clip(k, 0, len(on) - 1)] - ev_rec_t), np.abs(on[np.clip(k - 1, 0, len(on) - 1)] - ev_rec_t))
    kn = np.array(knots)
    span = kn[-1, 0] - kn[0, 0]
    tempo = 60 * (kn[-1, 1] - kn[0, 1]) / span if span > 0 else 90.0
    return {
        'segments': [knots], 'shift': int(shift), 'cents': round(cents, 1), 'cost': round(float(norm_cost), 3),
        'onsetAgree': round(float((near < 0.1).mean()), 3), 'start': knots[0][0], 'end': knots[-1][0],
        'tempo': round(float(tempo), 1), 'hop': hop,
    }


# --- driver -------------------------------------------------------------------

def reviewed(name, lab):
    """The label with a hand review applied (DATA/real/<name>.review.json from
    ml/review.js), or None: the corrections replace the alignment's points
    within 1.5 s of them, and only the stretches listened to are trusted."""
    path = os.path.join(REAL, name + '.review.json')
    if not os.path.exists(path):
        return None
    rev = json.load(open(path))
    corr = [tuple(c) for c in rev['corrections']]
    knots = [k for k in lab['segments'][0] if all(abs(k[0] - t) >= 1.5 for t, _ in corr)] + [list(c) for c in corr]
    knots.sort()
    heard = np.array(rev['heard'] or [[0, 0]], dtype=float)

    def valid(t):
        return ((t[:, None] >= heard[None, :, 0]) & (t[:, None] <= heard[None, :, 1])).any(1)
    return dict(lab, segments=[knots]), valid


def trusted(lab):
    """Times where the two alignments agree within a beat (DP points
    interpolated; at most 2 s from a DP point)."""
    k = np.array(lab['segments'][0])
    d = np.array(lab.get('dp') or [[0, 0]], dtype=float)
    agree = np.abs(np.interp(d[:, 0], k[:, 0], k[:, 1]) - d[:, 1]) <= 1
    inside = (d[:, 0] >= k[0, 0]) & (d[:, 0] <= k[-1, 0])

    def valid(t):
        if not inside.any():
            return np.zeros(len(t), bool)
        dt, ag = d[inside, 0], agree[inside]
        i = np.clip(np.searchsorted(dt, t), 1, len(dt) - 1)
        near_prev, near_next = np.abs(t - dt[i - 1]), np.abs(dt[i] - t)
        ok = np.where(near_prev < near_next, ag[i - 1], ag[i]) & (np.minimum(near_prev, near_next) <= 2)
        return ok & (t >= k[0, 0]) & (t <= k[-1, 0])
    return valid



def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='')
    ap.add_argument('--realign', action='store_true')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--net', action='store_true', help='the follower with the onset net')
    a = ap.parse_args()
    items = json.load(open(os.path.join(REAL, 'manifest.json')))
    if a.only:
        items = [m for m in items if m['name'] in a.only.split(',')]

    # 1. Scores, as the app extracts them.
    todo = [m for m in items if not os.path.exists(os.path.join(REAL, m['name'] + '.score.json'))]

    def dump(page, m):
        res = page.evaluate('(u) => dumpScore(u)', '/' + m['pdf']) or {'notes': []}
        res['pdf'] = m['pdf']
        json.dump(res, open(os.path.join(REAL, m['name'] + '.score.json'), 'w'))
        return f"{m['name']}: {len(res['notes'])} notes, {res.get('events', 0)} events"
    if todo:
        pb.run_pool(todo, dump, a.workers)

    # 2. Offline alignment = the true position.
    for m in items:
        dst = os.path.join(REAL, m['name'] + '.label.json')
        score = json.load(open(os.path.join(REAL, m['name'] + '.score.json')))
        if len(score['notes']) < 8:
            print(f"{m['name']}: no usable score extracted, skipped")
            continue
        if os.path.exists(dst) and not a.realign:
            continue
        lab = align(score, read_wav(os.path.join(REAL, m['name'] + '.wav')))
        lab.update(events=score['events'], pdf=m['pdf'], kind=m['kind'])
        json.dump(lab, open(dst, 'w'))
        print(f"{m['name']}: aligned {lab['start']:.1f}-{lab['end']:.1f} s, shift {lab['shift']}, {lab['cents']:+.0f} cents, "
              f"♩{lab['tempo']:.0f}, cost {lab['cost']:.3f}, onsets agree {lab['onsetAgree']:.0%}", flush=True)

    # 3. A second, independent alignment: the onsets the follower detects,
    # aligned with the score events over the whole recording by dynamic
    # programming (groundTruth in test/take_bench.js), with the shift found
    # above. The follower is only judged where the two agree within a beat.
    todo = []
    for m in items:
        lp = os.path.join(REAL, m['name'] + '.label.json')
        if os.path.exists(lp) and ('dp' not in json.load(open(lp)) or a.realign):
            todo.append(m)

    def dp(page, m):
        lp = os.path.join(REAL, m['name'] + '.label.json')
        lab = json.load(open(lp))
        wav = '/' + os.path.relpath(os.path.join(REAL, m['name'] + '.wav'), ROOT)
        pts = page.evaluate('''async ([p, w, s, bpm]) => {
          const tb = await import('/test/take_bench.js');
          await openPdf(p);
          const ac = new OfflineAudioContext(1, 1, 44100);
          const buf = await ac.decodeAudioData(await (await fetch(w)).arrayBuffer());
          const r = followOffline(lastScore, buf, { bpm });
          return tb.groundTruth(r.follower.state.onsets, r.events, s).map((q) => [q.t, q.beat]);
        }''', ['/' + m['pdf'], wav, lab['shift'], 5 * round(lab['tempo'] / 5)])
        lab['dp'] = pts
        json.dump(lab, open(lp, 'w'))
        return f"{m['name']}: {len(pts)} onsets aligned"
    if todo:
        pb.run_pool(todo, dp, a.workers)

    # 4. The follower, with the tempo a player would set and with the default.
    runs = []
    for m in items:
        lp = os.path.join(REAL, m['name'] + '.label.json')
        if os.path.exists(lp):
            lab = json.load(open(lp))
            for bpm in (5 * round(lab['tempo'] / 5), 100):
                runs.append((m, lab, bpm))
    rows, lock = [], threading.Lock()

    def follow(page, job):
        m, lab, bpm = job
        tr = page.evaluate('([p, w, o]) => followTake(p, w, o)', ['/' + m['pdf'], '/' + os.path.relpath(os.path.join(REAL, m['name'] + '.wav'), ROOT), {'bpm': bpm, 'net': a.net}])
        if tr['events'] != lab['events']:
            return f"{m['name']}: score changed, skipped"
        rev = reviewed(m['name'], lab)
        if rev:  # checked by hand
            lab, valid = rev
        else:  # where the two alignments agree
            valid = trusted(lab)
        res = pb.metrics(lab, tr, valid)
        t = np.arange(lab['start'], lab['end'], 0.05)
        res['trusted'] = float(valid(t).mean()) if len(t) else 0.0
        res['reviewed'] = bool(rev)
        res.update(name=m['name'], kind=m['kind'], bpmSet=bpm, shiftFound=tr['shift'], bpmFound=tr['bpm'], onsets=tr['onsets'], matches=tr['matches'])
        with lock:
            rows.append(res)
        return f"{m['name']} ♩{bpm}: within 1 beat {res['within1']:.0%}"
    pb.run_pool(runs, follow, a.workers)

    print(f"\n{'recording':<22}{'kind':<6}{'aligned':>9}{'trusted':>8}{'agree':>7}{'shift':>9}{'♩ real':>7}{'♩ set':>6}"
          f"{'meanErr':>9}{'medErr':>8}{'within1':>9}{'lost>4':>8}{'lock s':>8}{'jumps':>6}{'matched':>9}")
    for r in sorted(rows, key=lambda r: (r['kind'], r['name'], r['bpmSet'] == 100)):
        lab = json.load(open(os.path.join(REAL, r['name'] + '.label.json')))
        print(f"{r['name'][:21]:<22}{r['kind']:<6}{lab['end'] - lab['start']:>8.0f}s{r['trusted']:>8.0%}{lab['onsetAgree']:>7.0%}"
              f"{lab['shift']:>4}/{r['shiftFound']:<4}{lab['tempo']:>7.0f}{r['bpmSet']:>6}"
              f"{r['meanErr']:>9.2f}{r['medErr']:>8.2f}{r['within1']:>9.0%}{r['lost4']:>8.0%}{r['lock']:>8.1f}{r['jumps']:>6}"
              f"{r['matches'] / max(1, r['onsets']):>9.0%}")
    json.dump(rows, open(os.path.join(REAL, 'results-net.json' if a.net else 'results.json'), 'w'), indent=1)


if __name__ == '__main__':
    sys.exit(main())
