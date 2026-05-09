"""
kokoro_tts.py
Generates MP3 voiceover using Kokoro TTS with British male voice (bm_george).
Called by voiceover.js via subprocess.

Usage: python3 scripts/kokoro_tts.py <text_file> <output_mp3>
The text file contains the cleaned script text.
"""

import sys
import os
import tempfile
import subprocess

def get_model_dir():
    """Store model files next to this script to avoid redownloading."""
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'kokoro-models')

def ensure_models():
    model_dir = get_model_dir()
    os.makedirs(model_dir, exist_ok=True)
    model_path = os.path.join(model_dir, 'kokoro-v0_19.onnx')
    voices_path = os.path.join(model_dir, 'voices.bin')

    if not os.path.exists(model_path):
        print('[kokoro] Downloading model (one-time, ~330MB)...', flush=True)
        import urllib.request
        urllib.request.urlretrieve(
            'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files/kokoro-v0_19.onnx',
            model_path
        )
        print('[kokoro] Model downloaded.', flush=True)

    if not os.path.exists(voices_path):
        print('[kokoro] Downloading voices...', flush=True)
        import urllib.request
        urllib.request.urlretrieve(
            'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files/voices.bin',
            voices_path
        )
        print('[kokoro] Voices downloaded.', flush=True)

    return model_path, voices_path

def chunk_text(text, max_chars=400):
    """Split at sentence boundaries to avoid TTS quality degradation on long inputs."""
    if len(text) <= max_chars:
        return [text]

    chunks = []
    sentences = []
    current = ''
    for char in text:
        current += char
        if char in '.!?' and len(current) > 20:
            sentences.append(current.strip())
            current = ''
    if current.strip():
        sentences.append(current.strip())

    buf = ''
    for s in sentences:
        if len(buf) + len(s) + 1 <= max_chars:
            buf += (' ' if buf else '') + s
        else:
            if buf:
                chunks.append(buf)
            buf = s
    if buf:
        chunks.append(buf)

    return chunks if chunks else [text]

def generate(text_file, output_mp3, voice='bm_george', speed=0.95):
    with open(text_file, 'r', encoding='utf-8') as f:
        text = f.read().strip()

    if not text:
        print('[kokoro] ERROR: Empty script', file=sys.stderr)
        sys.exit(1)

    model_path, voices_path = ensure_models()

    from kokoro_onnx import Kokoro
    import soundfile as sf
    import numpy as np

    print(f'[kokoro] Loading model...', flush=True)
    kokoro = Kokoro(model_path, voices_path)

    chunks = chunk_text(text)
    print(f'[kokoro] Generating {len(chunks)} chunk(s) | voice={voice} | speed={speed}', flush=True)

    all_samples = []
    sample_rate = 24000

    for i, chunk in enumerate(chunks):
        print(f'[kokoro] Chunk {i+1}/{len(chunks)} ({len(chunk)} chars)...', flush=True)
        samples, sr = kokoro.create(chunk, voice=voice, speed=speed, lang='en-gb')
        sample_rate = sr
        all_samples.append(samples)
        # Add a short pause between chunks (0.3s silence)
        silence = np.zeros(int(sr * 0.3), dtype=samples.dtype)
        all_samples.append(silence)

    combined = np.concatenate(all_samples)
    duration = len(combined) / sample_rate

    # Save as WAV first, then convert to MP3 via ffmpeg
    wav_tmp = output_mp3.replace('.mp3', '_tmp.wav')
    sf.write(wav_tmp, combined, sample_rate)

    # Convert to MP3 (better compatibility with Remotion)
    ffmpeg_ok = False
    try:
        result = subprocess.run(
            ['ffmpeg', '-y', '-i', wav_tmp, '-codec:a', 'libmp3lame', '-qscale:a', '2', output_mp3],
            capture_output=True, text=True
        )
        ffmpeg_ok = result.returncode == 0
    except FileNotFoundError:
        ffmpeg_ok = False
    finally:
        if os.path.exists(wav_tmp):
            os.remove(wav_tmp)

    if not ffmpeg_ok:
        # ffmpeg not available — save directly as WAV
        wav_out = output_mp3.replace('.mp3', '.wav')
        sf.write(wav_out, combined, sample_rate)
        print(f'[kokoro] ffmpeg not found — saved as WAV: {wav_out}', flush=True)
        print(f'OUTPUT_PATH:{wav_out}', flush=True)
    else:
        print(f'[kokoro] Done: {output_mp3} ({duration:.1f}s)', flush=True)
        print(f'OUTPUT_PATH:{output_mp3}', flush=True)

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print('Usage: python3 kokoro_tts.py <text_file> <output_mp3> [--voice VOICE] [--speed SPEED]', file=sys.stderr)
        sys.exit(1)

    text_file = sys.argv[1]
    output_mp3 = sys.argv[2]
    voice = 'bm_george'
    speed = 0.95

    args = sys.argv[3:]
    for i, arg in enumerate(args):
        if arg == '--voice' and i + 1 < len(args):
            voice = args[i + 1]
        elif arg == '--speed' and i + 1 < len(args):
            speed = float(args[i + 1])

    generate(text_file, output_mp3, voice=voice, speed=speed)
