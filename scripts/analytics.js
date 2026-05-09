/**
 * analytics.js
 * Pulls CTR, AVD, and views for every uploaded video.
 * Flags winners (high CTR + high AVD) and losers for post-mortem.
 * Run: node scripts/analytics.js
 */

import 'dotenv/config';
import { google } from 'googleapis';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.json');

function getOAuth2Client() {
  const client = new google.auth.OAuth2(
    process.env.YOUTUBE_CLIENT_ID,
    process.env.YOUTUBE_CLIENT_SECRET,
    'urn:ietf:wg:oauth:2.0:oob'
  );
  client.setCredentials({ refresh_token: process.env.YOUTUBE_REFRESH_TOKEN });
  return client;
}

function classifyVideo(ctr, avdPercent) {
  if (ctr >= 8 && avdPercent >= 50) return { status: 'WINNER', action: 'Make 5 more like this immediately', emoji: '🏆' };
  if (ctr >= 5 && avdPercent >= 40) return { status: 'GOOD', action: 'Solid performer — continue pillar', emoji: '✅' };
  if (ctr >= 5 && avdPercent < 30) return { status: 'FIX_CONTENT', action: 'Thumbnail/title works — rewrite middle section of script', emoji: '✏️' };
  if (ctr < 3 && avdPercent >= 50) return { status: 'FIX_PACKAGING', action: 'Great content — retest with different thumbnail and title', emoji: '🖼️' };
  if (ctr < 3 && avdPercent < 30) return { status: 'SHELVE', action: 'Topic missed — move on, do not repeat this format', emoji: '❌' };
  return { status: 'MONITOR', action: 'Needs more data — check again in 7 days', emoji: '👀' };
}

async function getVideoAnalytics(videoId, auth) {
  const youtubeAnalytics = google.youtubeAnalytics({ version: 'v2', auth });

  const endDate = new Date().toISOString().split('T')[0];
  const startDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

  try {
    const [perfRes, trafficRes] = await Promise.all([
      // Core performance metrics
      youtubeAnalytics.reports.query({
        ids: 'channel==MINE',
        startDate,
        endDate,
        metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained',
        dimensions: 'video',
        filters: `video==${videoId}`,
      }),
      // Traffic source breakdown
      youtubeAnalytics.reports.query({
        ids: 'channel==MINE',
        startDate,
        endDate,
        metrics: 'views',
        dimensions: 'video,insightTrafficSourceType',
        filters: `video==${videoId}`,
      }),
    ]);

    const row = perfRes.data.rows?.[0];
    if (!row) return null;

    // Parse traffic sources into readable breakdown
    const trafficSources = {};
    for (const tRow of trafficRes.data.rows || []) {
      const source = tRow[1]; // e.g. YT_SEARCH, SUGGESTED_VIDEO, BROWSE_FEATURES, EXT_URL
      const views = tRow[2];
      trafficSources[source] = views;
    }
    const totalTrafficViews = Object.values(trafficSources).reduce((s, v) => s + v, 0);
    const trafficPct = {};
    for (const [src, views] of Object.entries(trafficSources)) {
      trafficPct[src] = totalTrafficViews ? Math.round((views / totalTrafficViews) * 100) : 0;
    }

    return {
      views: row[1],
      minutesWatched: row[2],
      avgViewDurationSeconds: row[3],
      avgViewPercentage: row[4],
      subscribersGained: row[5] || 0,
      trafficSources: trafficPct, // e.g. { YT_SEARCH: 60, SUGGESTED_VIDEO: 30, BROWSE_FEATURES: 10 }
    };
  } catch (err) {
    return null;
  }
}

async function getVideoCTR(videoId, auth) {
  // CTR comes from the regular YouTube Data API impressions report
  // Requires YouTube Analytics API access
  try {
    const youtubeAnalytics = google.youtubeAnalytics({ version: 'v2', auth });
    const endDate = new Date().toISOString().split('T')[0];
    const startDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    const response = await youtubeAnalytics.reports.query({
      ids: 'channel==MINE',
      startDate,
      endDate,
      metrics: 'impressions,impressionsClickThroughRate',
      dimensions: 'video',
      filters: `video==${videoId}`,
    });

    const row = response.data.rows?.[0];
    if (!row) return null;

    return {
      impressions: row[1],
      ctr: (row[2] * 100).toFixed(2), // Convert to percentage
    };
  } catch (err) {
    return null;
  }
}

async function run() {
  if (!await fs.pathExists(ANALYTICS_FILE)) {
    console.log('No uploads tracked yet. Run the pipeline first.');
    process.exit(0);
  }

  const analytics = await fs.readJson(ANALYTICS_FILE);
  if (!analytics.uploads?.length) {
    console.log('No uploads to analyse yet.');
    process.exit(0);
  }

  const auth = getOAuth2Client();
  const now = new Date();

  console.log('\n📊 CHANNEL ANALYTICS REPORT\n');
  console.log(`Generated: ${now.toLocaleString('en-GB')}`);
  console.log(`Total uploads tracked: ${analytics.uploads.length}\n`);

  const results = { winners: [], fixContent: [], fixPackaging: [], shelve: [], monitor: [] };

  for (const upload of analytics.uploads) {
    const uploadedAt = new Date(upload.uploadedAt);
    const hoursOld = (now - uploadedAt) / (1000 * 60 * 60);

    if (hoursOld < 48) {
      console.log(`⏳ "${upload.title}" — too early (${Math.round(hoursOld)}h old, need 48h)`);
      continue;
    }

    console.log(`\n📹 "${upload.title}"`);
    console.log(`   Uploaded: ${uploadedAt.toLocaleDateString('en-GB')}`);
    console.log(`   URL: ${upload.videoUrl}`);

    const [perf, ctrData] = await Promise.all([
      getVideoAnalytics(upload.videoId, auth),
      getVideoCTR(upload.videoId, auth),
    ]);

    let ctr = null;
    let avdPercent = null;

    if (ctrData) {
      ctr = parseFloat(ctrData.ctr);
      console.log(`   Impressions: ${ctrData.impressions?.toLocaleString()}`);
      console.log(`   CTR: ${ctr}%`);
    }
    if (perf) {
      avdPercent = parseFloat(perf.avgViewPercentage?.toFixed(1));
      console.log(`   Views: ${perf.views?.toLocaleString()}`);
      console.log(`   AVD: ${Math.round(perf.avgViewDurationSeconds / 60)}min ${perf.avgViewDurationSeconds % 60}s (${avdPercent}%)`);
    }

    if (ctr !== null && avdPercent !== null) {
      const classification = classifyVideo(ctr, avdPercent);
      console.log(`\n   ${classification.emoji} ${classification.status}: ${classification.action}`);

      // Early-warning: flag low CTR within first 24–48h window for metadata swap
      if (hoursOld >= 24 && hoursOld < 72 && ctr < 4) {
        console.log(`   ⚠️  LOW CTR ALERT: ${ctr}% at ${Math.round(hoursOld)}h — consider swapping to variant title/thumbnail`);
      }

      if (perf?.subscribersGained) console.log(`   Subscribers gained: ${perf.subscribersGained}`);
      if (perf?.trafficSources && Object.keys(perf.trafficSources).length) {
        const topSources = Object.entries(perf.trafficSources).sort((a, b) => b[1] - a[1]).slice(0, 3);
        console.log(`   Traffic: ${topSources.map(([s, p]) => `${s}(${p}%)`).join(', ')}`);
      }

      // Update record — store full enriched metrics
      upload.metrics = {
        ctr,
        avgViewPercentage: avdPercent,
        views: perf?.views,
        minutesWatched: perf?.minutesWatched,
        avgViewDurationSeconds: perf?.avgViewDurationSeconds,
        subscribersGained: perf?.subscribersGained || 0,
        trafficSources: perf?.trafficSources || {},
        impressions: ctrData?.impressions,
        status: classification.status,
        lastChecked: now.toISOString(),
      };

      // Bucket for summary
      const bucket = classification.status === 'WINNER' ? 'winners'
        : classification.status === 'FIX_CONTENT' ? 'fixContent'
        : classification.status === 'FIX_PACKAGING' ? 'fixPackaging'
        : classification.status === 'SHELVE' ? 'shelve' : 'monitor';
      results[bucket].push(upload.title);
    } else {
      console.log('   ⚠️  Analytics API returned no data — check YouTube Analytics is enabled');
    }
  }

  // Save updated analytics
  await fs.writeJson(ANALYTICS_FILE, analytics, { spaces: 2 });

  // Print action summary
  console.log('\n\n📋 ACTION SUMMARY\n');
  if (results.winners.length) {
    console.log('🏆 WINNERS — Make 5 more like these:');
    results.winners.forEach(t => console.log(`   • ${t}`));
  }
  if (results.fixContent.length) {
    console.log('\n✏️  FIX CONTENT — Rewrite middle sections:');
    results.fixContent.forEach(t => console.log(`   • ${t}`));
  }
  if (results.fixPackaging.length) {
    console.log('\n🖼️  FIX PACKAGING — Retest thumbnail + title:');
    results.fixPackaging.forEach(t => console.log(`   • ${t}`));
  }
  if (results.shelve.length) {
    console.log('\n❌ SHELVE — Do not repeat:');
    results.shelve.forEach(t => console.log(`   • ${t}`));
  }

  // Update playbook with learnings — feeds back into script-gen and seo-gen
  await updatePlaybook(analytics);
}

async function updatePlaybook(analytics) {
  const playbookPath = path.join(DATA_DIR, 'playbook.json');
  const measured = analytics.uploads.filter(u => u.metrics?.status && u.metrics.status !== 'pending');

  if (measured.length < 5) {
    await fs.writeJson(playbookPath, {
      generatedAt: new Date().toISOString(),
      sampleSize: measured.length,
      hasEnoughData: false,
      message: `Need ${5 - measured.length} more videos with 48h+ metrics to start learning.`,
    }, { spaces: 2 });
    return;
  }

  const good = measured.filter(u => ['WINNER', 'GOOD'].includes(u.metrics.status));
  const winners = measured.filter(u => u.metrics.status === 'WINNER');

  // Best hook type by avg CTR
  const hookCTR = {};
  const hookCount = {};
  for (const u of good) {
    if (u.hookType && u.metrics.ctr) {
      hookCTR[u.hookType] = (hookCTR[u.hookType] || 0) + parseFloat(u.metrics.ctr);
      hookCount[u.hookType] = (hookCount[u.hookType] || 0) + 1;
    }
  }
  const hookAvg = Object.fromEntries(
    Object.entries(hookCTR).map(([k, v]) => [k, v / hookCount[k]])
  );
  const bestHookType = Object.entries(hookAvg).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  // Best format by avg CTR
  const formatCTR = {};
  const formatCount = {};
  for (const u of good) {
    if (u.videoFormat && u.metrics.ctr) {
      formatCTR[u.videoFormat] = (formatCTR[u.videoFormat] || 0) + parseFloat(u.metrics.ctr);
      formatCount[u.videoFormat] = (formatCount[u.videoFormat] || 0) + 1;
    }
  }
  const formatAvg = Object.fromEntries(
    Object.entries(formatCTR).map(([k, v]) => [k, v / formatCount[k]])
  );
  const bestFormat = Object.entries(formatAvg).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  // Best pillar by avg CTR
  const pillarCTR = {};
  const pillarCount = {};
  for (const u of good) {
    if (u.pillar && u.metrics.ctr) {
      pillarCTR[u.pillar] = (pillarCTR[u.pillar] || 0) + parseFloat(u.metrics.ctr);
      pillarCount[u.pillar] = (pillarCount[u.pillar] || 0) + 1;
    }
  }
  const pillarAvg = Object.fromEntries(
    Object.entries(pillarCTR).map(([k, v]) => [k, v / pillarCount[k]])
  );
  const bestPillar = Object.entries(pillarAvg).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  // Worst pillar (most shelved)
  const shelved = measured.filter(u => u.metrics.status === 'SHELVE');
  const shelvedPillars = {};
  for (const u of shelved) if (u.pillar) shelvedPillars[u.pillar] = (shelvedPillars[u.pillar] || 0) + 1;
  const worstPillar = Object.entries(shelvedPillars).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  // Avg CTR across channel
  const ctrs = measured.map(u => parseFloat(u.metrics.ctr)).filter(Boolean);
  const avgCTR = ctrs.length ? (ctrs.reduce((a, b) => a + b, 0) / ctrs.length).toFixed(2) : null;

  // Avg AVD
  const avds = measured.map(u => parseFloat(u.metrics.avgViewPercentage)).filter(Boolean);
  const avgAVD = avds.length ? (avds.reduce((a, b) => a + b, 0) / avds.length).toFixed(1) : null;

  const actionableRules = [];
  if (bestHookType) actionableRules.push(`Hook type "${bestHookType}" produces the highest CTR on this channel — use it first`);
  if (bestFormat) actionableRules.push(`Format "${bestFormat}" outperforms others — increase its frequency`);
  if (bestPillar) actionableRules.push(`Pillar "${bestPillar}" drives the most growth — prioritise its topics`);
  if (worstPillar) actionableRules.push(`Pillar "${worstPillar}" has the most shelved videos — reduce frequency`);
  if (avgCTR) actionableRules.push(`Channel CTR average: ${avgCTR}% — ${parseFloat(avgCTR) >= 5 ? 'above benchmark, maintain current approach' : 'below 5% benchmark — prioritise thumbnail redesign'}`);
  if (avgAVD) actionableRules.push(`Channel AVD average: ${avgAVD}% — ${parseFloat(avgAVD) >= 50 ? 'healthy retention' : 'below 50% — tighten script pacing and increase pattern interrupts'}`);

  const playbook = {
    generatedAt: new Date().toISOString(),
    sampleSize: measured.length,
    hasEnoughData: true,
    insights: { bestHookType, bestFormat, bestPillar, worstPillar, avgCTR, avgAVD },
    actionableRules,
    winnerCount: winners.length,
    winnerRate: `${Math.round((winners.length / measured.length) * 100)}%`,
  };

  await fs.writeJson(playbookPath, playbook, { spaces: 2 });
  console.log(`\n📚 Playbook updated — ${measured.length} videos analysed.`);
  actionableRules.forEach(r => console.log(`   • ${r}`));

  // Write research-weights.json so research.js can prioritise proven pillars
  const PILLARS = ['Benefits', 'YoungPro', 'Credit', 'SideHustle', 'Milestones'];
  const pillarWeights = {};
  for (const p of PILLARS) {
    if (p === bestPillar) pillarWeights[p] = 1.4;
    else if (p === worstPillar) pillarWeights[p] = 0.7;
    else pillarWeights[p] = 1.0;
  }
  const researchWeightsPath = path.join(DATA_DIR, 'research-weights.json');
  await fs.writeJson(researchWeightsPath, {
    generatedAt: new Date().toISOString(),
    sampleSize: measured.length,
    pillarWeights,
    note: 'Auto-generated by analytics.js — feeds into research.js topic scoring',
  }, { spaces: 2 });
  console.log(`   Research weights updated: ${JSON.stringify(pillarWeights)}`);
}

run().catch(console.error);
