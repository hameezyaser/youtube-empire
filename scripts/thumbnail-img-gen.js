/**
 * thumbnail-img-gen.js
 * Turns thumbnail-gen.js JSON briefs into actual JPG images.
 *
 * Process per variant (A/B/C):
 *   1. Higgsfield Nano Banana Pro (unlimited on Ultimate plan) generates focal image
 *   2. Sharp composites: AI image → SVG text overlay (top-left, Impact font)
 *   3. Saves [slug]-A.jpg, [slug]-B.jpg, [slug]-C.jpg
 *
 * Fallback: Pollinations.ai (Flux, free) if Higgsfield fails. Solid colour if both fail.
 * Run: node scripts/thumbnail-img-gen.js [slug]
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import sharp from 'sharp';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.join(__dirname, '..');
const DATA_DIR  = path.join(ROOT, 'data');

const WIDTH  = 1280;
const HEIGHT = 720;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Cap at 4 words but never split a number (e.g. "£19,000" stays intact)
function trimHeadline(headline) {
  return headline.trim().split(/\s+/).slice(0, 4).join(' ');
}

// ─── Higgsfield via MCP (same pattern as broll-gen.js) ───────────────────────

const CLAUDE_BIN     = 'C:\\Users\\eshaa\\.local\\bin\\claude.exe';
const MCP_TIMEOUT_MS = 180_000; // 3 min for image gen
const FFMPEG_BIN     = process.env.FFMPEG_PATH || 'C:\\Users\\eshaa\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1-full_build\\bin\\ffmpeg.exe';

// Calls claude CLI subprocess with MCP access to generate a Higgsfield image.
// Tries mcp__higgsfield__generate_image first; if not available falls back to
// generate_video + ffmpeg frame extract.
async function generateViaMCP(prompt) {
  const instruction = [
    `You must generate a photorealistic image for a YouTube thumbnail using Higgsfield via MCP.`,
    ``,
    `Image prompt: ${JSON.stringify(prompt)}`,
    `Aspect ratio: 16:9`,
    ``,
    `Steps:`,
    `1. Try calling mcp__higgsfield__generate_image if it exists`,
    `2. If only video tools are available, call mcp__higgsfield__generate_video with:`,
    `   - model: nano_banana_pro (or best available image-quality model)`,
    `   - prompt: the prompt above`,
    `   - aspect_ratio: 16:9`,
    `   Then call mcp__higgsfield__job_status with sync:true until status is "completed"`,
    `3. Find the download URL in the result`,
    ``,
    `Output ONLY one of these two lines and nothing else:`,
    `URL: <download_url>`,
    `ERROR: <reason>`,
  ].join('\n');

  return new Promise((resolve, reject) => {
    execFile(
      CLAUDE_BIN,
      [
        '-p', instruction,
        '--allowedTools', 'mcp__higgsfield__generate_image,mcp__higgsfield__generate_video,mcp__higgsfield__job_status',
        '--output-format', 'text',
      ],
      { timeout: MCP_TIMEOUT_MS },
      (err, stdout) => {
        if (err) return reject(new Error(`claude subprocess: ${err.message}`));
        const urlMatch = stdout.match(/^URL:\s*(https?:\/\/\S+)/m);
        if (urlMatch) return resolve(urlMatch[1]);
        const errMatch = stdout.match(/^ERROR:\s*(.+)/m);
        reject(new Error(errMatch ? errMatch[1].trim() : `No URL in output: ${stdout.slice(0, 200)}`));
      }
    );
  });
}

// If the URL is a video, extract the first frame as a JPG using ffmpeg.
async function extractFrameIfVideo(url, destJpg) {
  const isVideo = /\.(mp4|mov|webm)/i.test(url.split('?')[0]);
  if (!isVideo) return false;
  return new Promise(resolve => {
    execFile(FFMPEG_BIN, ['-y', '-i', url, '-vframes', '1', '-f', 'image2', destJpg],
      { windowsHide: true }, err => resolve(!err));
  });
}

// ─── AI image generation ─────────────────────────────────────────────────────
// Primary: Higgsfield Nano Banana Pro (unlimited on Ultimate plan, 2K quality)
// Fallback: Pollinations.ai (free, Flux model)

async function generateAIImage(brief, slug, variant) {
  const cacheDir  = path.join(DATA_DIR, 'thumbnails', 'cache');
  await fs.ensureDir(cacheDir);
  const cachePath = path.join(cacheDir, `${slug}-${variant}-ai.jpg`);

  if (await fs.pathExists(cachePath)) {
    console.log(`   AI image cached: variant ${variant}`);
    return cachePath;
  }

  // Saturation isolation: desaturated bg + aggressively saturated/sharp subject
  const prompt = `${brief.focalImage}. ${brief.canvaPrompt}. UK personal finance. Background heavily desaturated and blurred, primary subject aggressively saturated and sharply focused. Cinematic lighting, muted warm tones, 35mm lens, high realism, no human faces, no text overlays.`;

  // Option 1 — Higgsfield via MCP (same auth as broll-gen.js)
  try {
    console.log(`   Generating via Higgsfield MCP — variant ${variant}...`);
    const mediaUrl = await generateViaMCP(prompt);
    // If Higgsfield returned a video, extract the first frame
    const wasVideo = await extractFrameIfVideo(mediaUrl, cachePath);
    if (!wasVideo) {
      const dlRes = await fetch(mediaUrl);
      if (!dlRes.ok) throw new Error(`Download ${dlRes.status}`);
      await fs.writeFile(cachePath, Buffer.from(await dlRes.arrayBuffer()));
    }
    console.log(`   Higgsfield ✓`);
    return cachePath;
  } catch (err) {
    console.warn(`   Higgsfield failed (${err.message}) — falling back to Pollinations`);
  }

  // Option 2 — Pollinations.ai (free fallback)
  try {
    console.log(`   Generating via Pollinations (Flux) — variant ${variant}...`);
    const encoded = encodeURIComponent(prompt);
    const url = `https://image.pollinations.ai/prompt/${encoded}?width=1280&height=720&model=flux&nologo=true&nofeed=true&seed=${Date.now()}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'TheMoneybriefChannel/1.0' } });
    if (!res.ok) throw new Error(`Pollinations ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(cachePath, buffer);
    console.log(`   Pollinations ✓`);
    return cachePath;
  } catch (err) {
    console.warn(`   Pollinations failed (${err.message}) — using solid background`);
    return null;
  }
}

// ─── Sharp layers ─────────────────────────────────────────────────────────────

async function buildSolidBackground(hex) {
  const { r, g, b } = hexToRgb(hex);
  return sharp({
    create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r, g, b } },
  }).jpeg().toBuffer();
}

async function buildColourOverlay(hex, alpha = 70) {
  const { r, g, b } = hexToRgb(hex);
  return sharp({
    create: { width: WIDTH, height: HEIGHT, channels: 4, background: { r, g, b, alpha } },
  }).png().toBuffer();
}

function buildSvgOverlay(headline, subtext, textColour) {
  const trimmed  = trimHeadline(headline);
  const fontSize = trimmed.length > 12 ? 82 : 96;

  const subtextEl = subtext
    ? `<text x="60" y="480" font-family="Impact, Arial Black, sans-serif"
         font-size="44" fill="${textColour}" text-anchor="start"
         filter="url(#shadow)">${escapeXml(subtext)}</text>`
    : '';

  return Buffer.from(`<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
      <feDropShadow dx="3" dy="3" stdDeviation="5" flood-color="#000000" flood-opacity="0.8"/>
    </filter>
  </defs>
  <text x="60" y="200" font-family="Impact, Arial Black, sans-serif"
    font-size="${fontSize}" font-weight="bold" fill="${textColour}"
    text-anchor="start" filter="url(#shadow)">${escapeXml(trimmed)}</text>
  ${subtextEl}
</svg>`);
}

// ─── Composite one variant ────────────────────────────────────────────────────

async function compositeVariant(brief, slug, aiImagePath) {
  const variant = brief.variant;
  const outPath = path.join(DATA_DIR, 'thumbnails', `${slug}-${variant}.jpg`);

  if (await fs.pathExists(outPath)) {
    console.log(`   Exists: ${slug}-${variant}.jpg`);
    return outPath;
  }

  const svgBuffer = buildSvgOverlay(brief.headline, brief.subtext || null, brief.textColour);

  if (aiImagePath) {
    // Resize AI image to 1280×720, then composite SVG text directly on top
    // No colour overlay — the SVG text has drop-shadow for readability
    await sharp(aiImagePath)
      .resize(WIDTH, HEIGHT, { fit: 'cover', position: 'centre' })
      .composite([{ input: svgBuffer, blend: 'over' }])
      .jpeg({ quality: 92 })
      .toFile(outPath);
  } else {
    // No AI image — solid background + text
    const baseBuffer = await buildSolidBackground(brief.backgroundColour);
    await sharp(baseBuffer)
      .composite([{ input: svgBuffer, blend: 'over' }])
      .jpeg({ quality: 92 })
      .toFile(outPath);
  }

  console.log(`   Generated: ${slug}-${variant}.jpg`);
  return outPath;
}

// ─── Claude Vision QA ─────────────────────────────────────────────────────────

const QA_PASS_THRESHOLD = 6; // out of 10 — below this, flag for human review

async function qualityCheckThumbnail(imagePath, brief, videoTitle) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const imageData = await fs.readFile(imagePath);
  const b64 = imageData.toString('base64');

  const prompt = `You are a YouTube thumbnail CTR expert specialising in UK personal finance channels. Analyse this thumbnail and score it based on proven 2026 research.

VIDEO TITLE: "${videoTitle}"
THUMBNAIL HEADLINE: "${brief.headline}"
EMOTIONAL TRIGGER: "${brief.emotionalTrigger}"
PSYCHOLOGICAL APPEAL: "${brief.psychologicalAppeal}"

Score each criterion 1-10, then give an overall CTR prediction 1-10.

SCORING CRITERIA (based on 2026 research):

1. TEXT_PLACEMENT (1-10): Is the headline in the top-left or centre-left? (F-pattern scanning — 87% of top thumbnails use this. Bottom-right is covered by the timestamp. Centre is acceptable. Top-right or bottom-left = low score.)

2. WORD_COUNT (1-10): 1-3 words = 10. 4 words = 8. 5 words = 5. 6+ = 2. Cognitive overload kills CTR.

3. CONTRAST (1-10): Can you read the headline instantly? High contrast (white on dark, yellow on black) = 10. Soft or similar colours = low.

4. MOBILE_READABILITY (1-10): Imagine this at 120px wide on a phone. Can you still read the headline? Is the focal image still recognisable?

5. SPECIFICITY (1-10): Is there a number, £ amount, or specific data point visible? Numbers dramatically lift CTR. No number = 5 max.

6. ELEMENT_COUNT (1-10): Count distinct visual elements. 1-2 = 10. 3 = 8. 4+ = 4. More than 3 elements drops CTR by 23%.

7. CURIOSITY_GAP (1-10): Does the thumbnail raise a question that the video title answers (or vice versa)? They should NOT use the same words. Strong tension between the two = 10.

8. FINANCE_NICHE_FIT (1-10): Does this look like a serious UK personal finance video? Trust signals, professional feel, financial imagery. Looks generic or off-niche = low.

9. EMOTIONAL_HOOK (1-10): Does the image/colour/text create an immediate emotional reaction — urgency, greed, curiosity, relief? Neutral or flat = low.

10. ORIGINALITY (1-10): Does this look like a unique thumbnail or a generic AI-generated stock-photo template? Distinctive = 10. Looks like every other finance channel = 5.

Respond with ONLY valid JSON, no markdown:
{
  "scores": {
    "text_placement": 0,
    "word_count": 0,
    "contrast": 0,
    "mobile_readability": 0,
    "specificity": 0,
    "element_count": 0,
    "curiosity_gap": 0,
    "finance_niche_fit": 0,
    "emotional_hook": 0,
    "originality": 0
  },
  "overall_ctr_prediction": 0,
  "verdict": "STRONG | ACCEPTABLE | NEEDS_WORK",
  "top_issue": "The single most important thing to fix (one sentence)",
  "top_strength": "The single strongest element (one sentence)"
}`;

  try {
    const msg = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 600,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } },
          { type: 'text', text: prompt },
        ],
      }],
    });

    let raw = msg.content[0].text.trim().replace(/^```json\s*/i, '').replace(/```\s*$/i, '');
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`   QA check failed: ${err.message}`);
    return null;
  }
}

function printQAResult(variant, qa, headline) {
  if (!qa) return;

  const avg = Object.values(qa.scores).reduce((a, b) => a + b, 0) / Object.keys(qa.scores).length;
  const passed = qa.overall_ctr_prediction >= QA_PASS_THRESHOLD;
  const icon = passed ? '✅' : '⚠️ ';

  console.log(`\n   ${icon} QA — Variant ${variant}: "${headline}"`);
  console.log(`      CTR prediction: ${qa.overall_ctr_prediction}/10  |  Avg score: ${avg.toFixed(1)}/10  |  ${qa.verdict}`);

  // Flag any criterion below 5
  const weak = Object.entries(qa.scores).filter(([, v]) => v < 5).map(([k]) => k.replace(/_/g, ' '));
  if (weak.length) console.log(`      Weak: ${weak.join(', ')}`);

  console.log(`      Strength: ${qa.top_strength}`);
  if (!passed) console.log(`      Fix: ${qa.top_issue}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export async function generateThumbnailImages(slug, videoTitle = '') {
  console.log(`\nTHUMBNAIL-IMG-GEN: ${slug}`);

  const briefPath = path.join(DATA_DIR, 'thumbnails', `${slug}-briefs.json`);
  if (!await fs.pathExists(briefPath)) {
    throw new Error(`Briefs not found. Run thumbnail-gen.js first: ${briefPath}`);
  }

  // Try to get the winning title from SEO package if not provided
  if (!videoTitle) {
    const seoPath = path.join(DATA_DIR, 'seo', `${slug}.json`);
    if (await fs.pathExists(seoPath)) {
      const seo = await fs.readJson(seoPath);
      videoTitle = seo.winningTitle || slug;
    } else {
      videoTitle = slug;
    }
  }

  const briefs = await fs.readJson(briefPath);
  await fs.ensureDir(path.join(DATA_DIR, 'thumbnails'));

  const qaResults = {};

  for (const brief of briefs) {
    console.log(`\n  Variant ${brief.variant}: "${brief.headline}"`);
    const aiPath  = await generateAIImage(brief, slug, brief.variant);
    const outPath = await compositeVariant(brief, slug, aiPath);

    // QA check
    console.log(`   Running QA...`);
    const qa = await qualityCheckThumbnail(outPath, brief, videoTitle);
    printQAResult(brief.variant, qa, brief.headline);
    if (qa) qaResults[brief.variant] = qa;
  }

  // Save QA report
  if (Object.keys(qaResults).length) {
    const qaPath = path.join(DATA_DIR, 'thumbnails', `${slug}-qa.json`);
    await fs.writeJson(qaPath, qaResults, { spaces: 2 });
  }

  const variantA = path.join(DATA_DIR, 'thumbnails', `${slug}-A.jpg`);
  if (!await fs.pathExists(variantA)) {
    throw new Error('Variant A not generated — check briefs JSON');
  }

  // Warn if best variant is weak
  const scores = Object.entries(qaResults).map(([v, qa]) => ({ v, score: qa.overall_ctr_prediction }));
  const best = scores.sort((a, b) => b.score - a.score)[0];
  if (best && best.score < QA_PASS_THRESHOLD) {
    console.log(`\n⚠️  All variants scored below ${QA_PASS_THRESHOLD}/10 — review thumbnails before uploading`);
    console.log(`   Best: Variant ${best.v} (${best.score}/10)`);
  } else if (best) {
    console.log(`\n✅ Best variant: ${best.v} (${best.score}/10)`);
  }

  console.log(`✅ Thumbnails ready in data/thumbnails/`);
  return variantA;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/thumbnail-img-gen.js');
if (isMain) {
  const slug = process.argv[2];
  if (!slug) {
    console.error('Usage: node scripts/thumbnail-img-gen.js [slug]');
    process.exit(1);
  }
  generateThumbnailImages(slug).catch(err => {
    console.error('Error:', err.message);
    process.exit(1);
  });
}
