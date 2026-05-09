"""
tts.py — Kokoro TTS wrapper for YouTube Empire.

Generates WAV from text using Kokoro (local CPU, no API key).
Fast: ~5-10 min per full script on CPU. Sample rate: 24kHz.

Usage: python scripts/tts.py <input.txt> <output.wav> [--voice VOICE] [--speed SPEED]

Voices (British):
  bm_george  — authoritative British male, BBC Radio 4 style (default)
  bm_lewis   — warmer, more conversational British male
  bf_emma    — clear, calm British female
  bf_isabella — warmer British female

First-time setup:
    pip install kokoro soundfile
    (model downloads automatically on first run, ~300MB)
"""

import argparse
import sys
import os

try:
    import numpy as np
except ImportError:
    print("ERROR: numpy not installed. Run: pip install numpy", file=sys.stderr)
    sys.exit(1)

try:
    import soundfile as sf
except ImportError:
    print("ERROR: soundfile not installed. Run: pip install soundfile", file=sys.stderr)
    sys.exit(1)

try:
    from kokoro import KPipeline
except ImportError:
    print("ERROR: kokoro not installed. Run: pip install kokoro", file=sys.stderr)
    sys.exit(1)

SAMPLE_RATE = 24000


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('input_file', help='Path to text file (UTF-8)')
    parser.add_argument('output_file', help='Path to output WAV')
    parser.add_argument('--voice', default='bm_george', help='Kokoro voice name')
    parser.add_argument('--speed', type=float, default=0.88,
                        help='Speech speed (0.88 = measured BBC pace, 1.0 = normal)')
    # --instruct kept for CLI compatibility but not used by Kokoro
    parser.add_argument('--instruct', default='', help='Ignored (Qwen3 compat shim)')
    args = parser.parse_args()

    if not os.path.exists(args.input_file):
        print(f"ERROR: input file not found: {args.input_file}", file=sys.stderr)
        sys.exit(1)

    with open(args.input_file, 'r', encoding='utf-8') as f:
        text = f.read().strip()

    if not text:
        print("ERROR: input file is empty", file=sys.stderr)
        sys.exit(1)

    print(f"[kokoro] Loading pipeline (British English, lang_code='b')...")
    print(f"[kokoro] Voice: {args.voice} | Speed: {args.speed} | Chars: {len(text)}")

    # lang_code='b' = British English (vs 'a' = American)
    pipeline = KPipeline(lang_code='b')

    all_audio = []
    chunk_count = 0

    # split_pattern=r'\n+' lets Kokoro handle prosody per paragraph —
    # better naturalness than sentence-level splitting
    generator = pipeline(
        text,
        voice=args.voice,
        speed=args.speed,
        split_pattern=r'\n+'
    )

    for i, (gs, ps, audio) in enumerate(generator):
        all_audio.append(audio)
        chunk_count += 1
        print(f"[kokoro] Segment {chunk_count} done ({len(audio)} samples)", flush=True)

    if not all_audio:
        print("ERROR: Kokoro produced no audio", file=sys.stderr)
        sys.exit(1)

    print(f"[kokoro] Concatenating {chunk_count} segment(s)...")
    combined = np.concatenate(all_audio)

    output_path = args.output_file
    if not output_path.endswith('.wav'):
        output_path = os.path.splitext(output_path)[0] + '.wav'

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    sf.write(output_path, combined, SAMPLE_RATE)

    size_mb = os.path.getsize(output_path) / 1024 / 1024
    print(f"[kokoro] Wrote {size_mb:.2f} MB -> {output_path}")
    print(f"OUTPUT_PATH:{output_path}")


if __name__ == '__main__':
    main()
