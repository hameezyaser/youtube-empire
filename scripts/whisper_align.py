"""
whisper_align.py — Word-level alignment using faster-whisper.

Transcribes the final MP3 voiceover and emits word-level timestamps
so the video renderer can draw captions that actually match the voice.

Usage:
  python scripts/whisper_align.py --audio data/audio/<slug>.mp3 --output data/captions/<slug>-words.json

Output JSON shape:
  {
    "duration": 654.12,
    "language": "en",
    "words": [
      {"word": "There's", "start": 0.12, "end": 0.38},
      ...
    ]
  }
"""

import argparse
import json
import sys
from pathlib import Path

from faster_whisper import WhisperModel


def run(audio_path: str, output_path: str, model_size: str) -> None:
    model = WhisperModel(model_size, device="cpu", compute_type="int8")

    segments, info = model.transcribe(
        audio_path,
        word_timestamps=True,
        beam_size=1,
        vad_filter=False,
        language="en",
        chunk_length=30,
        condition_on_previous_text=False,
    )

    words = []
    for seg in segments:
        if not seg.words:
            continue
        for w in seg.words:
            token = (w.word or "").strip()
            if not token:
                continue
            words.append({
                "word": token,
                "start": round(float(w.start), 3),
                "end": round(float(w.end), 3),
            })

    payload = {
        "duration": round(float(info.duration), 3),
        "language": info.language,
        "words": words,
    }

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"OUTPUT_PATH:{out.resolve()}")
    print(f"WORD_COUNT:{len(words)}")
    print(f"DURATION:{payload['duration']}")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--audio", required=True, help="Path to MP3/WAV input")
    p.add_argument("--output", required=True, help="Path to write JSON")
    p.add_argument("--model", default="base.en", help="Whisper model: tiny.en, base.en, small.en, medium.en")
    args = p.parse_args()

    try:
        run(args.audio, args.output, args.model)
        return 0
    except Exception as exc:
        print(f"ERROR:{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
