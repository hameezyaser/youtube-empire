/**
 * shorts-video-gen.js
 * Produces all 5 Shorts for a topic slug:
 *   1. Edge-TTS voiceover (via voiceover.js --short N)
 *   2. Whisper word-level caption alignment
 *   3. Remotion render → ShortsVideo composition (1080×1920)
 *   4. Output → data/videos/<slug>-short-N.mp4
 *
 * Applies all new quality rules:
 *   - Edge-TTS UK neural voices
 *   - Whisper-aligned captions (real timestamps, not word-count estimates)
 *   - No metadata leaking into voice or captions
 *
 * Run: node scripts/shorts-video-gen.js [slug]
 *   or: node scripts/shorts-video-gen.js [slug] --short 3  (single short)
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import * as mm from 'music-metadata';
import { cleanScriptForVoiceover } from './voiceover.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.join(__dirname, '..');
const DATA_DIR  = path.join(ROOT, 'data');
const REMOTION  = path.join(ROOT, 'remotion');
const PUBLIC    = path.join(REMOTION, 'public');

const FPS = 30;
const CAPTION_WORDS_MAX = 7;
const MIN_CAPTION_FRAMES = 60; // 2s min per caption card on Shorts

// ─── Whisper runner ───────────────────────────────────────────────────────────

function runWhisper(audioPath, outputJsonPath) {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'whisper_align.py');
    const child = spawn('python3', [
      script, '--audio', audioPath, '--output', outputJsonPath, '--model', 'base.en',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('close', code => {
      if (code !== 0) reject(new Error(`Whisper failed (exit ${code}): ${stderr || stdout}`));
      else resolve();
    });
  });
}

// ─── Voiceover runner ─────────────────────────────────────────────────────────

function runVoiceover(slug, shortIndex) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['scripts/voiceover.js', slug, '--short', String(shortIndex)], {
      cwd: ROOT, stdio: 'inherit', shell: false,
    });
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`voiceover.js exited with code ${code} for short #${shortIndex}`));
    });
  });
}

// ─── Caption chunker (from whisper words) ────────────────────────────────────

function buildShortsCaptions(words) {
  const caps = [];
  if (!words.length) return caps;
  let i = 0;
  while (i < words.length) {
    const end = Math.min(i + CAPTION_WORDS_MAX, words.length);
    const slice = words.slice(i, end);
    const text = slice.map(w => w.word).join(' ').replace(/\s+([,.!?;:])/g, '$1').trim();
    const startFrame = Math.round(slice[0].start * FPS);
    const rawEnd = Math.round(slice[slice.length - 1].end * FPS);
    const durationFrames = Math.max(MIN_CAPTION_FRAMES, rawEnd - startFrame);
    caps.push({ text, startFrame, durationFrames });
    i = end;
  }
  return caps;
}

// ─── Fallback caption chunker (no whisper) ───────────────────────────────────

function buildCaptionsFallback(scriptText, durationSec) {
  const words = cleanScriptForVoiceover(scriptText).split(/\s+/).filter(Boolean);
  const totalFrames = Math.round(durationSec * FPS);
  const framesPerWord = Math.max(4, totalFrames / words.length);
  const caps = [];
  let i = 0, frame = 0;
  while (i < words.length) {
    const slice = words.slice(i, i + CAPTION_WORDS_MAX).join(' ');
    const dur = Math.max(MIN_CAPTION_FRAMES, Math.round(slice.split(' ').length * framesPerWord));
    caps.push({ text: slice, startFrame: frame, durationFrames: dur });
    frame += dur;
    i += CAPTION_WORDS_MAX;
  }
  return caps;
}

// ─── Remotion render ──────────────────────────────────────────────────────────

function runRemotion(slug, shortIndex, totalDurationFrames) {
  return new Promise((resolve, reject) => {
    const outputPath = path.join(DATA_DIR, 'videos', `${slug}-short-${shortIndex}.mp4`);
    const propsPath  = path.join(PUBLIC, 'props', `${slug}-short-${shortIndex}.json`);
    const remotionCli = path.join(REMOTION, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');

    const args = [
      remotionCli, 'render',
      'src/index.ts',
      'ShortsVideo',
      outputPath,
      `--props=${propsPath}`,
      '--log=warn',
    ];

    console.log(`   🎬 Rendering Short #${shortIndex} (${(totalDurationFrames / FPS).toFixed(0)}s)...`);
    const child = spawn('node', args, { cwd: REMOTION, stdio: 'inherit', shell: false });
    child.on('close', code => {
      if (code === 0) resolve(outputPath);
      else reject(new Error(`Remotion exited with code ${code} for short #${shortIndex}`));
    });
  });
}

// ─── Process one Short ────────────────────────────────────────────────────────

async function processShort(slug, short, channelName) {
  const n = short.shortNumber;
  const audioPathWav = path.join(DATA_DIR, 'audio', `${slug}-short-${n}.wav`);
  const audioPathMp3 = path.join(DATA_DIR, 'audio', `${slug}-short-${n}.mp3`);
  const wordsPath  = path.join(DATA_DIR, 'captions', `${slug}-short-${n}-words.json`);
  const videoPath  = path.join(DATA_DIR, 'videos', `${slug}-short-${n}.mp4`);

  if (await fs.pathExists(videoPath)) {
    console.log(`   ✓ Short #${n} already rendered — skipping`);
    return videoPath;
  }

  // 1. Voiceover
  let audioPath = (await fs.pathExists(audioPathWav)) ? audioPathWav : audioPathMp3;
  if (!await fs.pathExists(audioPath)) {
    console.log(`\n   🎙️  Short #${n}: generating voiceover...`);
    await runVoiceover(slug, n);
    audioPath = (await fs.pathExists(audioPathWav)) ? audioPathWav : audioPathMp3;
  } else {
    console.log(`   ✓ Short #${n}: audio exists`);
  }

  if (!await fs.pathExists(audioPath)) {
    throw new Error(`Audio still missing after voiceover for short #${n}`);
  }

  const meta = await mm.parseFile(audioPath);
  const durationSec = meta.format.duration || 45;
  const totalDurationFrames = Math.round(durationSec * FPS);

  // 2. Whisper alignment
  let captions;
  await fs.ensureDir(path.join(DATA_DIR, 'captions'));

  try {
    console.log(`   🎧 Short #${n}: running Whisper alignment...`);
    await runWhisper(audioPath, wordsPath);
    const whisper = await fs.readJson(wordsPath);
    captions = buildShortsCaptions(whisper.words || []);
    console.log(`   ✓ Short #${n}: ${captions.length} caption cards from Whisper`);
  } catch (err) {
    console.warn(`   ⚠️  Short #${n}: Whisper failed (${err.message}) — falling back to proportional captions`);
    captions = buildCaptionsFallback(short.script, durationSec);
  }

  // 3. Build props
  const audioExt = path.extname(audioPath);
  const audioSrc = `audio/${slug}-short-${n}${audioExt}`;
  await fs.ensureDir(path.join(PUBLIC, 'audio'));
  await fs.copy(audioPath, path.join(PUBLIC, 'audio', `${slug}-short-${n}${audioExt}`), { overwrite: true });

  const props = {
    slug,
    shortNumber: n,
    title: short.title,
    hook: short.script.split(/[.!?]/)[0].trim().slice(0, 100),
    keyStatOrClaim: short.keyStatOrClaim || '',
    script: short.script,
    captions,
    audioSrc,
    totalDurationFrames,
    channelName,
    loopingStrategy: short.loopingStrategy || 'INFORMATION_DENSITY',
  };

  await fs.ensureDir(path.join(PUBLIC, 'props'));
  await fs.writeJson(path.join(PUBLIC, 'props', `${slug}-short-${n}.json`), props, { spaces: 2 });

  // 4. Render
  await fs.ensureDir(path.join(DATA_DIR, 'videos'));
  await runRemotion(slug, n, totalDurationFrames);

  if (!await fs.pathExists(videoPath)) {
    throw new Error(`Render completed but output missing: ${videoPath}`);
  }
  const stat = await fs.stat(videoPath);
  console.log(`   ✅ Short #${n} ready: ${(stat.size / 1024 / 1024).toFixed(1)} MB`);
  return videoPath;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export async function generateShortVideos(slug, { only } = {}) {
  const shortsPath = path.join(DATA_DIR, 'shorts', `${slug}-shorts.json`);
  if (!await fs.pathExists(shortsPath)) {
    throw new Error(`Shorts not found: ${shortsPath}. Run shorts-gen.js first.`);
  }

  const data = await fs.readJson(shortsPath);
  const shorts = data.shorts || [];
  if (!shorts.length) throw new Error('No shorts in JSON');

  const channelName = process.env.CHANNEL_NAME || 'The Money Brief';
  const toProcess = only ? shorts.filter(s => s.shortNumber === only) : shorts;

  console.log(`\n📱 SHORTS-VIDEO-GEN: ${slug} (${toProcess.length} short${toProcess.length !== 1 ? 's' : ''})`);

  const results = [];
  for (const short of toProcess) {
    try {
      const videoPath = await processShort(slug, short, channelName);
      results.push({ shortNumber: short.shortNumber, videoPath, title: short.title, tags: short.searchTags || [] });
    } catch (err) {
      console.error(`   ❌ Short #${short.shortNumber} failed: ${err.message}`);
    }
  }

  return results;
}

// CLI entry
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/shorts-video-gen.js');
if (isMain) {
  const slug = process.argv[2];
  if (!slug) { console.error('Usage: node scripts/shorts-video-gen.js [slug] [--short N]'); process.exit(1); }
  const shortIdx = process.argv.includes('--short')
    ? parseInt(process.argv[process.argv.indexOf('--short') + 1])
    : undefined;
  generateShortVideos(slug, shortIdx ? { only: shortIdx } : {})
    .catch(err => { console.error('❌', err.message); process.exit(1); });
}
