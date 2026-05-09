/**
 * align-captions.js
 * Runs Whisper on the generated voiceover to get word-level timestamps,
 * then maps them back onto the script's section structure so captions,
 * section boundaries, and chapter timestamps all match what the voice
 * actually says.
 *
 * Pipeline:
 *   1. Run scripts/whisper_align.py on data/audio/<slug>.mp3
 *      → raw word stream with start/end seconds
 *   2. Read data/scripts/<slug>.md and rebuild the cleaned TTS text per section
 *   3. Fuzzy-match each section's opening words to the Whisper word stream
 *      to find section boundaries in real audio time
 *   4. Chunk the word stream into 6–8-word caption cards with real timings
 *   5. Emit data/captions/<slug>-aligned.json
 *
 * Output shape:
 *   {
 *     duration: 654.12,
 *     words: [{ word, start, end }],
 *     sections: [{ type, label, startSec, endSec, wordStart, wordEnd }],
 *     captions: [{ text, startSec, endSec, wordStart, wordEnd }],
 *     chapters: [{ title, startSec }]
 *   }
 *
 * Run: node scripts/align-captions.js <slug>
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { cleanScriptForVoiceover } from './voiceover.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

const CAPTION_MIN_SEC = 1.0;
const CAPTION_MAX_SEC = 6.0;
const CAPTION_WORDS_SPLIT = 14; // split sentences longer than this at a clause boundary

const SECTION_HEADER_RE = /^\*{0,2}\[(\d+:\d+)[–\-]+(\d+:\d+)\]\s*([A-Z][A-Z\s&]*?)\*{0,2}(?:\s*—|\s*$)/;

const TYPE_MAP = {
  HOOK: 'hook',
  STAKES: 'stakes',
  PROBLEM: 'problem',
  SOLUTION: 'solution',
  PROOF: 'proof',
  CTA: 'cta',
};

// ─── Whisper runner ──────────────────────────────────────────────────────────

function runWhisper(audioPath, outputJsonPath, model = 'tiny.en') {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'whisper_align.py');
    const args = [script, '--audio', audioPath, '--output', outputJsonPath, '--model', model];

    console.log(`   Running Whisper (model: ${model})...`);
    const child = spawn('python', args, { stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });

    child.on('close', code => {
      if (code !== 0) {
        reject(new Error(`whisper_align.py failed (exit ${code}): ${stderr || stdout}`));
        return;
      }
      resolve(stdout);
    });
  });
}

// ─── Script section parser (mirrors video-gen.js) ────────────────────────────

function parseScriptSections(content) {
  const sections = [];
  const lines = content.split('\n');
  let current = null;
  let buf = [];

  for (const line of lines) {
    const m = line.match(SECTION_HEADER_RE);
    if (m) {
      if (current) {
        current.rawText = buf.join('\n');
        sections.push(current);
      }
      const label = m[3].trim();
      current = { type: TYPE_MAP[label] || 'solution', label, rawText: '' };
      buf = [];
    } else if (current) {
      buf.push(line);
    }
  }
  if (current) {
    current.rawText = buf.join('\n');
    sections.push(current);
  }

  // Fallback — whole script as one section
  if (!sections.length) {
    sections.push({ type: 'solution', label: 'MAIN', rawText: content });
  }

  return sections;
}

// ─── Text normalisation for matching ────────────────────────────────────────

function normaliseWord(w) {
  return (w || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function tokensFromText(text) {
  return text.split(/\s+/).map(normaliseWord).filter(Boolean);
}

// ─── Section boundary alignment ─────────────────────────────────────────────
/**
 * For each section, find the word index in the Whisper stream where its
 * cleaned text begins. Uses a sliding window of the first N tokens of the
 * section as a fingerprint and finds the best match after the previous
 * section's start.
 */
function findSectionStarts(sectionsText, whisperTokens) {
  const starts = [];
  let searchFrom = 0;

  for (let i = 0; i < sectionsText.length; i++) {
    const sectionTokens = tokensFromText(sectionsText[i]);
    if (!sectionTokens.length) {
      starts.push(i === 0 ? 0 : starts[i - 1]);
      continue;
    }

    // Use up to 8 tokens from the section opening as a fingerprint
    const fingerprint = sectionTokens.slice(0, 8);
    const { idx, score } = bestWindowMatch(whisperTokens, fingerprint, searchFrom);

    if (i === 0) {
      starts.push(Math.max(0, idx));
    } else if (idx >= 0 && score >= Math.max(2, Math.ceil(fingerprint.length * 0.4))) {
      starts.push(idx);
      searchFrom = idx + 1;
    } else {
      // Fallback: distribute remaining words proportionally to section text length
      const remaining = sectionsText.length - i;
      const wordsLeft = whisperTokens.length - searchFrom;
      const est = searchFrom + Math.round(wordsLeft / remaining);
      starts.push(est);
      searchFrom = est + 1;
    }
  }

  return starts;
}

/**
 * Slide `fingerprint` across `haystack` starting at `from`. Returns the
 * index + match score (number of matching tokens in order, allowing up to 2
 * skips). Prefers earlier matches on tie.
 */
function bestWindowMatch(haystack, fingerprint, from) {
  let best = { idx: -1, score: 0 };
  const windowSize = fingerprint.length + 4; // allow small drift

  for (let i = from; i <= haystack.length - fingerprint.length; i++) {
    let score = 0;
    let hp = 0;
    for (let k = 0; k < windowSize && (i + k) < haystack.length && hp < fingerprint.length; k++) {
      if (haystack[i + k] === fingerprint[hp]) {
        score++;
        hp++;
      }
    }
    if (score > best.score) {
      best = { idx: i, score };
      if (score === fingerprint.length) break; // perfect hit
    }
  }
  return best;
}

// ─── Caption chunker ────────────────────────────────────────────────────────
// Groups words into full sentences. Sentences longer than CAPTION_WORDS_SPLIT
// are split at the nearest clause boundary (comma, "and", "but", "so", "which").
// Very short orphan groups (< 3 words) are merged into the previous caption.

function buildCaptions(words) {
  const caps = [];
  if (!words.length) return caps;

  // Step 1: split into sentences at .  !  ?
  const sentences = [];
  let buf = [];
  for (const w of words) {
    buf.push(w);
    if (/[.!?]['"]?$/.test(w.word.trim())) {
      sentences.push(buf);
      buf = [];
    }
  }
  if (buf.length) sentences.push(buf); // trailing words with no terminal punctuation

  // Step 2: split long sentences at clause boundaries
  const CLAUSE_RE = /^(,|and|but|so|yet|or|which|who|that|because|although|however|then|while|when|where)$/i;
  const chunks = [];
  for (const sent of sentences) {
    if (sent.length <= CAPTION_WORDS_SPLIT) {
      chunks.push(sent);
      continue;
    }
    // Find best split point around the midpoint
    const mid = Math.floor(sent.length / 2);
    let splitAt = -1;
    for (let radius = 0; radius < mid; radius++) {
      if (CLAUSE_RE.test(sent[mid + radius]?.word)) { splitAt = mid + radius; break; }
      if (CLAUSE_RE.test(sent[mid - radius]?.word)) { splitAt = mid - radius; break; }
    }
    if (splitAt > 2 && splitAt < sent.length - 2) {
      chunks.push(sent.slice(0, splitAt));
      chunks.push(sent.slice(splitAt));
    } else {
      // No good clause boundary — split at midpoint
      chunks.push(sent.slice(0, mid));
      chunks.push(sent.slice(mid));
    }
  }

  // Step 3: merge orphan chunks (< 3 words) into previous
  const merged = [];
  for (const chunk of chunks) {
    if (chunk.length < 3 && merged.length) {
      merged[merged.length - 1] = merged[merged.length - 1].concat(chunk);
    } else {
      merged.push(chunk);
    }
  }

  // Step 4: build caption objects with real timestamps
  let wordIdx = 0;
  for (const chunk of merged) {
    if (!chunk.length) continue;
    const text = chunk.map(w => w.word).join(' ').replace(/\s+([,.!?;:])/g, '$1').trim();
    const startSec = chunk[0].start;
    let endSec = chunk[chunk.length - 1].end;
    if (endSec - startSec < CAPTION_MIN_SEC) endSec = startSec + CAPTION_MIN_SEC;
    if (endSec - startSec > CAPTION_MAX_SEC) endSec = startSec + CAPTION_MAX_SEC;
    caps.push({
      text,
      startSec: +startSec.toFixed(3),
      endSec: +endSec.toFixed(3),
      wordStart: wordIdx,
      wordEnd: wordIdx + chunk.length - 1,
    });
    wordIdx += chunk.length;
  }

  return caps;
}

// ─── Chapter titles ─────────────────────────────────────────────────────────

const CHAPTER_TITLES = {
  hook: 'Intro',
  stakes: 'Why this matters',
  problem: 'The problem',
  solution: 'What to do',
  proof: 'Proof it works',
  cta: 'Your next step',
};

function secondsToTimestamp(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

// ─── Main ──────────────────────────────────────────────────────────────────

export async function alignCaptions(slug, { model = 'tiny.en' } = {}) {
  const audioPathWav = path.join(DATA_DIR, 'audio', `${slug}.wav`);
  const audioPathMp3 = path.join(DATA_DIR, 'audio', `${slug}.mp3`);
  const audioPath = (await fs.pathExists(audioPathWav)) ? audioPathWav
    : (await fs.pathExists(audioPathMp3)) ? audioPathMp3
    : audioPathWav;
  if (!await fs.pathExists(audioPath)) {
    throw new Error(`Audio not found: ${audioPathWav}. Run voiceover.js first.`);
  }

  const scriptPath = path.join(DATA_DIR, 'scripts', `${slug}.md`);
  if (!await fs.pathExists(scriptPath)) {
    throw new Error(`Script not found: ${scriptPath}`);
  }

  const captionsDir = path.join(DATA_DIR, 'captions');
  await fs.ensureDir(captionsDir);

  const wordsJsonPath = path.join(captionsDir, `${slug}-words.json`);
  const alignedPath = path.join(captionsDir, `${slug}-aligned.json`);

  console.log(`\n🎧 ALIGN-CAPTIONS: ${slug}`);

  // 1. Whisper
  await runWhisper(audioPath, wordsJsonPath, model);
  const whisper = await fs.readJson(wordsJsonPath);
  const words = whisper.words || [];
  if (!words.length) throw new Error('Whisper returned no words.');

  console.log(`   Transcribed ${words.length} words over ${(whisper.duration / 60).toFixed(1)} min`);

  // 2. Parse script sections and rebuild cleaned per-section text
  const scriptRaw = await fs.readFile(scriptPath, 'utf8');
  const rawSections = parseScriptSections(scriptRaw);

  const sectionCleanTexts = rawSections.map(s => cleanScriptForVoiceover(s.rawText));
  const whisperTokens = words.map(w => normaliseWord(w.word));

  // 3. Find section word-index boundaries
  const starts = findSectionStarts(sectionCleanTexts, whisperTokens);
  starts.sort((a, b) => a - b); // monotonic

  const sections = rawSections.map((raw, i) => {
    const wordStart = starts[i] ?? 0;
    const wordEnd = (i + 1 < starts.length ? starts[i + 1] : words.length) - 1;
    const safeEnd = Math.max(wordStart, Math.min(wordEnd, words.length - 1));
    const startSec = words[wordStart]?.start ?? 0;
    const endSec = words[safeEnd]?.end ?? whisper.duration;
    return {
      type: raw.type,
      label: raw.label,
      wordStart,
      wordEnd: safeEnd,
      startSec: +startSec.toFixed(3),
      endSec: +endSec.toFixed(3),
    };
  });

  console.log(`   Sections aligned:`);
  for (const s of sections) {
    console.log(`     ${secondsToTimestamp(s.startSec)} — ${s.label} (${s.type})`);
  }

  // 4. Caption chunks
  const captions = buildCaptions(words);
  console.log(`   Captions: ${captions.length} cards`);

  // 5. Chapters (skip duplicate types and tiny openers)
  const chapters = [];
  const seen = new Set();
  for (const s of sections) {
    if (seen.has(s.type)) continue;
    seen.add(s.type);
    if (s.startSec < 2 && chapters.length === 0) {
      chapters.push({ title: CHAPTER_TITLES[s.type] || s.label, startSec: 0 });
    } else {
      chapters.push({ title: CHAPTER_TITLES[s.type] || s.label, startSec: +s.startSec.toFixed(1) });
    }
  }
  // YouTube requires the first chapter at 0:00
  if (chapters.length && chapters[0].startSec !== 0) {
    chapters.unshift({ title: 'Intro', startSec: 0 });
  }

  const payload = {
    slug,
    duration: whisper.duration,
    words,
    sections,
    captions,
    chapters,
  };

  await fs.writeJson(alignedPath, payload, { spaces: 2 });
  console.log(`\n✅ Aligned: ${alignedPath}`);
  return payload;
}

// CLI entry
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/align-captions.js');
if (isMain) {
  const slug = process.argv[2];
  if (!slug) { console.error('Usage: node scripts/align-captions.js [slug]'); process.exit(1); }
  const modelArg = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : undefined;
  alignCaptions(slug, modelArg ? { model: modelArg } : {})
    .catch(err => { console.error('❌', err.message); process.exit(1); });
}
