/**
 * pipeline.js
 * Orchestrates the full automated pipeline: research → script → SEO → voiceover → thumbnail → shorts → upload
 * Produces 3 long-form videos + 5 Shorts per run (configurable via .env)
 * Run: node scripts/pipeline.js
 */

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync, spawn } from 'child_process';
import { runQA } from './qa.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');

// Safe velocity: 1 long-form + 2 Shorts per day
// 3/day triggered demonetisation detection in Jan 2026 mass bans
const VIDEOS_PER_DAY = parseInt(process.env.VIDEOS_PER_DAY || '1', 10);
const SHORTS_PER_DAY = parseInt(process.env.SHORTS_PER_DAY || '2', 10);

// Colour helpers (no chalk dependency needed for basic output)
const c = {
  green: s => `\x1b[32m${s}\x1b[0m`,
  red: s => `\x1b[31m${s}\x1b[0m`,
  yellow: s => `\x1b[33m${s}\x1b[0m`,
  cyan: s => `\x1b[36m${s}\x1b[0m`,
  bold: s => `\x1b[1m${s}\x1b[0m`,
};

function log(step, msg, type = 'info') {
  const prefix = type === 'success' ? c.green('✅') : type === 'error' ? c.red('❌') : type === 'warn' ? c.yellow('⚠️ ') : c.cyan('▶ ');
  console.log(`${prefix} [${step}] ${msg}`);
}

function runScript(scriptName, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [`scripts/${scriptName}`, ...args], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: true,
    });
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${scriptName} exited with code ${code}`));
    });
  });
}

async function getQueuedTopics() {
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  if (!await fs.pathExists(queuePath)) return [];
  const queue = await fs.readJson(queuePath);
  return queue.topOpportunities || [];
}

async function getAlreadyProduced() {
  const analyticsPath = path.join(DATA_DIR, 'analytics.json');
  if (!await fs.pathExists(analyticsPath)) return new Set();
  const analytics = await fs.readJson(analyticsPath);
  return new Set((analytics.uploads || []).map(u => u.slug));
}

async function getAlreadyScripted() {
  const scriptsDir = path.join(DATA_DIR, 'scripts');
  if (!await fs.pathExists(scriptsDir)) return new Set();
  const files = await fs.readdir(scriptsDir);
  return new Set(files.map(f => f.replace('.md', '')));
}

async function getUploadedToday() {
  const analyticsPath = path.join(DATA_DIR, 'analytics.json');
  if (!await fs.pathExists(analyticsPath)) return { longForm: 0, shorts: 0 };
  const analytics = await fs.readJson(analyticsPath);
  const today = new Date().toISOString().split('T')[0];
  const todayUploads = (analytics.uploads || []).filter(u => u.uploadedAt?.startsWith(today));
  return {
    longForm: todayUploads.filter(u => !u.isShort).length,
    shorts: todayUploads.filter(u => u.isShort).length,
  };
}

async function checkVideoReady(slug) {
  const videoPath = path.join(DATA_DIR, 'videos', `${slug}.mp4`);
  return await fs.pathExists(videoPath);
}

async function run() {
  console.log(c.bold('\n╔══════════════════════════════════════╗'));
  console.log(c.bold('║   YOUTUBE EMPIRE — DAILY PIPELINE    ║'));
  console.log(c.bold('╚══════════════════════════════════════╝\n'));
  console.log(`Target: ${VIDEOS_PER_DAY} long-form + ${SHORTS_PER_DAY} Shorts | ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}\n`);

  // Check upload quota for today
  const uploadedToday = await getUploadedToday();
  const longFormDone = uploadedToday.longForm >= VIDEOS_PER_DAY;
  const shortsDone = uploadedToday.shorts >= SHORTS_PER_DAY;

  if (longFormDone && shortsDone) {
    log('PIPELINE', `Daily targets met: ${uploadedToday.longForm} long-form + ${uploadedToday.shorts} Shorts uploaded.`, 'success');
    process.exit(0);
  }

  const remaining = VIDEOS_PER_DAY - uploadedToday.longForm;
  log('PIPELINE', `Long-form: ${uploadedToday.longForm}/${VIDEOS_PER_DAY} | Shorts: ${uploadedToday.shorts}/${SHORTS_PER_DAY}`);

  // STEP 1: Research (refresh if queue is empty or older than 3 days)
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  let needsResearch = true;

  if (await fs.pathExists(queuePath)) {
    const queue = await fs.readJson(queuePath);
    const age = (Date.now() - new Date(queue.generatedAt)) / (1000 * 60 * 60 * 24);
    if (age < 3) {
      log('RESEARCH', `Queue is ${age.toFixed(1)} days old — using existing topics.`);
      needsResearch = false;
    }
  }

  if (needsResearch) {
    log('RESEARCH', 'Pulling fresh competitor data and scoring gaps...');
    await runScript('research.js');
  }

  // STEP 2: Produce videos for remaining slots
  const topics = await getQueuedTopics();
  const scripted = await getAlreadyScripted();
  const produced = await getAlreadyProduced();

  // Hook-type variation check — no two videos this week should share the same hook type
  // Prevents script fingerprinting (a demonetisation trigger)
  const hookTypeHistory = (() => {
    try {
      const analyticsData = fs.readJsonSync(path.join(DATA_DIR, 'analytics.json'));
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      return (analyticsData.uploads || [])
        .filter(u => u.uploadedAt > sevenDaysAgo && u.hookType)
        .map(u => u.hookType);
    } catch { return []; }
  })();

  // Sanity check: reject any topic that doesn't belong to a known finance pillar
  // (guards against off-topic Reddit posts slipping through trend-scout)
  const VALID_PILLARS = new Set(['Benefits', 'YoungPro', 'Credit', 'SideHustle', 'Milestones']);
  const FINANCE_KEYWORDS = ['benefit', 'tax', 'hmrc', 'isa', 'pension', 'credit', 'debt', 'salary', 'income',
    'money', 'savings', 'invest', 'mortgage', 'student loan', 'national insurance', 'vinted', 'ebay', 'etsy',
    'maternity', 'childcare', 'universal credit', 'council tax', 'child benefit', 'interest', 'inflation',
    'bank', 'budget', 'pay', 'earning', 'wage', 'finance', 'financial', 'cost of living', 'state pension',
    'nhs', 'prescription', 'dental', 'qualify', 'entitle', 'claim', 'allowance', 'free', 'owed',
    'pip', 'dwp', 'housing benefit', 'disability', 'self employ', 'sole trader', 'payslip', 'p60', 'p45'];

  const sanitisedTopics = topics.filter(t => {
    const isValidPillar = VALID_PILLARS.has(t.pillar);
    const isFinanceRelevant = FINANCE_KEYWORDS.some(k => t.topic.toLowerCase().includes(k));
    if (!isValidPillar || !isFinanceRelevant) {
      log('PIPELINE', `SKIPPED off-topic: "${t.topic}" (pillar: ${t.pillar})`, 'warn');
      return false;
    }
    return true;
  });

  // Find topics that need producing — also warn on hook-type repetition
  const todoTopics = sanitisedTopics.filter(t => {
    if (produced.has(t.slug)) return false;
    const hook = t.hookType || null;
    if (hook && hookTypeHistory.filter(h => h === hook).length >= 2) {
      log('PIPELINE', `Soft skip "${t.topic}" — hook type "${hook}" used twice this week (fingerprint risk)`, 'warn');
    }
    return true;
  }).slice(0, remaining);

  if (!todoTopics.length) {
    // No new long-form topics — but check if Shorts are still needed from today's uploads
    if (!shortsDone) {
      const analyticsPath = path.join(DATA_DIR, 'analytics.json');
      const todayStr = new Date().toISOString().split('T')[0];
      let pendingShortsSlug = null;
      if (await fs.pathExists(analyticsPath)) {
        const analytics = await fs.readJson(analyticsPath);
        const todayLongForms = (analytics.uploads || [])
          .filter(u => !u.isShort && u.uploadedAt?.startsWith(todayStr))
          .map(u => u.slug);
        for (const slug of todayLongForms) {
          const sp = path.join(DATA_DIR, 'shorts', `${slug}-shorts.json`);
          if (await fs.pathExists(sp)) { pendingShortsSlug = slug; break; }
        }
      }
      if (pendingShortsSlug) {
        log('PIPELINE', `Long-form done. Producing pending Shorts for: ${pendingShortsSlug}`);
        const shortsPath = path.join(DATA_DIR, 'shorts', `${pendingShortsSlug}-shorts.json`);
        const shortsData = await fs.readJson(shortsPath);
        const allShorts = shortsData.shorts || [];
        const currentUploaded = await getUploadedToday();
        const shortsRemaining = Math.max(0, SHORTS_PER_DAY - currentUploaded.shorts);
        const shortsToRender = allShorts.slice(0, shortsRemaining);
        for (const short of shortsToRender) {
          const n = short.shortNumber;
          const shortVideoPath = path.join(DATA_DIR, 'videos', `${pendingShortsSlug}-short-${n}.mp4`);
          try {
            if (!await fs.pathExists(shortVideoPath)) {
              await runScript('shorts-video-gen.js', [pendingShortsSlug, '--short', String(n)]);
            }
            if (await fs.pathExists(shortVideoPath)) {
              await runScript('upload.js', [pendingShortsSlug, '--short', String(n)]);
              log('SHORTS', `Short #${n} uploaded`, 'success');
            }
          } catch (err) {
            log('SHORTS', `Short #${n} failed: ${err.message}`, 'error');
          }
        }
      } else {
        log('PIPELINE', 'No new topics to produce. Research queue may need refreshing.', 'warn');
        log('PIPELINE', 'Run: node scripts/research.js to get fresh topics');
      }
    } else {
      log('PIPELINE', 'No new topics to produce. Research queue may need refreshing.', 'warn');
      log('PIPELINE', 'Run: node scripts/research.js to get fresh topics');
    }
    // Jump straight to final status (skip the topic loop)
    const finalUploaded = await getUploadedToday();
    console.log(`\n${'═'.repeat(50)}`);
    console.log(c.bold('PIPELINE COMPLETE'));
    console.log(`Long-form uploaded: ${finalUploaded.longForm}/${VIDEOS_PER_DAY}`);
    console.log(`Shorts uploaded:    ${finalUploaded.shorts}/${SHORTS_PER_DAY}`);
    if (finalUploaded.longForm >= VIDEOS_PER_DAY) console.log(c.green('✅ Long-form target met!'));
    if (finalUploaded.shorts >= SHORTS_PER_DAY) console.log(c.green('✅ Shorts target met!'));
    else console.log(c.yellow(`⚠️  ${SHORTS_PER_DAY - finalUploaded.shorts} Shorts still need rendering + uploading.`));
    console.log('\nCheck analytics in 48h: node scripts/analytics.js');
    console.log('═'.repeat(50) + '\n');
    process.exit(0);
  }

  for (const topic of todoTopics) {
    console.log(`\n${'─'.repeat(50)}`);
    console.log(c.bold(`📹 PRODUCING: "${topic.suggestedAngles[0]}"`));
    console.log(`   Pillar: ${topic.pillar} | Gap Score: ${topic.gapScore}/10`);
    console.log('─'.repeat(50));

    try {
      // Script
      if (!scripted.has(topic.slug)) {
        log('SCRIPT', 'Writing retention-engineered script...');
        await runScript('script-gen.js', [topic.slug]);
      } else {
        log('SCRIPT', 'Script already exists — skipping.', 'success');
      }

      // SEO
      const seoPath = path.join(DATA_DIR, 'seo', `${topic.slug}.json`);
      if (!await fs.pathExists(seoPath)) {
        log('SEO', 'Generating titles, description, tags...');
        await runScript('seo-gen.js', [topic.slug]);
      } else {
        log('SEO', 'SEO package exists — skipping.', 'success');
      }

      // QA Gate — runs after script + SEO are generated, before we spend ElevenLabs credits
      log('QA', 'Running quality checks...');
      const qaReport = await runQA(topic.slug);
      if (qaReport.blocked) {
        log('QA', `BLOCKED: ${qaReport.blockReason}`, 'error');
        log('QA', `Full report: data/qa/${topic.slug}.json — fix issues and re-run.`, 'warn');
        continue; // Skip this video, move to next
      }
      if (qaReport.verdict === 'WARN') {
        log('QA', `${qaReport.issues.length} warnings (score: ${qaReport.overallScore}/100) — proceeding.`, 'warn');
      } else {
        log('QA', `Passed (${qaReport.overallScore}/100)`, 'success');
      }

      // Voiceover
      const audioExists = await fs.pathExists(path.join(DATA_DIR, 'audio', `${topic.slug}.wav`))
        || await fs.pathExists(path.join(DATA_DIR, 'audio', `${topic.slug}.mp3`));
      if (!audioExists) {
        log('VOICEOVER', 'Generating voiceover via Qwen3-TTS...');
        await runScript('voiceover.js', [topic.slug]);
      } else {
        log('VOICEOVER', 'Audio exists — skipping.', 'success');
      }

      // Caption alignment (Whisper) — produces word-level timestamps for captions + chapters
      const alignedPath = path.join(DATA_DIR, 'captions', `${topic.slug}-aligned.json`);
      if (!await fs.pathExists(alignedPath)) {
        log('ALIGN', 'Transcribing audio to align captions + chapters...');
        await runScript('align-captions.js', [topic.slug]);
      } else {
        log('ALIGN', 'Aligned captions exist — skipping.', 'success');
      }

      // Thumbnail briefs
      const thumbPath = path.join(DATA_DIR, 'thumbnails', `${topic.slug}-briefs.json`);
      if (!await fs.pathExists(thumbPath)) {
        log('THUMBNAIL', 'Generating thumbnail briefs...');
        await runScript('thumbnail-gen.js', [topic.slug]);
      } else {
        log('THUMBNAIL', 'Thumbnail briefs exist — skipping.', 'success');
      }

      // Thumbnail images (Sharp + Imagen compositing from briefs)
      const thumbImgPath = path.join(DATA_DIR, 'thumbnails', `${topic.slug}-A.jpg`);
      if (!await fs.pathExists(thumbImgPath)) {
        log('THUMBNAIL', 'Generating thumbnail images...');
        await runScript('thumbnail-img-gen.js', [topic.slug]);
      } else {
        log('THUMBNAIL', 'Thumbnail images exist — skipping.', 'success');
      }

      // Shorts scripts (extract 5 viral Shorts from the long-form script)
      const shortsPath = path.join(DATA_DIR, 'shorts', `${topic.slug}-shorts.json`);
      if (!await fs.pathExists(shortsPath)) {
        log('SHORTS', 'Extracting viral Shorts from long-form script...');
        await runScript('shorts-gen.js', [topic.slug]);
      } else {
        log('SHORTS', 'Shorts scripts exist — skipping.', 'success');
      }

      // AI B-roll generation (Higgsfield Nano Banana Pro) — runs before video render
      const brollManifest = path.join(DATA_DIR, 'broll', `${topic.slug}-manifest.json`);
      if (!await fs.pathExists(brollManifest)) {
        log('BROLL', 'Generating AI B-roll via Higgsfield...');
        await runScript('broll-gen.js', [topic.slug]);
      } else {
        log('BROLL', 'AI B-roll already generated — skipping.', 'success');
      }

      // Video render (long-form)
      const videoReady = await checkVideoReady(topic.slug);
      if (!videoReady) {
        log('VIDEO', 'Rendering long-form video with Remotion...');
        try {
          await runScript('video-gen.js', [topic.slug]);
        } catch (renderErr) {
          if (renderErr.message?.includes('CLIP_DIVERSITY_FAIL')) {
            // Only 1 unique clip — delete broll manifest and regenerate before retrying
            log('VIDEO', 'Clip diversity failure — regenerating B-roll with variety...', 'warn');
            await fs.remove(path.join(DATA_DIR, 'broll', `${topic.slug}-manifest.json`));
            await runScript('broll-gen.js', [topic.slug]);
            await runScript('video-gen.js', [topic.slug]);
          } else {
            throw renderErr;
          }
        }
      } else {
        log('VIDEO', 'Long-form video already rendered — skipping.', 'success');
      }

      // Confirm long-form exists before upload
      if (!await checkVideoReady(topic.slug)) {
        log('VIDEO', 'Long-form render failed — skipping upload for this topic.', 'error');
        continue;
      }

      // Upload long-form
      log('UPLOAD', `Uploading long-form to YouTube...`);
      await runScript('upload.js', [topic.slug]);
      log('UPLOAD', `Successfully uploaded: "${topic.suggestedAngles[0]}"`, 'success');

      // Shorts render + upload (up to SHORTS_PER_DAY remaining slots)
      if (await fs.pathExists(shortsPath)) {
        const shortsData = await fs.readJson(shortsPath);
        const allShorts = shortsData.shorts || [];
        const currentUploaded = await getUploadedToday();
        const shortsRemaining = Math.max(0, SHORTS_PER_DAY - currentUploaded.shorts);
        const shortsToRender = allShorts.slice(0, shortsRemaining);

        if (shortsToRender.length) {
          log('SHORTS', `Rendering + uploading ${shortsToRender.length} Shorts...`);
          for (const short of shortsToRender) {
            const n = short.shortNumber;
            const shortVideoPath = path.join(DATA_DIR, 'videos', `${topic.slug}-short-${n}.mp4`);
            try {
              if (!await fs.pathExists(shortVideoPath)) {
                await runScript('shorts-video-gen.js', [topic.slug, '--short', String(n)]);
              }
              if (await fs.pathExists(shortVideoPath)) {
                await runScript('upload.js', [topic.slug, '--short', String(n)]);
                log('SHORTS', `Short #${n} uploaded`, 'success');
              }
            } catch (err) {
              log('SHORTS', `Short #${n} failed: ${err.message}`, 'error');
            }
          }
        } else {
          log('SHORTS', `Daily Shorts quota met (${currentUploaded.shorts}/${SHORTS_PER_DAY}) — skipping.`);
        }
      }

    } catch (err) {
      log('ERROR', `Failed on "${topic.slug}": ${err.message}`, 'error');
      log('ERROR', 'Continuing with next video...', 'warn');
    }
  }

  // Final status
  const finalUploaded = await getUploadedToday();
  console.log(`\n${'═'.repeat(50)}`);
  console.log(c.bold('PIPELINE COMPLETE'));
  console.log(`Long-form uploaded: ${finalUploaded.longForm}/${VIDEOS_PER_DAY}`);
  console.log(`Shorts uploaded:    ${finalUploaded.shorts}/${SHORTS_PER_DAY}`);

  if (finalUploaded.longForm >= VIDEOS_PER_DAY) {
    console.log(c.green('✅ Long-form target met!'));
  } else {
    console.log(c.yellow(`⚠️  ${VIDEOS_PER_DAY - finalUploaded.longForm} long-form video(s) need rendered .mp4 files.`));
    console.log('Use the Remotion skill to render: npx skills add remotion');
  }

  if (finalUploaded.shorts >= SHORTS_PER_DAY) {
    console.log(c.green('✅ Shorts target met!'));
  } else {
    console.log(c.yellow(`⚠️  ${SHORTS_PER_DAY - finalUploaded.shorts} Shorts still need rendering + uploading.`));
    console.log('Shorts scripts are in: data/shorts/[slug]-shorts.json');
  }

  console.log('\nCheck analytics in 48h: node scripts/analytics.js');
  console.log('═'.repeat(50) + '\n');
}

run().catch(err => {
  console.error(c.red('\n❌ PIPELINE CRASHED:'), err.message);
  process.exit(1);
});
