/**
 * upload.js
 * Uploads video to YouTube with full metadata.
 * Requires: .mp4 in data/videos/, SEO package in data/seo/, thumbnail in data/thumbnails/
 * Run: node scripts/upload.js [topic-slug]
 */

import 'dotenv/config';
import { google } from 'googleapis';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.json');

// Optimal UK upload times (UTC)
// 7am, 12pm, 5pm UK time = 6am, 11am, 4pm UTC (BST summer) or 7am, 12pm, 5pm UTC (GMT winter)
const UPLOAD_SLOTS = ['06:00', '11:00', '16:00'];

function getOAuth2Client() {
  const client = new google.auth.OAuth2(
    process.env.YOUTUBE_CLIENT_ID,
    process.env.YOUTUBE_CLIENT_SECRET
  );
  client.setCredentials({ refresh_token: process.env.YOUTUBE_REFRESH_TOKEN });
  return client;
}

function buildDescription(seoPackage, affiliateLinks) {
  const desc = seoPackage.description || '';
  const affs = affiliateLinks || '';
  const disclaimer = '\n\n⚠️ Not financial advice. For educational purposes only. Always do your own research.';
  return `${desc}\n\n${affs}${disclaimer}`;
}

function secondsToTimestamp(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

/**
 * Regenerate the CHAPTERS block in the description from Whisper-aligned
 * timestamps if they're available. YouTube requires the first chapter at 0:00
 * and all chapters to be in ascending order with ≥10s between them.
 */
async function injectAlignedChapters(slug, description) {
  const alignedPath = path.join(DATA_DIR, 'captions', `${slug}-aligned.json`);
  if (!await fs.pathExists(alignedPath)) return description;

  const aligned = await fs.readJson(alignedPath);
  const chapters = aligned.chapters || [];
  if (!chapters.length || chapters[0].startSec !== 0) return description;

  // Drop chapters that violate the 10-second minimum gap
  const cleaned = [];
  for (const ch of chapters) {
    const last = cleaned[cleaned.length - 1];
    if (!last || ch.startSec - last.startSec >= 10) cleaned.push(ch);
  }
  if (cleaned.length < 3) return description;

  const block = cleaned.map(c => `${secondsToTimestamp(c.startSec)} ${c.title}`).join('\n');

  // Replace the existing CHAPTERS block (everything from "CHAPTERS" up to the
  // next blank line or divider) with the aligned one.
  const pattern = /CHAPTERS[\s\S]*?(?=\n\s*\n|\n─|$)/;
  if (pattern.test(description)) {
    return description.replace(pattern, `CHAPTERS\n${block}`);
  }
  // Fallback: insert after the first blank line
  return description.replace(/\n\s*\n/, `\n\nCHAPTERS\n${block}\n\n`);
}

async function getBestThumbnailVariant(slug, thumbDir) {
  try {
    const qaPath = path.join(thumbDir, `${slug}-qa.json`);
    if (!await fs.pathExists(qaPath)) return 'A';
    const qa = await fs.readJson(qaPath);
    let best = 'A'; let bestScore = -1;
    for (const [variant, data] of Object.entries(qa)) {
      const score = data?.overall_ctr_prediction ?? data?.overallScore ?? -1;
      if (score > bestScore) { bestScore = score; best = variant; }
    }
    return best;
  } catch { return 'A'; }
}

async function uploadVideo(slugArg) {
  const videoPath = path.join(DATA_DIR, 'videos', `${slugArg}.mp4`);
  const seoPath = path.join(DATA_DIR, 'seo', `${slugArg}.json`);
  const thumbDir = path.join(DATA_DIR, 'thumbnails');

  // Validate files exist
  if (!await fs.pathExists(videoPath)) {
    throw new Error(`Video file not found: ${videoPath}\nRun: node scripts/video-gen.js ${slugArg}`);
  }
  if (!await fs.pathExists(seoPath)) {
    throw new Error(`SEO package not found: ${seoPath}\nRun: node scripts/seo-gen.js ${slugArg}`);
  }

  const seo = await fs.readJson(seoPath);
  const auth = getOAuth2Client();
  const youtube = google.youtube({ version: 'v3', auth });

  const title = seo.winningTitle;
  let description = buildDescription(seo, seo.affiliateLinks);
  // Swap Claude's approximate chapter timestamps for Whisper-aligned ones.
  description = await injectAlignedChapters(slugArg, description);
  const tags = seo.tags || [];

  console.log(`\n📤 Uploading: "${title}"`);
  console.log(`   Tags: ${tags.slice(0, 5).join(', ')}...`);

  const videoStats = await fs.stat(videoPath);
  const fileSizeMb = (videoStats.size / 1024 / 1024).toFixed(1);
  console.log(`   File size: ${fileSizeMb} MB`);

  // Upload video
  const uploadResponse = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title,
        description,
        tags,
        categoryId: '20', // Finance category
        defaultLanguage: 'en-GB',
        defaultAudioLanguage: 'en-GB',
      },
      status: {
        privacyStatus: 'public',
        selfDeclaredMadeForKids: false,
        madeForKids: false,
        // Required from May 2025: disclose AI-generated/altered content
        containsSyntheticMedia: true,
      },
    },
    media: {
      mimeType: 'video/mp4',
      body: fs.createReadStream(videoPath),
    },
  });

  const videoId = uploadResponse.data.id;
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  console.log(`\n✅ Uploaded: ${videoUrl}`);

  // Upload best-scoring thumbnail variant (falls back to A)
  const thumbVariant = await getBestThumbnailVariant(slugArg, thumbDir);
  const thumbPath = path.join(thumbDir, `${slugArg}-${thumbVariant}.jpg`);
  console.log(`   Thumbnail: Variant ${thumbVariant}`);
  if (await fs.pathExists(thumbPath)) {
    try {
      await youtube.thumbnails.set({
        videoId,
        media: { mimeType: 'image/jpeg', body: fs.createReadStream(thumbPath) },
      });
      console.log('   ✓ Thumbnail uploaded');
    } catch (e) {
      console.warn(`   ⚠️  Thumbnail upload failed: ${e.errors?.[0]?.message || e.message}`);
      console.warn('   Fix: YouTube Studio → Settings → Channel → Feature eligibility → enable Intermediate features');
      console.warn(`   Then run: node scripts/upload.js ${slugArg} --thumbnail-only ${videoId}`);
    }
  } else {
    console.log('   ⚠️  No thumbnail found at', thumbPath, '— using auto-generated YouTube thumbnail');
  }

  // Log to analytics tracker
  const contentMeta = await readContentMetadata(slugArg);
  await logUpload(slugArg, videoId, videoUrl, title, tags, contentMeta);

  // Telegram review alert
  await sendTelegramAlert(videoId, videoUrl, title, slugArg, contentMeta);

  return { videoId, videoUrl, title };
}

async function readThumbnailQAScore(slug) {
  try {
    const qaPath = path.join(DATA_DIR, 'thumbnails', `${slug}-qa.json`);
    if (!await fs.pathExists(qaPath)) return null;
    const qa = await fs.readJson(qaPath);
    const scores = Object.values(qa).map(v => v?.overall_ctr_prediction ?? v?.overallScore ?? 0).filter(s => s > 0);
    return scores.length ? Math.max(...scores) : null;
  } catch { return null; }
}

async function sendTelegramAlert(videoId, videoUrl, title, slug, contentMeta) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  const thumbScore = await readThumbnailQAScore(slug);
  const scoreStr = thumbScore ? `${thumbScore}/10` : 'N/A';
  const pillar = contentMeta?.pillar || 'Unknown';
  const hook = contentMeta?.hookType || 'Unknown';
  const format = contentMeta?.videoFormat || 'EXPLAINER';

  const msg = [
    `🎬 *NEW VIDEO UPLOADED — REVIEW NEEDED*`,
    ``,
    `📹 ${title}`,
    `🔗 ${videoUrl}`,
    ``,
    `🏷️ Pillar: ${pillar}`,
    `🎣 Hook: ${hook}`,
    `📐 Format: ${format}`,
    `⭐ Thumbnail QA: ${scoreStr}`,
    ``,
    `✅ Review within 1 hour. Check: title accuracy, thumbnail quality, description links.`,
  ].join('\n');

  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: msg, parse_mode: 'Markdown' }),
    });
    console.log('   ✓ Telegram review alert sent');
  } catch (e) {
    console.warn('   ⚠️  Telegram alert failed:', e.message);
  }
}

async function readContentMetadata(slug) {
  // Extract hook type from script header and title formula from SEO JSON
  const meta = { hookType: null, titleFormula: null, pillar: null, isShort: false };
  try {
    const scriptPath = path.join(DATA_DIR, 'scripts', `${slug}.md`);
    if (await fs.pathExists(scriptPath)) {
      const content = await fs.readFile(scriptPath, 'utf8');
      const hookMatch = content.match(/\*\*Hook Type:\*\*\s*([A-Z_]+)/i) || content.match(/HOOK_TYPE:\s*([A-Z_]+)/i);
      if (hookMatch) meta.hookType = hookMatch[1];
      const pillarMatch = content.match(/\*\*Pillar:\*\*\s*(\w+)/i);
      if (pillarMatch) meta.pillar = pillarMatch[1];
      const formatMatch = content.match(/\*\*Format:\*\*\s*([A-Z_]+)/i);
      if (formatMatch) meta.videoFormat = formatMatch[1];
    }
    const shortsPath = path.join(DATA_DIR, 'shorts', `${slug}-shorts.json`);
    meta.isShort = await fs.pathExists(shortsPath) && slug.includes('-short-');
  } catch { /* silent */ }
  try {
    const seoPath = path.join(DATA_DIR, 'seo', `${slug}.json`);
    if (await fs.pathExists(seoPath)) {
      const seo = await fs.readJson(seoPath);
      // titleFormula from winning title variant
      const winner = seo.titleVariants?.find(t => t.title === seo.winningTitle);
      if (winner?.titleFormula) meta.titleFormula = winner.titleFormula;
    }
  } catch { /* silent */ }
  return meta;
}

async function logUpload(slug, videoId, videoUrl, title, tags, contentMeta) {
  let analytics = {};
  if (await fs.pathExists(ANALYTICS_FILE)) {
    analytics = await fs.readJson(ANALYTICS_FILE);
  }
  if (!analytics.uploads) analytics.uploads = [];

  analytics.uploads.push({
    slug,
    videoId,
    videoUrl,
    title,
    tags,
    pillar: contentMeta?.pillar,
    hookType: contentMeta?.hookType,
    videoFormat: contentMeta?.videoFormat,
    titleFormula: contentMeta?.titleFormula,
    isShort: contentMeta?.isShort,
    uploadedAt: new Date().toISOString(),
    metrics: {
      ctr: null,
      avgViewPercentage: null,
      views: null,
      subscribersGained: null,
      trafficSources: {},
      status: 'pending',
      lastChecked: null,
    },
  });

  await fs.writeJson(ANALYTICS_FILE, analytics, { spaces: 2 });
}

async function uploadShort(slugArg, shortIndex) {
  const videoPath  = path.join(DATA_DIR, 'videos', `${slugArg}-short-${shortIndex}.mp4`);
  const shortsPath = path.join(DATA_DIR, 'shorts', `${slugArg}-shorts.json`);

  if (!await fs.pathExists(videoPath)) {
    throw new Error(`Short video not found: ${videoPath}\nRun: node scripts/shorts-video-gen.js ${slugArg} --short ${shortIndex}`);
  }
  if (!await fs.pathExists(shortsPath)) {
    throw new Error(`Shorts data not found: ${shortsPath}`);
  }

  const data = await fs.readJson(shortsPath);
  const short = (data.shorts || []).find(s => s.shortNumber === shortIndex);
  if (!short) throw new Error(`Short #${shortIndex} not found in ${shortsPath}`);

  const auth = getOAuth2Client();
  const youtube = google.youtube({ version: 'v3', auth });

  // Title: include #Shorts so YouTube surfaces it in Shorts feed
  const title = short.title.length <= 57
    ? `${short.title} #Shorts`
    : short.title.slice(0, 57) + '… #Shorts';

  // Description: lean — Shorts viewers don't read long descriptions
  const beehiivUrl = process.env.BEEHIIV_URL || '';
  const description = [
    short.keyStatOrClaim || short.title,
    '',
    '📩 Free weekly money tips:',
    beehiivUrl,
    '',
    '⚠️ Not financial advice. For educational purposes only.',
    '',
    '#Shorts #UKPersonalFinance #MoneyTipsUK',
  ].join('\n');

  const tags = [...(short.searchTags || []), 'Shorts', 'UK personal finance', 'money tips UK'];

  console.log(`\n📤 Uploading Short #${shortIndex}: "${title}"`);

  const videoStats = await fs.stat(videoPath);
  console.log(`   File: ${(videoStats.size / 1024 / 1024).toFixed(1)} MB`);

  const uploadResponse = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title,
        description,
        tags,
        categoryId: '20',
        defaultLanguage: 'en-GB',
        defaultAudioLanguage: 'en-GB',
      },
      status: {
        privacyStatus: 'public',
        selfDeclaredMadeForKids: false,
        madeForKids: false,
        containsSyntheticMedia: true,
      },
    },
    media: {
      mimeType: 'video/mp4',
      body: fs.createReadStream(videoPath),
    },
  });

  const videoId = uploadResponse.data.id;
  const videoUrl = `https://www.youtube.com/shorts/${videoId}`;
  console.log(`✅ Short uploaded: ${videoUrl}`);

  // Log to analytics
  let analytics = {};
  if (await fs.pathExists(ANALYTICS_FILE)) analytics = await fs.readJson(ANALYTICS_FILE);
  if (!analytics.uploads) analytics.uploads = [];
  analytics.uploads.push({
    slug: slugArg,
    shortNumber: shortIndex,
    videoId, videoUrl, title, tags,
    isShort: true,
    uploadedAt: new Date().toISOString(),
    metrics: { ctr: null, avgViewPercentage: null, views: null, status: 'pending', lastChecked: null },
  });
  await fs.writeJson(ANALYTICS_FILE, analytics, { spaces: 2 });

  await sendTelegramAlert(videoId, videoUrl, title, `${slugArg}-short-${shortIndex}`, { isShort: true });
  return { videoId, videoUrl, title };
}

async function setThumbnailOnly(slugArg, videoId) {
  const thumbDir = path.join(DATA_DIR, 'thumbnails');
  const thumbPath = path.join(thumbDir, `${slugArg}-A.jpg`);
  if (!await fs.pathExists(thumbPath)) {
    throw new Error(`Thumbnail not found: ${thumbPath}`);
  }
  const auth = getOAuth2Client();
  const youtube = google.youtube({ version: 'v3', auth });
  await youtube.thumbnails.set({
    videoId,
    media: { mimeType: 'image/jpeg', body: fs.createReadStream(thumbPath) },
  });
  console.log(`✅ Thumbnail set on ${videoId}`);
}

async function run() {
  const slugArg = process.argv[2];
  if (!slugArg) {
    console.error('Usage: node scripts/upload.js [topic-slug] [--thumbnail-only VIDEO_ID]');
    process.exit(1);
  }

  if (!process.env.YOUTUBE_REFRESH_TOKEN) {
    console.error('❌ No refresh token. Run: node scripts/auth.js first.');
    process.exit(1);
  }

  const thumbOnlyIdx = process.argv.indexOf('--thumbnail-only');
  if (thumbOnlyIdx !== -1) {
    const videoId = process.argv[thumbOnlyIdx + 1];
    if (!videoId) { console.error('--thumbnail-only requires a video ID'); process.exit(1); }
    await setThumbnailOnly(slugArg, videoId);
    return;
  }

  const shortIdx = process.argv.includes('--short')
    ? parseInt(process.argv[process.argv.indexOf('--short') + 1])
    : null;

  if (shortIdx !== null) {
    const result = await uploadShort(slugArg, shortIdx);
    console.log('\n🎉 SHORT UPLOAD COMPLETE');
    console.log(`   Video ID: ${result.videoId}`);
    console.log(`   URL: ${result.videoUrl}`);
    return;
  }

  const result = await uploadVideo(slugArg);
  console.log('\n🎉 UPLOAD COMPLETE');
  console.log(`   Video ID: ${result.videoId}`);
  console.log(`   URL: ${result.videoUrl}`);
  console.log('\nNext step: Check analytics in 48h with: node scripts/analytics.js');
}

run().catch(console.error);

export { uploadVideo, uploadShort };
