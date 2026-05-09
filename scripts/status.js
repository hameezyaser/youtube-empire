/**
 * status.js
 * Shows a quick dashboard of pipeline status, queue, and today's uploads.
 * Run: node scripts/status.js
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

async function checkEnv() {
  const keys = {
    YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY,
    YOUTUBE_CLIENT_ID: process.env.YOUTUBE_CLIENT_ID,
    YOUTUBE_CLIENT_SECRET: process.env.YOUTUBE_CLIENT_SECRET,
    YOUTUBE_REFRESH_TOKEN: process.env.YOUTUBE_REFRESH_TOKEN,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
  };

  const status = {};
  for (const [key, val] of Object.entries(keys)) {
    status[key] = !!val;
  }
  return status;
}

async function countFiles(dir, ext) {
  if (!await fs.pathExists(dir)) return 0;
  const files = await fs.readdir(dir);
  return files.filter(f => f.endsWith(ext)).length;
}

async function run() {
  console.log('\n╔══════════════════════════════════════╗');
  console.log('║     YOUTUBE EMPIRE — STATUS          ║');
  console.log('╚══════════════════════════════════════╝\n');

  // API Keys
  const envStatus = await checkEnv();
  console.log('🔑 API KEYS:');
  for (const [key, set] of Object.entries(envStatus)) {
    const icon = set ? '✅' : '❌';
    const short = key.replace('YOUTUBE_', 'YT_').replace('ANTHROPIC_', 'AN_').replace('OPENAI_', 'OAI_').replace('TELEGRAM_', 'TG_');
    console.log(`   ${icon} ${short}`);
  }

  // Topics queue
  console.log('\n📋 TOPIC QUEUE:');
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  if (await fs.pathExists(queuePath)) {
    const queue = await fs.readJson(queuePath);
    const age = ((Date.now() - new Date(queue.generatedAt)) / (1000 * 60 * 60)).toFixed(1);
    console.log(`   Topics available: ${queue.topOpportunities?.length || 0}`);
    console.log(`   Queue age: ${age}h ${parseFloat(age) > 72 ? '⚠️  (refresh recommended)' : '✅'}`);
    console.log('\n   Top 3 opportunities:');
    (queue.topOpportunities || []).slice(0, 3).forEach((t, i) => {
      console.log(`   ${i + 1}. [${t.status}] ${t.suggestedAngles[0]}`);
    });
  } else {
    console.log('   ❌ No queue — run: node scripts/research.js');
  }

  // Pipeline progress
  console.log('\n📁 PIPELINE PROGRESS:');
  const scripts = await countFiles(path.join(DATA_DIR, 'scripts'), '.md');
  const seoFiles = await countFiles(path.join(DATA_DIR, 'seo'), '.json');
  const audio = await countFiles(path.join(DATA_DIR, 'audio'), '.mp3')
    + await countFiles(path.join(DATA_DIR, 'audio'), '.wav');
  const thumbs = await countFiles(path.join(DATA_DIR, 'thumbnails'), '.json');
  const videos = await countFiles(path.join(DATA_DIR, 'videos'), '.mp4');

  console.log(`   Scripts:    ${scripts} ✍️`);
  console.log(`   SEO packs:  ${seoFiles} 🎯`);
  console.log(`   Voiceovers: ${audio} 🎙️`);
  console.log(`   Thumbnails: ${thumbs} 🖼️`);
  console.log(`   Videos:     ${videos} 🎥`);

  if (scripts > 0 && audio === 0) {
    console.log('\n   ⚠️  Scripts ready but no voiceovers — run: node scripts/voiceover.js [slug]');
  }
  if (audio > 0 && videos === 0) {
    console.log('\n   ⚠️  Audio ready but no videos — render with Remotion then upload');
  }

  // Today's uploads
  console.log('\n📤 TODAY\'S UPLOADS:');
  const analyticsPath = path.join(DATA_DIR, 'analytics.json');
  if (await fs.pathExists(analyticsPath)) {
    const analytics = await fs.readJson(analyticsPath);
    const today = new Date().toISOString().split('T')[0];
    const todayUploads = (analytics.uploads || []).filter(u => u.uploadedAt?.startsWith(today));
    const target = parseInt(process.env.VIDEOS_PER_DAY || '3', 10);
    console.log(`   ${todayUploads.length}/${target} videos uploaded today`);
    todayUploads.forEach(u => console.log(`   • ${u.title}`));

    // All-time stats
    const total = analytics.uploads?.length || 0;
    const winners = (analytics.uploads || []).filter(u => u.metrics?.status === 'WINNER').length;
    console.log(`\n   All-time: ${total} uploads | ${winners} winners`);
  } else {
    console.log('   No uploads yet');
  }

  // Next steps
  console.log('\n🚀 NEXT STEPS:');
  const allReady = Object.values(envStatus).every(Boolean);
  if (!allReady) {
    console.log('   1. Fill in missing API keys in .env');
    console.log('   2. Run: node scripts/auth.js (YouTube OAuth)');
    console.log('   3. Run: node scripts/pipeline.js');
  } else if (!await fs.pathExists(queuePath)) {
    console.log('   1. Run: node scripts/research.js');
    console.log('   2. Run: node scripts/pipeline.js');
  } else {
    console.log('   Run: node scripts/pipeline.js');
  }

  // Skills to install
  console.log('\n🛠️  SKILLS (install once):');
  console.log('   npx skills add remotion');
  console.log('   npx skills add https://github.com/AgriciDaniel/claude-youtube');
  console.log('   npx skills add https://github.com/op7418/Youtube-clipper-skill');
  console.log('');
}

run().catch(console.error);
