#!/usr/bin/env python3
"""Original background music for the teaser video (no samples, nothing borrowed): warm pads, a plucked arpeggio,
bass and light drums, in D major, I-V-vi-IV. Made to fit the video's bars so scene changes land on the beat.

  python3 tools/teaser-music.py OUT.wav --bpm 96 --bars 29 --quiet 14 --end 26

--quiet: bars (counted from 0) where the drums drop out (e.g. under a section card)
--end:   bar where the drums stop and the last chord rings out
Needs numpy.
"""
import argparse, wave
import numpy as np

SR = 44100
p = argparse.ArgumentParser()
p.add_argument('out'); p.add_argument('--bpm', type=float, default=96); p.add_argument('--bars', type=int, default=29)
p.add_argument('--quiet', type=int, nargs='*', default=[]); p.add_argument('--end', type=int, default=None)
p.add_argument('--seed', type=int, default=7)
a = p.parse_args()
rng = np.random.default_rng(a.seed)

beat = 60.0 / a.bpm
bar = 4 * beat
end_bar = a.end if a.end is not None else a.bars - 2
total = a.bars * bar + 2.5  # ring-out
N = int(total * SR)
L = np.zeros(N); R = np.zeros(N)

def midi(n): return 440.0 * 2 ** ((n - 69) / 12)
def env(n, att, rel, sus=1.0):
    e = np.ones(n) * sus
    ka = max(1, int(att * SR)); kr = max(1, int(rel * SR))
    e[:ka] = np.linspace(0, sus, ka)[:n] if ka <= n else np.linspace(0, sus, ka)[:n]
    if kr < n: e[-kr:] *= np.linspace(1, 0, kr)
    return e
def add(sig, t, pan=0.0, gain=1.0):
    i = int(t * SR)
    if i >= N: return
    sig = sig[:N - i] * gain
    L[i:i + len(sig)] += sig * np.sqrt(0.5 * (1 - pan)); R[i:i + len(sig)] += sig * np.sqrt(0.5 * (1 + pan))
def lowpass(x, fc):
    # one-pole, run twice for a gentler slope
    k = np.exp(-2 * np.pi * fc / SR)
    for _ in range(2):
        y = np.empty_like(x); acc = 0.0
        for j in range(len(x)): acc = (1 - k) * x[j] + k * acc; y[j] = acc
        x = y
    return x
def lp_fast(x, fc):
    # FFT low-pass for long signals
    X = np.fft.rfft(x); f = np.fft.rfftfreq(len(x), 1 / SR)
    X *= 1 / np.sqrt(1 + (f / fc) ** 4)
    return np.fft.irfft(X, len(x))

# I - V - vi - IV in D: D, A, Bm, G (voicings around middle C), bass roots
CHORDS = [[62, 66, 69, 74], [61, 64, 69, 73], [62, 66, 71, 74], [62, 67, 71, 74]]
ROOTS = [38, 33, 35, 31]

# ── pads: detuned saws, filtered, slow swell, one chord per bar ──
for b in range(a.bars + 1):
    ch = CHORDS[b % 4]; t0 = b * bar
    dur = bar * (2.2 if b >= end_bar else 1.05)
    n = int(dur * SR); t = np.arange(n) / SR
    s = np.zeros(n)
    for m in ch:
        for det in (-0.08, 0.08):
            f = midi(m) * 2 ** (det / 12)
            s += 2 * ((t * f) % 1.0) - 1
    s = lp_fast(s, 1400 if b < end_bar else 900) * env(n, 0.35, 0.6 if b < end_bar else 2.0)
    add(s, t0, 0.0, 0.035 if b > 0 else 0.028)

# ── plucked arpeggio (Karplus-Strong), eighth notes ──
def pluck(f, dur, bright=0.5):
    n = int(dur * SR); p_ = max(2, int(SR / f))
    buf = rng.uniform(-1, 1, p_); out = np.empty(n)
    for j in range(n):
        out[j] = buf[j % p_]
        buf[j % p_] = 0.5 * (buf[j % p_] + buf[(j + 1) % p_]) * (0.996 - 0.004 * (1 - bright))
    return out
pattern = [0, 2, 1, 3, 2, 1, 3, 2]
cache = {}
for b in range(min(a.bars, end_bar + 1)):
    ch = CHORDS[b % 4]
    for k in range(8):
        t0 = b * bar + k * beat / 2
        m = ch[pattern[k]] + 12
        if m not in cache: cache[m] = pluck(midi(m), 1.2)
        g = 0.16 if k % 2 == 0 else 0.11
        if b == end_bar and k > 0: break
        add(cache[m], t0, -0.35 if k % 2 else 0.35, g)

# ── bass: root on 1, 2-and, 3 ──
for b in range(1, min(a.bars, end_bar + 1)):
    f = midi(ROOTS[b % 4])
    for off, d in ((0, 0.9 * beat), (1.5 * beat, 0.45 * beat), (2 * beat, 1.6 * beat)):
        if b == end_bar and off > 0: break
        n = int(d * SR); t = np.arange(n) / SR
        s = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t) + 0.12 * np.sin(6 * np.pi * f * t)
        add(s * env(n, 0.005, 0.08), b * bar + off, 0.0, 0.22)

# ── drums ──
def kick():
    n = int(0.35 * SR); t = np.arange(n) / SR
    f = 50 + 90 * np.exp(-t * 35)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9)
def snare():
    n = int(0.25 * SR); t = np.arange(n) / SR
    nz = rng.uniform(-1, 1, n); nz = nz - lowpass(nz.copy(), 1500)
    return (0.6 * nz + 0.4 * np.sin(2 * np.pi * 190 * t)) * np.exp(-t * 18)
def hat(open_=False):
    n = int((0.18 if open_ else 0.05) * SR); t = np.arange(n) / SR
    nz = rng.uniform(-1, 1, n); nz = np.diff(np.concatenate([[0], nz]))
    return lp_fast(nz * np.exp(-t * (18 if open_ else 70)), 9000)
K, S, H, HO = kick(), snare(), hat(), hat(True)
for b in range(2, end_bar):
    if b in a.quiet: continue
    t0 = b * bar
    add(K, t0, 0, 0.55); add(K, t0 + 2 * beat, 0, 0.5)
    if b % 2 == 1: add(K, t0 + 3.5 * beat, 0, 0.3)
    add(S, t0 + beat, 0.1, 0.16); add(S, t0 + 3 * beat, 0.1, 0.16)
    for k in range(8):
        add(HO if k == 7 and b % 4 == 3 else H, t0 + k * beat / 2, 0.4, 0.028 if k % 2 else 0.02)
# a soft cymbal swell into the first drums and before the end
def swell(d):
    n = int(d * SR); t = np.arange(n) / SR
    nz = rng.uniform(-1, 1, n); nz = nz - lp_fast(nz, 5000)
    return nz * (t / d) ** 2
add(swell(bar), 1 * bar, 0, 0.025)
for q in a.quiet:
    add(swell(bar), q * bar, 0, 0.02)

# ── reverb (FFT convolution with a decaying noise tail) and mastering ──
ir_n = int(1.8 * SR); tt = np.arange(ir_n) / SR
for ch_i, x in enumerate((L, R)):
    ir = rng.standard_normal(ir_n) * np.exp(-tt * 3.2); ir[0] = 0
    ir = lp_fast(ir, 6000); ir /= np.sqrt(np.sum(ir ** 2))
    n_fft = 1 << int(np.ceil(np.log2(N + ir_n)))
    wet = np.fft.irfft(np.fft.rfft(x, n_fft) * np.fft.rfft(ir, n_fft), n_fft)[:N]
    x += 0.22 * wet
mix = np.stack([L, R], axis=1)
mix = np.tanh(mix * 1.6) / np.tanh(1.6)                        # gentle glue
fade = int(1.5 * SR); mix[-fade:] *= np.linspace(1, 0, fade)[:, None]
mix[: int(0.02 * SR)] *= np.linspace(0, 1, int(0.02 * SR))[:, None]
mix /= np.max(np.abs(mix)) / 0.89                              # about -1 dBFS peak
with wave.open(a.out, 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((mix * 32767).astype('<i2').tobytes())
print(f'{a.out}: {total:.1f} s, {a.bpm} BPM, bar {bar:.3f} s')
