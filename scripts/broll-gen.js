/**
 * broll-gen.js
 * Generates AI B-roll clips via Higgsfield MCP (no API key needed).
 * Auth is handled by the Claude Code MCP server automatically.
 *
 * Run: node scripts/broll-gen.js [slug]
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.join(__dirname, '..');
const DATA_DIR  = path.join(ROOT, 'data');
const PUBLIC    = path.join(ROOT, 'remotion', 'public');
const FOOTAGE   = path.join(PUBLIC, 'footage');

const DEFAULT_MODEL  = process.env.HIGGSFIELD_MODEL || 'cinematic_studio_3_0';
const CLAUDE_BIN     = 'C:\\Users\\eshaa\\.local\\bin\\claude.exe';
const MCP_TIMEOUT_MS = 300_000; // 5 min max per clip

// Research-backed standard suffix — prevents AI slop aesthetic
const STANDARD_SUFFIX = 'cinematic lighting, muted warm tones, slow subtle pan, 35mm lens, high realism, no text overlays, no subtitles';

// Default prompts by section type — used when no [VISUAL:] marker is found
const TYPE_PROMPTS = {
  hook:     'London Underground commuters rushing through turnstile at rush hour, single figure pausing to check phone, motion blur',
  stakes:   'Household bills spread across a UK kitchen table, hands sorting through envelopes, soft morning window light',
  problem:  'Empty office desk late at night, pile of documents, single desk lamp, clock showing late hour',
  solution: 'Person at kitchen table with open laptop and handwritten notebook, calm morning light, organised papers',
  proof:    'Laptop screen showing a rising financial graph, hand pointing at positive trend, warm desk lamp glow',
  cta:      'Person closing laptop and looking out window at a calm residential UK street, soft morning sunlight',
};

// Transforms that make UI / text-overlay VISUAL markers into filmable descriptions
const SCREEN_SUBS = [
  [/screenshot mockup of ([^,\]]+)/gi,       'person browsing $1 on a laptop, over-shoulder angle'],
  [/screenshot of ([^,\]]+)/gi,               'person browsing $1 on a laptop, over-shoulder angle'],
  [/bold text[^\]"]+/gi,                      'clean desk with notepad and pen'],
  [/timeline (?:animation|graphic)[^\]"]+/gi, 'timeline drawn on paper, slow zoom in'],
  [/numbered list appearing[^\]"]+/gi,        'organised checklist on a clean desk'],
  [/side-by-side comparison[^\]"]+/gi,        'two documents laid side by side on a desk'],
  [/savings calculation building on screen/gi,'calculator and notebook showing growing figures, hand writing'],
  [/calendar (?:graphic|with)[^\]"]+/gi,      'desk calendar with an important date circled in red ink'],
  [/end screen[^\]"]+/gi,                     'person smiling and looking towards window'],
];

function visualToPrompt(desc) {
  let p = desc.trim();
  for (const [re, sub] of SCREEN_SUBS) p = p.replace(re, sub);
  p = p.replace(/[→←↑↓]/g, ',').replace(/[""]/g, '').replace(/—|–/g, ',').replace(/\s{2,}/g, ' ').trim();
  p = p
    .replace(/childcarechoices\.gov\.uk/gi,  'UK government website')
    .replace(/hmrc\.gov\.uk/gi,              'UK tax authority website')
    .replace(/gov\.uk/gi,                    'UK government website')
    .replace(/trading212/gi,                 'UK investment platform')
    .replace(/vanguard/gi,                   'UK investment platform');
  return `${p}, ${STANDARD_SUFFIX}`;
}

function parseScriptSections(content) {
  const VISUAL_RE = /\[VISUAL:\s*([^\]]+)\]/gi;
  const lines     = content.split('\n');
  const sections  = [];
  let current     = null;
  let buf         = [];

  const TYPE_MAP = {
    HOOK: 'hook', STAKES: 'stakes', PROBLEM: 'problem',
    SOLUTION: 'solution', PROOF: 'proof', CTA: 'cta',
  };

  function flush() {
    if (!current) return;
    const text = buf.join('\n');
    current.visuals = [];
    let m;
    VISUAL_RE.lastIndex = 0;
    while ((m = VISUAL_RE.exec(text)) !== null) current.visuals.push(m[1]);
    sections.push(current);
  }

  for (const line of lines) {
    const h = line.match(/^\*{0,2}\[(\d+:\d+)[–\-]+(\d+:\d+)\]\s*([A-Z][A-Z\s&]*?)\*{0,2}(?:\s*—|\s*$)/);
    if (h) { flush(); current = { type: TYPE_MAP[h[3].trim()] || 'solution', label: h[3].trim() }; buf = []; }
    else buf.push(line);
  }
  flush();

  if (!sections.length) {
    // No section headers — extract all [VISUAL:] markers as individual clip slots (max 6)
    const allVisuals = [];
    const vRe = /\[VISUAL:\s*([^\]]+)\]/gi;
    let m;
    while ((m = vRe.exec(content)) !== null) allVisuals.push(m[1]);

    if (allVisuals.length) {
      for (let i = 0; i < Math.min(allVisuals.length, 6); i++) {
        sections.push({ type: 'solution', label: `CLIP_${i}`, visuals: [allVisuals[i]] });
      }
    } else {
      // No headers AND no visuals — generate 5 clips using varied TYPE_PROMPTS so the
      // video background changes every ~2 minutes instead of looping one clip forever.
      const typeOrder = ['stakes', 'problem', 'solution', 'proof', 'cta'];
      for (let i = 0; i < 5; i++) {
        sections.push({ type: typeOrder[i], label: `CLIP_${i}`, visuals: [] });
      }
    }
  }
  return sections;
}

// Calls claude CLI subprocess with MCP access to generate one Higgsfield video clip.
// Returns the download URL on success, throws on failure.
async function generateViaMCP(prompt) {
  const instruction = [
    `Call mcp__higgsfield__generate_video with these params:`,
    `  model: ${DEFAULT_MODEL}`,
    `  prompt: ${JSON.stringify(prompt)}`,
    `  aspect_ratio: 16:9`,
    ``,
    `Get the job ID from the response.`,
    `Then call mcp__higgsfield__job_status with that job ID and sync:true.`,
    `Keep calling job_status (with sync:true each time) until status is "completed" or "failed".`,
    `When completed, find the video download URL in the result.`,
    ``,
    `Output ONLY one of these two lines and absolutely nothing else:`,
    `URL: <the_video_download_url>`,
    `ERROR: <reason>`,
  ].join('\n');

  return new Promise((resolve, reject) => {
    execFile(
      CLAUDE_BIN,
      [
        '-p', instruction,
        '--allowedTools', 'mcp__higgsfield__generate_video,mcp__higgsfield__job_status',
        '--output-format', 'text',
      ],
      { timeout: MCP_TIMEOUT_MS },
      (err, stdout) => {
        if (err) return reject(new Error(`claude subprocess: ${err.message}`));
        const urlMatch = stdout.match(/^URL:\s*(https?:\/\/\S+)/m);
        if (urlMatch) return resolve(urlMatch[1]);
        const errMatch = stdout.match(/^ERROR:\s*(.+)/m);
        reject(new Error(errMatch ? errMatch[1].trim() : `Unexpected output: ${stdout.slice(0, 300)}`));
      }
    );
  });
}

function ffmpegDownsample(src, dest) {
  return new Promise(resolve => {
    const bin  = process.env.FFMPEG_PATH || 'C:\\Users\\eshaa\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1-full_build\\bin\\ffmpeg.exe';
    const args = [
      '-y', '-i', src,
      '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2',
      '-r', '30', '-g', '30', '-preset', 'fast', '-crf', '23', '-an',
      dest,
    ];
    execFile(bin, args, { windowsHide: true }, err => resolve(!err));
  });
}

export async function generateBroll(slug) {
  console.log(`\n🎬 BROLL-GEN: ${slug}`);

  const scriptPath = path.join(DATA_DIR, 'scripts', `${slug}.md`);
  if (!await fs.pathExists(scriptPath)) throw new Error(`Script not found: ${scriptPath}`);

  const sections = parseScriptSections(await fs.readFile(scriptPath, 'utf8'));
  await fs.ensureDir(FOOTAGE);
  await fs.ensureDir(path.join(DATA_DIR, 'broll'));

  const clips = [];

  for (let i = 0; i < sections.length; i++) {
    const sec  = sections[i];
    const dest = path.join(FOOTAGE, `${slug}-ai-${i}.mp4`);
    const rel  = `footage/${slug}-ai-${i}.mp4`;

    if (await fs.pathExists(dest)) {
      console.log(`   [${i}] ${sec.label}: cached ✓`);
      clips.push(rel);
      continue;
    }

    const visualDesc = sec.visuals[0] || '';
    const prompt     = visualDesc
      ? visualToPrompt(visualDesc)
      : `${TYPE_PROMPTS[sec.type] || TYPE_PROMPTS.solution}, ${STANDARD_SUFFIX}`;

    console.log(`\n   [${i}] ${sec.label}`);
    console.log(`   Prompt: "${prompt.slice(0, 110)}..."`);

    try {
      console.log('   Calling Higgsfield via MCP...');
      const videoUrl = await generateViaMCP(prompt);
      console.log('   ✓ Got URL');

      const rawDest = dest.replace('.mp4', '-raw.mp4');
      const dlRes   = await fetch(videoUrl);
      if (!dlRes.ok) throw new Error(`Download ${dlRes.status}`);
      await fs.writeFile(rawDest, Buffer.from(await dlRes.arrayBuffer()));

      const ok = await ffmpegDownsample(rawDest, dest);
      await fs.remove(rawDest).catch(() => {});
      console.log(ok ? `   ✓ Saved footage/${slug}-ai-${i}.mp4` : `   ⚠️  ffmpeg failed — raw clip kept`);
      if (!ok) await fs.move(rawDest, dest, { overwrite: true }).catch(() => {});
      clips.push(rel);
    } catch (err) {
      console.warn(`   ⚠️  Section ${i} (${sec.label}) failed: ${err.message} — video-gen will use Pexels`);
      clips.push(null);
    }
  }

  await fs.writeJson(
    path.join(DATA_DIR, 'broll', `${slug}-manifest.json`),
    { slug, generatedAt: new Date().toISOString(), clips },
    { spaces: 2 }
  );

  const ok = clips.filter(Boolean).length;
  console.log(`\n✅ BROLL-GEN done: ${ok}/${clips.length} clips generated`);
  return clips;
}

// CLI entry
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/broll-gen.js');
if (isMain) {
  const slug = process.argv[2];
  if (!slug) { console.error('Usage: node scripts/broll-gen.js [slug]'); process.exit(1); }
  generateBroll(slug).catch(err => { console.error('❌', err.message); process.exit(1); });
}
