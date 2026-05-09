/**
 * video-gen.js
 * Renders a full video for a topic slug using Remotion.
 *
 * What it does:
 *   1. Parse the script .md into sections with key phrases + captions
 *   2. Get audio duration (music-metadata)
 *   3. Fetch stock footage from Pexels API (one clip per section)
 *   4. Pick background music from remotion/public/music/ (if available)
 *   5. Write props JSON → remotion/public/props/[slug].json
 *   6. Run: npx remotion render
 *   7. Output → data/videos/[slug].mp4
 *
 * Run: node scripts/video-gen.js [slug]
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn, execFile } from 'child_process';
import * as mm from 'music-metadata';

const __dirname   = path.dirname(fileURLToPath(import.meta.url));
const ROOT        = path.join(__dirname, '..');
const DATA_DIR    = path.join(ROOT, 'data');
const REMOTION    = path.join(ROOT, 'remotion');
const PUBLIC      = path.join(REMOTION, 'public');

const FPS               = 30;
const HOOK_FRAMES       = 450;  // 15s hook screen
const END_SCREEN_FRAMES = 300;  // 10s end screen
const WORDS_PER_MINUTE  = 148;  // UK voiceover pace
const CAPTION_WORDS     = 16;   // words per caption card (legacy fallback only)
const MIN_CAPTION_FRAMES = 90;  // 3s minimum per caption (legacy fallback only)

// Pexels search queries — contextual, NOT literal to script words
// Avoid: "person checking bills worried", "coins stacking", "skyscrapers"
// Use: metaphorical, contextual UK-specific imagery
const PEXELS_QUERIES = {
  hook:      ['london city aerial dawn timelapse', 'underground train commute blur motion', 'busy uk street wide angle'],
  stakes:    ['uk street market people walking', 'british newspaper close up headlines', 'office desk work london'],
  problem:   ['paperwork bureaucracy documents table', 'waiting room seats empty', 'clock time pressure concept'],
  solution:  ['person typing laptop coffee morning', 'whiteboard planning notes handwriting', 'sunrise over city buildings'],
  proof:     ['graph chart data screen closeup', 'spreadsheet numbers screen glow', 'calculator pen notebook desk'],
  cta:       ['open door light corridor pathway', 'sunrise window morning light', 'notebook pen writing planning'],
};

// ─── ffmpeg downsample (keeps Remotion renders fast) ─────────────────────────

function ffmpegDownsample(inputPath, outputPath) {
  return new Promise(resolve => {
    const args = [
      '-y', '-i', inputPath,
      '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2',
      '-r', '30',            // force constant frame rate — prevents Remotion "Output changed" compositor errors with VFR footage
      '-g', '30',            // keyframe every 1s at 30fps
      '-preset', 'fast',
      '-crf', '23',
      '-an',                  // strip audio — Remotion only needs video
      outputPath,
    ];
    const ffmpegBin = process.env.FFMPEG_PATH || 'C:\\Users\\eshaa\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1-full_build\\bin\\ffmpeg.exe';
    execFile(ffmpegBin, args, { windowsHide: true }, (err) => resolve(!err));
  });
}

// ─── Pexels footage fetcher ───────────────────────────────────────────────────

async function fetchPexelsFootage(sectionType, slug, index) {
  const apiKey = process.env.PEXELS_API_KEY;
  if (!apiKey) return null;

  const queries = PEXELS_QUERIES[sectionType] || PEXELS_QUERIES.solution;
  const query = queries[index % queries.length];

  try {
    const res = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=8&size=medium&orientation=landscape`,
      { headers: { Authorization: apiKey } }
    );
    if (!res.ok) throw new Error(`Pexels API ${res.status}`);
    const data = await res.json();
    const videos = data.videos || [];
    if (!videos.length) return null;

    // Pick a video — avoid always using the first result (keeps variety across runs)
    const pick = videos[index % videos.length];
    const file = pick.video_files?.find(f => f.quality === 'hd' && f.width >= 1280)
      || pick.video_files?.find(f => f.width >= 854)
      || pick.video_files?.[0];
    if (!file?.link) return null;

    // Download to remotion/public/footage/
    const destDir  = path.join(PUBLIC, 'footage');
    await fs.ensureDir(destDir);
    const destFile = path.join(destDir, `${slug}-${index}.mp4`);

    // Skip if already downloaded (idempotent)
    if (await fs.pathExists(destFile)) {
      console.log(`   Footage cached: footage/${slug}-${index}.mp4`);
      return `footage/${slug}-${index}.mp4`;
    }

    console.log(`   Downloading footage [${index}]: "${query}" (${Math.round(file.width)}p)`);
    const resp = await fetch(file.link);
    if (!resp.ok) throw new Error(`Download failed: ${resp.status}`);
    const buffer = await resp.arrayBuffer();
    const rawFile = destFile.replace('.mp4', '-raw.mp4');
    await fs.writeFile(rawFile, Buffer.from(buffer));

    // Downsample to 720p + 1s keyframe interval — Remotion decodes footage per
    // frame, so large 1080p clips make renders 20–30x slower. Keyframes every
    // 1s mean the decoder never has to rewind far.
    const ok = await ffmpegDownsample(rawFile, destFile);
    if (!ok) {
      // ffmpeg missing — fall back to raw download
      await fs.move(rawFile, destFile, { overwrite: true });
      console.warn(`   ⚠️  ffmpeg not found — using raw ${Math.round(file.width)}p clip (render will be slower)`);
    } else {
      await fs.remove(rawFile).catch(() => {});
      console.log(`   ✓ Saved footage/${slug}-${index}.mp4 (720p + 1s keyframes)`);
    }
    return `footage/${slug}-${index}.mp4`;

  } catch (err) {
    console.warn(`   ⚠️  Pexels failed for section ${index}: ${err.message} — using glow background`);
    return null;
  }
}

// ─── Music picker ─────────────────────────────────────────────────────────────
// Looks in remotion/public/music/ for .mp3 files added by the user.
// Returns a relative path (from public/) or null.

async function pickMusicTrack(slug) {
  const musicDir = path.join(PUBLIC, 'music');
  if (!await fs.pathExists(musicDir)) return null;
  const files = (await fs.readdir(musicDir)).filter(f => f.endsWith('.mp3'));
  if (!files.length) return null;

  // Rotate tracks based on slug hash so every video gets a different track
  // but the same slug always gets the same track (deterministic, no jarring re-renders)
  const hash = slug.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
  return `music/${files[hash % files.length]}`;
}

// ─── Script parser ────────────────────────────────────────────────────────────

const VISUAL_RE  = /\[VISUAL:[^\]]*\]/gi;
const MARKER_RE  = /\[(?:PATTERN_INTERRUPT|MID-ROLL[^\]]*)\]/gi;
const CHART_RE   = /\[CHART:\s*([^\]]+)\]/gi;
const CALLOUT_RE = /\[CALLOUT:\s*([^\]]+)\]/gi;
const COMPARE_RE = /\[COMPARE:\s*([^\]]+)\]/gi;
const STAT_RE    = /£[\d,]+(?:\s*(?:billion|million|thousand|bn|m|k))?|\d+(?:\.\d+)?%|[\d,]+(?:\s*(?:billion|million|thousand))/gi;

function clean(text) {
  return text
    .replace(VISUAL_RE, '')
    .replace(MARKER_RE, '')
    .replace(/\[.*?\]/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\*\*[^*\n]+:\*\*.*$/gm, '')  // strip **Key:** value metadata lines
    .replace(/^HOOK_TYPE:.*$/gm, '')          // strip HOOK_TYPE: info lines
    .replace(/^---+\s*$/gm, '')              // strip horizontal rules
    .replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectStats(text) {
  STAT_RE.lastIndex = 0;
  const results = [];
  let match;
  while ((match = STAT_RE.exec(text)) !== null) {
    const value = match[0].trim();
    const afterIdx = match.index + value.length;
    const context = text.slice(afterIdx, afterIdx + 65).replace(/[\n\r]/g, ' ').replace(/^[\s,\-–]+/, '').split('.')[0].slice(0, 55);
    const colour = /debt|ow[ei]|miss|lose|cost/i.test(text.slice(Math.max(0, match.index - 40), match.index))
      ? 'red' : value.includes('%') ? 'gold' : 'green';
    results.push({ value, label: context || 'of UK households', colour });
    if (results.length >= 2) break; // max 2 per section
  }
  return results;
}

function chunkIntoCaption(text, totalFrames) {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const framesPerWord = Math.max(6, totalFrames / words.length);
  const chunks = [];
  let i = 0, frame = 0;
  while (i < words.length) {
    const slice = words.slice(i, i + CAPTION_WORDS).join(' ');
    const dur = Math.max(MIN_CAPTION_FRAMES, Math.round(slice.split(' ').length * framesPerWord));
    chunks.push({ text: slice, startFrame: frame, durationFrames: dur });
    frame += dur;
    i += CAPTION_WORDS;
  }
  return chunks;
}

/**
 * Parse `[CHART: label1:value1 | label2:value2]` markers.
 * Returns charts with their character offset in the source text so we can
 * convert to a frame start later.
 */
function parseCharts(text) {
  const out = [];
  let m;
  CHART_RE.lastIndex = 0;
  while ((m = CHART_RE.exec(text)) !== null) {
    const body = m[1].trim();
    const bars = body.split('|').map(part => {
      const [label, raw] = part.split(':').map(s => (s || '').trim());
      const num = parseFloat(String(raw || '').replace(/[^\d.\-]/g, '')) || 0;
      return { label: label || '', value: num, valueLabel: raw || '' };
    }).filter(b => b.label);
    if (bars.length) out.push({ charIdx: m.index, bars });
  }
  return out;
}

/**
 * Parse `[CALLOUT: 1. foo | 2. bar | 3. baz]` markers.
 */
function parseCallouts(text) {
  const out = [];
  let m;
  CALLOUT_RE.lastIndex = 0;
  while ((m = CALLOUT_RE.exec(text)) !== null) {
    const items = m[1].split('|').map(s => s.replace(/^\s*\d+\.\s*/, '').trim()).filter(Boolean);
    if (items.length) out.push({ charIdx: m.index, items });
  }
  return out;
}

/**
 * Parse `[COMPARE: leftLabel:leftText | rightLabel:rightText]` markers.
 */
function parseCompares(text) {
  const out = [];
  let m;
  COMPARE_RE.lastIndex = 0;
  while ((m = COMPARE_RE.exec(text)) !== null) {
    const parts = m[1].split('|').slice(0, 2);
    if (parts.length !== 2) continue;
    const [leftLabel, ...leftRest] = parts[0].split(':');
    const [rightLabel, ...rightRest] = parts[1].split(':');
    out.push({
      charIdx: m.index,
      leftLabel: (leftLabel || '').trim(),
      leftText: leftRest.join(':').trim(),
      rightLabel: (rightLabel || '').trim(),
      rightText: rightRest.join(':').trim(),
    });
  }
  return out;
}

/**
 * Convert a character-offset in the raw section text to an approximate frame
 * offset inside that section, given the section's frame duration and word
 * distribution. The marker is placed just before the word following the
 * marker's character position.
 */
function markerFrameInSection(charIdx, rawText, sectionDurFrames) {
  const beforeWords = rawText.slice(0, charIdx).split(/\s+/).filter(Boolean).length;
  const totalWords = rawText.split(/\s+/).filter(Boolean).length || 1;
  return Math.max(30, Math.round((beforeWords / totalWords) * sectionDurFrames));
}

function extractKeyPhrase(text) {
  // First sentence, max 100 chars, cleaned of markdown
  const clean_text = clean(text);
  const sentence = clean_text.split(/[.!?]/)[0].trim();
  return sentence.length > 100 ? sentence.slice(0, 97) + '...' : sentence;
}

function extractHookStat(text) {
  // Pull the first £N or N% from the hook text for the billboard moment
  STAT_RE.lastIndex = 0;
  const match = STAT_RE.exec(text);
  return match ? match[0].trim() : null;
}

function parseScript(content) {
  const titleMatch = content.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : '';

  const rawSections = [];
  const lines = content.split('\n');
  let current = null;
  let textLines = [];

  for (const line of lines) {
    // Detect section headers: [0:00–2:30] SOLUTION — ...
    const headerMatch = line.match(/^\*{0,2}\[(\d+:\d+)[–\-]+(\d+:\d+)\]\s*([A-Z][A-Z\s&]*?)\*{0,2}(?:\s*—|\s*$)/);
    if (headerMatch) {
      if (current) rawSections.push({ ...current, rawText: textLines.join('\n') });
      const label = headerMatch[3].trim();
      const typeMap = { HOOK: 'hook', STAKES: 'stakes', PROBLEM: 'problem', SOLUTION: 'solution', PROOF: 'proof', CTA: 'cta' };
      current = { type: typeMap[label] || 'solution', label, hasPatternInterrupt: false };
      textLines = [];
    } else {
      if (MARKER_RE.test(line)) { if (current) current.hasPatternInterrupt = true; MARKER_RE.lastIndex = 0; }
      else if (!VISUAL_RE.test(line)) { VISUAL_RE.lastIndex = 0; textLines.push(line); }
    }
  }
  if (current) rawSections.push({ ...current, rawText: textLines.join('\n') });

  // Fallback: one section from everything
  if (!rawSections.length) {
    rawSections.push({ type: 'solution', label: 'MAIN CONTENT', hasPatternInterrupt: false, rawText: clean(content) });
  }

  return { title, rawSections };
}

// ─── Aligned (Whisper) timings ────────────────────────────────────────────────
/**
 * Build sections using real word-level timestamps from align-captions.js.
 * `aligned` is the parsed data/captions/<slug>-aligned.json payload.
 * `contentRawSections` is rawSections filtered to exclude the hook.
 * `hookEndSec` is the second at which the hook voice ends (content begins).
 */
function buildSectionsFromAligned(contentRawSections, aligned, hookEndSec) {
  const alignedByType = new Map();
  for (const s of aligned.sections) {
    if (!alignedByType.has(s.label)) alignedByType.set(s.label, s);
  }

  const lastCaptionEndSec = aligned.captions[aligned.captions.length - 1]?.endSec ?? 0;

  return contentRawSections.map((raw, i) => {
    const cleanText = clean(raw.rawText);
    // Try exact label match first, then positional match (handles label mismatches
    // when script has no section headers — align-captions uses 'MAIN', video-gen uses 'MAIN CONTENT')
    const alignedSec = alignedByType.get(raw.label) ?? aligned.sections[i];

    const startSec = alignedSec?.startSec ?? (hookEndSec + i * 30);
    const isLast = i === contentRawSections.length - 1;
    const endSec = alignedSec?.endSec ?? (isLast && lastCaptionEndSec ? lastCaptionEndSec : startSec + 60);

    const startFrame = Math.round(startSec * FPS);
    const durationFrames = Math.max(240, Math.round((endSec - startSec) * FPS));

    // Captions inside this section's time range
    const rangeCaps = aligned.captions.filter(c => c.startSec >= startSec - 0.01 && c.startSec < endSec);
    const captions = rangeCaps.map(c => ({
      text: c.text,
      startFrame: Math.max(0, Math.round((c.startSec - startSec) * FPS)),
      durationFrames: Math.max(MIN_CAPTION_FRAMES, Math.round((c.endSec - c.startSec) * FPS)),
    }));

    // Stats: anchor to the exact caption where the stat value is spoken
    const rawStats = detectStats(cleanText);
    const stats = rawStats.map((stat, si) => {
      const key = stat.value.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 6);
      const ref = captions.find(c => c.text.replace(/[^a-z0-9]/gi, '').toLowerCase().includes(key));
      return { ...stat, startFrame: (ref?.startFrame ?? si * 300) + 15 };
    });

    // Visual markers: anchor to the caption nearest the marker's position in the script
    // by matching the words immediately after the marker to captions
    const sectionWords = cleanText.split(/\s+/).filter(Boolean);
    const totalWords = sectionWords.length || 1;

    const charts = parseCharts(raw.rawText).map(c => {
      const wordsBefore = raw.rawText.slice(0, c.charIdx).split(/\s+/).filter(Boolean).length;
      const ratio = wordsBefore / totalWords;
      const nearestCap = captions.reduce((best, cap) => {
        const capRatio = cap.startFrame / durationFrames;
        return Math.abs(capRatio - ratio) < Math.abs((best?.startFrame ?? 0) / durationFrames - ratio) ? cap : best;
      }, captions[0]);
      return { startFrame: (nearestCap?.startFrame ?? Math.round(ratio * durationFrames)) + 10, bars: c.bars };
    });

    const callouts = parseCallouts(raw.rawText).map(c => {
      const wordsBefore = raw.rawText.slice(0, c.charIdx).split(/\s+/).filter(Boolean).length;
      const ratio = wordsBefore / totalWords;
      const nearestCap = captions.reduce((best, cap) => {
        const capRatio = cap.startFrame / durationFrames;
        return Math.abs(capRatio - ratio) < Math.abs((best?.startFrame ?? 0) / durationFrames - ratio) ? cap : best;
      }, captions[0]);
      return { startFrame: (nearestCap?.startFrame ?? Math.round(ratio * durationFrames)) + 10, items: c.items };
    });

    const compares = parseCompares(raw.rawText).map(c => {
      const wordsBefore = raw.rawText.slice(0, c.charIdx).split(/\s+/).filter(Boolean).length;
      const ratio = wordsBefore / totalWords;
      const nearestCap = captions.reduce((best, cap) => {
        const capRatio = cap.startFrame / durationFrames;
        return Math.abs(capRatio - ratio) < Math.abs((best?.startFrame ?? 0) / durationFrames - ratio) ? cap : best;
      }, captions[0]);
      return {
        startFrame: (nearestCap?.startFrame ?? Math.round(ratio * durationFrames)) + 10,
        leftLabel: c.leftLabel, leftText: c.leftText,
        rightLabel: c.rightLabel, rightText: c.rightText,
      };
    });

    return {
      type: raw.type,
      label: raw.label,
      keyPhrase: extractKeyPhrase(cleanText),
      captions,
      stats,
      charts,
      callouts,
      compares,
      footageFile: null,
      hasPatternInterrupt: raw.hasPatternInterrupt,
      startFrame,
      durationFrames,
    };
  });
}

// ─── Frame timing calculator ──────────────────────────────────────────────────

function buildSections(rawSections, audioDurationSec) {
  const totalFrames   = Math.round(audioDurationSec * FPS);
  const contentFrames = totalFrames - HOOK_FRAMES - END_SCREEN_FRAMES;

  const wordCounts = rawSections.map(s => clean(s.rawText).split(/\s+/).filter(Boolean).length);
  const totalWords = wordCounts.reduce((a, b) => a + b, 0) || 1;

  let currentFrame = HOOK_FRAMES;
  return rawSections.map((raw, i) => {
    const cleanText  = clean(raw.rawText);
    const share      = wordCounts[i] / totalWords;
    const dur        = Math.max(240, Math.round(contentFrames * share));
    const sectionOffset = i === 0 ? 0 : 90; // leave room for section card

    const captions   = chunkIntoCaption(cleanText, dur - sectionOffset);
    const rawStats   = detectStats(cleanText);
    const stats      = rawStats.map((stat, si) => {
      const refCaption = captions.find(c => c.text.toLowerCase().includes(stat.value.toLowerCase().slice(0, 4)));
      return { ...stat, startFrame: (refCaption?.startFrame ?? si * 300) + 20 };
    });

    const charts = parseCharts(raw.rawText).map(c => ({
      startFrame: markerFrameInSection(c.charIdx, raw.rawText, dur),
      bars: c.bars,
    }));
    const callouts = parseCallouts(raw.rawText).map(c => ({
      startFrame: markerFrameInSection(c.charIdx, raw.rawText, dur),
      items: c.items,
    }));
    const compares = parseCompares(raw.rawText).map(c => ({
      startFrame: markerFrameInSection(c.charIdx, raw.rawText, dur),
      leftLabel: c.leftLabel, leftText: c.leftText,
      rightLabel: c.rightLabel, rightText: c.rightText,
    }));

    const section = {
      type:               raw.type,
      label:              raw.label,
      keyPhrase:          extractKeyPhrase(cleanText),
      captions,
      stats,
      charts,
      callouts,
      compares,
      footageFile:        null, // filled below
      hasPatternInterrupt: raw.hasPatternInterrupt,
      startFrame:         currentFrame,
      durationFrames:     dur,
    };

    currentFrame += dur;
    return section;
  });
}

// ─── Remotion render ─────────────────────────────────────────────────────────

function runRemotion(slug, totalDurationFrames) {
  return new Promise((resolve, reject) => {
    const outputPath = path.join(ROOT, 'data', 'videos', `${slug}.mp4`);
    const propsPath  = path.join(PUBLIC, 'props', `${slug}.json`);

    // Use node directly to avoid bash shim issues on Windows
    const remotionCli = path.join(REMOTION, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    const args = [
      remotionCli, 'render',
      'src/index.ts',
      'FinanceVideo',
      outputPath,
      `--props=${propsPath}`,
      '--log=warn',
      '--timeout=300000',
      '--concurrency=1',
      '--offthreadVideoCacheSizeInBytes=134217728',
    ];

    console.log(`\n🎬 Starting Remotion render (${(totalDurationFrames / FPS / 60).toFixed(1)} min video)...`);
    console.log(`   This will take 5-15 minutes. First run downloads headless Chrome (~130MB).\n`);

    const child = spawn('node', args, { cwd: REMOTION, stdio: 'inherit', shell: false });
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`Remotion exited with code ${code}`));
    });
  });
}

// ─── Main ────────────────────────────────────────────────────────────────────

export async function generateVideo(slug) {
  console.log(`\n🎥 VIDEO-GEN: ${slug}`);

  const scriptPath = path.join(DATA_DIR, 'scripts', `${slug}.md`);
  const audioPathMp3 = path.join(DATA_DIR, 'audio', `${slug}.mp3`);
  const audioPathWav = path.join(DATA_DIR, 'audio', `${slug}.wav`);
  const audioPath = (await fs.pathExists(audioPathMp3)) ? audioPathMp3
    : (await fs.pathExists(audioPathWav)) ? audioPathWav
    : audioPathMp3;
  const audioExt = audioPath.endsWith('.wav') ? 'wav' : 'mp3';

  if (!await fs.pathExists(scriptPath)) throw new Error(`Script not found: ${scriptPath}`);
  if (!await fs.pathExists(audioPath))  throw new Error(`Audio not found — run voiceover.js first`);

  // Read inputs
  const scriptContent = await fs.readFile(scriptPath, 'utf8');
  const seoPath = path.join(DATA_DIR, 'seo', `${slug}.json`);
  const seo     = (await fs.pathExists(seoPath)) ? await fs.readJson(seoPath) : {};
  const title   = seo.winningTitle || slug.replace(/-/g, ' ');
  const channelName = process.env.CHANNEL_NAME || 'The Money Brief';

  // Parse script
  const { title: parsedTitle, rawSections } = parseScript(scriptContent);
  const hookSection    = rawSections.find(s => s.type === 'hook') || rawSections[0];
  const hookText       = clean(hookSection?.rawText || '').slice(0, 220);
  const hookStat       = extractHookStat(hookText);
  const filtered       = rawSections.filter(s => s !== hookSection);
  // If the script has no section headers, rawSections has one block that was
  // also used as the hook — treat the full script as content instead of leaving empty.
  const contentSections = filtered.length > 0 ? filtered : rawSections;

  // Audio duration
  const meta            = await mm.parseFile(audioPath);
  const audioDurationSec = meta.format.duration || 600;
  console.log(`   Audio: ${(audioDurationSec / 60).toFixed(1)} min`);

  // Prefer Whisper-aligned timings when available — captions/sections match voice
  const alignedPath = path.join(DATA_DIR, 'captions', `${slug}-aligned.json`);
  const aligned = (await fs.pathExists(alignedPath)) ? await fs.readJson(alignedPath) : null;

  let sections;
  if (aligned) {
    const hookAligned = aligned.sections.find(s => s.type === 'hook');
    const hookEndSec = hookAligned?.endSec ?? (HOOK_FRAMES / FPS);
    sections = buildSectionsFromAligned(contentSections, aligned, hookEndSec);
    console.log(`   Using Whisper-aligned timings (hook ends ${hookEndSec.toFixed(1)}s)`);
  } else {
    sections = buildSections(contentSections, audioDurationSec);
    console.log(`   ⚠️  No aligned captions found — falling back to proportional timing`);
  }

  const lastSection         = sections[sections.length - 1];
  const totalDurationFrames = Math.max(
    Math.round(audioDurationSec * FPS) + END_SCREEN_FRAMES,
    lastSection.startFrame + lastSection.durationFrames + END_SCREEN_FRAMES,
  );

  console.log(`   Sections: ${sections.length} | Total: ${(totalDurationFrames / FPS / 60).toFixed(1)} min`);

  // AI B-roll: prefer pre-generated Higgsfield clips when available.
  // Run `node scripts/broll-gen.js [slug]` before this script to generate them.

  // Count total AI clips available (broll-gen may have generated more than sections)
  let totalAiClips = 0;
  while (await fs.pathExists(path.join(PUBLIC, 'footage', `${slug}-ai-${totalAiClips}.mp4`))) totalAiClips++;

  // If more AI clips than sections, subdivide content sections to use them all
  if (totalAiClips > sections.length) {
    const contentIdxs = sections.map((s, i) => i).filter(i => sections[i].type !== 'hook');
    const extraClips  = totalAiClips - sections.length;
    // Find the longest content section to subdivide
    let longest = contentIdxs.reduce((a, b) =>
      sections[a].durationFrames > sections[b].durationFrames ? a : b, contentIdxs[0]);

    for (let x = 0; x < extraClips && longest != null; x++) {
      const orig   = sections[longest];
      const half   = Math.floor(orig.durationFrames / 2);
      const second = { ...orig, startFrame: orig.startFrame + half, durationFrames: orig.durationFrames - half, captions: [] };
      orig.durationFrames = half;
      // Split captions between the two halves
      const splitSec = (orig.startFrame + half) / FPS;
      second.captions = orig.captions.filter(c => c.startSec >= splitSec);
      orig.captions   = orig.captions.filter(c => c.startSec < splitSec);
      sections.splice(longest + 1, 0, second);
      // Find new longest content section
      const updatedContent = sections.map((s, i) => i).filter(i => sections[i].type !== 'hook');
      longest = updatedContent.reduce((a, b) =>
        sections[a].durationFrames > sections[b].durationFrames ? a : b, updatedContent[0]);
    }
  }

  let aiCount = 0;
  for (let i = 0; i < sections.length; i++) {
    const clipIdx = i < totalAiClips ? i : (totalAiClips > 0 ? i % totalAiClips : i);
    if (await fs.pathExists(path.join(PUBLIC, 'footage', `${slug}-ai-${clipIdx}.mp4`))) {
      sections[i].footageFile = `footage/${slug}-ai-${clipIdx}.mp4`;
      aiCount++;
    }
  }
  if (aiCount) console.log(`\n🎬 Using ${aiCount} AI B-roll clip(s) (${totalAiClips} unique).`);

  // Pexels fallback for sections that have no AI clip.
  const pexelsEnabled = process.env.PEXELS_API_KEY && process.env.USE_PEXELS_FOOTAGE !== 'false';
  const needsPexels   = sections.some(s => !s.footageFile);
  if (pexelsEnabled && needsPexels) {
    console.log(`\n📸 Fetching Pexels footage for ${sections.filter(s => !s.footageFile).length} section(s)...`);
    for (let i = 0; i < sections.length; i++) {
      if (!sections[i].footageFile) {
        sections[i].footageFile = await fetchPexelsFootage(sections[i].type, slug, i);
      }
    }
  } else if (!aiCount) {
    console.log('\n   ℹ️  Using animated glow backgrounds (no AI clips or Pexels).');
  }

  // Clip diversity check — abort before wasting render time if all sections share one clip
  const uniqueClips = new Set(sections.map(s => s.footageFile).filter(Boolean));
  const contentSecs = sections.filter(s => s.footageFile);
  if (contentSecs.length > 1 && uniqueClips.size === 1) {
    throw new Error(
      `CLIP_DIVERSITY_FAIL: all ${contentSecs.length} sections share the same footage clip ` +
      `(${[...uniqueClips][0]}). Delete the broll manifest and re-run broll-gen.js before rendering.`
    );
  }
  if (uniqueClips.size > 0) {
    console.log(`   ✅ Clip diversity: ${uniqueClips.size} unique clip(s) across ${sections.length} section(s)`);
  }

  // Pick music
  const musicSrc = await pickMusicTrack(slug);
  if (musicSrc) console.log(`   🎵 Music: ${musicSrc}`);
  else console.log('   ℹ️  No music found in remotion/public/music/ — add an .mp3 for background audio.');

  // Copy voiceover to remotion/public/
  await fs.ensureDir(path.join(PUBLIC, 'audio'));
  await fs.copy(audioPath, path.join(PUBLIC, 'audio', `${slug}.${audioExt}`), { overwrite: true });

  // Write props
  await fs.ensureDir(path.join(PUBLIC, 'props'));
  const hookDurationFrames = aligned
    ? Math.max(HOOK_FRAMES, Math.round((aligned.sections.find(s => s.type === 'hook')?.endSec ?? HOOK_FRAMES / FPS) * FPS))
    : HOOK_FRAMES;
  const props = {
    slug, title, hook: hookText, hookStat,
    sections, audioSrc: `audio/${slug}.${audioExt}`,
    musicSrc: musicSrc || null,
    totalDurationFrames, channelName,
    hookDurationFrames,
    nextVideoTitle: seo.suggestedNextVideo || null,
  };
  await fs.writeJson(path.join(PUBLIC, 'props', `${slug}.json`), props, { spaces: 2 });

  // Render
  await fs.ensureDir(path.join(DATA_DIR, 'videos'));
  await runRemotion(slug, totalDurationFrames);

  // Verify
  const outputPath = path.join(DATA_DIR, 'videos', `${slug}.mp4`);
  if (!await fs.pathExists(outputPath)) throw new Error('Render completed but output file not found');
  const stat   = await fs.stat(outputPath);
  const sizeMB = (stat.size / 1024 / 1024).toFixed(1);
  console.log(`\n✅ Video ready: data/videos/${slug}.mp4 (${sizeMB}MB)`);
  return outputPath;
}

// CLI entry
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/video-gen.js');
if (isMain) {
  const slug = process.argv[2];
  if (!slug) { console.error('Usage: node scripts/video-gen.js [slug]'); process.exit(1); }
  generateVideo(slug).catch(err => { console.error('❌', err.message); process.exit(1); });
}
