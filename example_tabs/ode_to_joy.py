"""Write "Ode to Joy" (Beethoven, 1824; public domain) as a simple guitar MIDI file.

Own arrangement: melody plus half-note bass roots, D major, 4/4, 100 bpm.
Usage: python3 ode_to_joy.py <output.mid>
"""
import struct, sys

TPQ = 480  # ticks per quarter note
Q, H, E, DQ = 1.0, 2.0, 0.5, 1.5  # note values in beats

# MIDI numbers (sounding pitch): A3=57 D4=62 E4=64 F#4=66 G4=67 A4=69
A3, D4, E4, FS4, G4, A4 = 57, 62, 64, 66, 67, 69
A2, D3 = 45, 50

phrase_a = [  # bars 1-4
    (FS4, Q), (FS4, Q), (G4, Q), (A4, Q),
    (A4, Q), (G4, Q), (FS4, Q), (E4, Q),
    (D4, Q), (D4, Q), (E4, Q), (FS4, Q),
]
melody = (
    phrase_a + [(FS4, DQ), (E4, E), (E4, H)]          # 1-4
    + phrase_a + [(E4, DQ), (D4, E), (D4, H)]         # 5-8
    + [(E4, Q), (E4, Q), (FS4, Q), (D4, Q),           # 9
       (E4, Q), (FS4, E), (G4, E), (FS4, Q), (D4, Q),  # 10
       (E4, Q), (FS4, E), (G4, E), (FS4, Q), (E4, Q),  # 11
       (D4, Q), (E4, Q), (A3, H)]                     # 12
    + phrase_a + [(E4, DQ), (D4, E), (D4, H)]         # 13-16
)
# Bass: two half notes per bar (chord roots).
bass_roots = [
    D3, D3, A2, A2, D3, D3, A2, A2,   # 1-4
    D3, D3, A2, A2, D3, D3, A2, D3,   # 5-8
    A2, D3, A2, D3, A2, A2, D3, A2,   # 9-12
    D3, D3, A2, A2, D3, D3, A2, D3,   # 13-16
]
bass = [(p, H) for p in bass_roots]

assert abs(sum(d for _, d in melody) - 64) < 1e-9, 'melody must fill 16 bars'
assert abs(sum(d for _, d in bass) - 64) < 1e-9, 'bass must fill 16 bars'


def vlq(v):
    out = [v & 0x7F]
    v >>= 7
    while v:
        out.insert(0, (v & 0x7F) | 0x80)
        v >>= 7
    return bytes(out)


def notes_to_events(notes, velocity):
    events, t = [], 0
    for pitch, beats in notes:
        dur = round(beats * TPQ)
        events.append((t, 1, bytes([0x90, pitch, velocity])))
        events.append((t + dur - 10, 0, bytes([0x80, pitch, 0])))  # tiny gap between repeated notes
        t += dur
    return events


meta = [
    (0, 0, b'\xff\x03' + vlq(len(b'Ode to Joy')) + b'Ode to Joy'),  # track name
    (0, 0, b'\xff\x51\x03' + (60_000_000 // 100).to_bytes(3, 'big')),  # 100 bpm
    (0, 0, b'\xff\x58\x04\x04\x02\x18\x08'),                    # 4/4
    (0, 0, b'\xff\x59\x02\x02\x00'),                            # D major (2 sharps)
    (0, 0, b'\xc0\x19'),                                        # program 25: steel-string guitar
]
events = sorted(meta + notes_to_events(melody, 92) + notes_to_events(bass, 70), key=lambda e: (e[0], e[1]))

track, last = b'', 0
for tick, _, data in events:
    track += vlq(tick - last) + data
    last = tick
track += b'\x00\xff\x2f\x00'

midi = b'MThd' + struct.pack('>IHHH', 6, 0, 1, TPQ) + b'MTrk' + struct.pack('>I', len(track)) + track
open(sys.argv[1], 'wb').write(midi)
print(f'wrote {sys.argv[1]}: {len(melody)} melody + {len(bass)} bass notes, {len(midi)} bytes')
