/**
 * learn.js
 * Analyses all video performance data and extracts what is working vs failing.
 * Uses Claude Haiku to find patterns in winner vs loser titles.
 * Writes data/playbook.json — injected into every future script and SEO generation.
 * Run: node scripts/learn.js
 * Scheduled: weekly via PM2 (after analytics pull)
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const MIN_VIDEOS_FOR_LEARNING = 5; // Need at least this many with metrics to draw conclusions

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Grouping helpers ────────────────────────────────────────────────────────

function avgOf(arr, key) {
  const valid = arr.filter(v => v[key] != null && !isNaN(v[key]));
  if (!valid.length) return null;
  return parseFloat((valid.reduce((s, v) => s + v[key], 0) / valid.length).toFixed(2));
}

function groupBy(arr, keyFn) {
  return arr.reduce((acc, item) => {
    const key = keyFn(item);
    if (!key) return acc;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});
}

function statsForGroup(videos) {
  return {
    count: videos.length,
    avgCtr: avgOf(videos, 'ctr'),
    avgAvd: avgOf(videos, 'avgViewPercentage'),
    avgViews: avgOf(videos, 'views'),
    avgSubscribers: avgOf(videos, 'subscribersGained'),
    winners: videos.filter(v => (v.ctr || 0) >= 8 && (v.avgViewPercentage || 0) >= 50).length,
  };
}

function lengthBucket(seconds) {
  if (!seconds) return null;
  const mins = seconds / 60;
  if (mins < 3) return 'under-3min';
  if (mins < 6) return '3-6min';
  if (mins < 9) return '6-9min';
  if (mins < 12) return '9-12min';
  return 'over-12min';
}

function bestKey(statsObj) {
  // Return the key with highest avgCtr (min 3 videos for significance)
  return Object.entries(statsObj)
    .filter(([, s]) => s.count >= 3 && s.avgCtr != null)
    .sort((a, b) => b[1].avgCtr - a[1].avgCtr)[0]?.[0] || null;
}

// ─── Claude pattern analysis ─────────────────────────────────────────────────

async function analysePatterns(winners, losers) {
  if (winners.length < 2 || losers.length < 2) return [];

  const winnerTitles = winners.map(v => `"${v.title}" (CTR:${v.ctr}%, AVD:${v.avgViewPercentage}%)`).join('\n');
  const loserTitles = losers.map(v => `"${v.title}" (CTR:${v.ctr}%, AVD:${v.avgViewPercentage}%)`).join('\n');

  const prompt = `You are analysing YouTube video performance data for a UK personal finance channel.

WINNER videos (high CTR + high Average View Duration):
${winnerTitles}

UNDERPERFORMER videos (low CTR or low AVD):
${loserTitles}

Analyse the patterns. What specific differences in title structure, word choice, emotional triggers, specificity, or topic framing separate the winners from the underperformers?

Give exactly 6 specific, actionable rules as a JSON array of strings. Each rule should be something the channel can apply to EVERY future video.

Example format:
["Rule 1: ...", "Rule 2: ...", ...]

Return only the JSON array, no other text.`;

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 600,
    messages: [{ role: 'user', content: prompt }],
  });

  try {
    let text = message.content[0].text.trim();
    text = text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
    return JSON.parse(text);
  } catch {
    return [];
  }
}

async function identifyCloneTargets(winners) {
  return winners.map(v => ({
    slug: v.slug,
    title: v.title,
    pillar: v.pillar,
    hookType: v.hookType,
    titleFormula: v.titleFormula,
    ctr: v.ctr,
    avgViewPercentage: v.avgViewPercentage,
    views: v.views,
    subscribersGained: v.subscribersGained,
    cloneReason: `CTR ${v.ctr}% + AVD ${v.avgViewPercentage}% — replicate this formula immediately`,
  }));
}

// ─── Traffic source insights ─────────────────────────────────────────────────

function analyseTrafficTrend(videos) {
  const searchPcts = videos.filter(v => v.trafficSources?.YT_SEARCH).map(v => v.trafficSources.YT_SEARCH);
  const suggestedPcts = videos.filter(v => v.trafficSources?.SUGGESTED_VIDEO).map(v => v.trafficSources.SUGGESTED_VIDEO);
  const avgSearch = searchPcts.length ? Math.round(searchPcts.reduce((s, v) => s + v, 0) / searchPcts.length) : null;
  const avgSuggested = suggestedPcts.length ? Math.round(suggestedPcts.reduce((s, v) => s + v, 0) / suggestedPcts.length) : null;
  return { avgSearchPct: avgSearch, avgSuggestedPct: avgSuggested };
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n🧠 LEARNING ENGINE — Analysing channel performance...\n');

  const analyticsPath = path.join(DATA_DIR, 'analytics.json');
  if (!await fs.pathExists(analyticsPath)) {
    console.log('No analytics data yet. Run the pipeline and wait 48h for metrics.');
    process.exit(0);
  }

  const analytics = await fs.readJson(analyticsPath);
  const allUploads = analytics.uploads || [];

  // Only work with videos that have real metrics
  const withMetrics = allUploads.filter(u =>
    u.metrics?.ctr != null && u.metrics?.avgViewPercentage != null
  ).map(u => ({
    ...u,
    ctr: parseFloat(u.metrics.ctr),
    avgViewPercentage: parseFloat(u.metrics.avgViewPercentage),
    views: u.metrics.views || 0,
    subscribersGained: u.metrics.subscribersGained || 0,
    trafficSources: u.metrics.trafficSources || {},
  }));

  console.log(`Videos with metrics: ${withMetrics.length} / ${allUploads.length} total`);

  if (withMetrics.length < MIN_VIDEOS_FOR_LEARNING) {
    console.log(`Need at least ${MIN_VIDEOS_FOR_LEARNING} videos with metrics to learn. Keep uploading.`);
    const playbook = {
      generatedAt: new Date().toISOString(),
      sampleSize: withMetrics.length,
      hasEnoughData: false,
      message: `Need ${MIN_VIDEOS_FOR_LEARNING - withMetrics.length} more videos with 48h+ metrics to start learning.`,
    };
    await fs.writeJson(path.join(DATA_DIR, 'playbook.json'), playbook, { spaces: 2 });
    process.exit(0);
  }

  // ── Quantitative grouping ──────────────────────────────────────────────────

  const winners = withMetrics.filter(v => v.ctr >= 8 && v.avgViewPercentage >= 50);
  const losers = withMetrics.filter(v => v.ctr < 3 && v.avgViewPercentage < 30);

  console.log(`Winners (CTR≥8% + AVD≥50%): ${winners.length}`);
  console.log(`Underperformers (CTR<3% + AVD<30%): ${losers.length}\n`);

  // Group by each variable
  const pillarGroups = groupBy(withMetrics, v => v.pillar);
  const hookGroups = groupBy(withMetrics, v => v.hookType);
  const formulaGroups = groupBy(withMetrics, v => v.titleFormula);
  const lengthGroups = groupBy(withMetrics, v => lengthBucket(v.metrics?.avgViewDurationSeconds));
  const typeGroups = groupBy(withMetrics, v => v.isShort ? 'Shorts' : 'LongForm');

  const pillarStats = Object.fromEntries(Object.entries(pillarGroups).map(([k, v]) => [k, statsForGroup(v)]));
  const hookStats = Object.fromEntries(Object.entries(hookGroups).map(([k, v]) => [k, statsForGroup(v)]));
  const titleFormulaStats = Object.fromEntries(Object.entries(formulaGroups).map(([k, v]) => [k, statsForGroup(v)]));
  const lengthStats = Object.fromEntries(Object.entries(lengthGroups).map(([k, v]) => [k, statsForGroup(v)]));
  const typeStats = Object.fromEntries(Object.entries(typeGroups).map(([k, v]) => [k, statsForGroup(v)]));

  const trafficInsights = analyseTrafficTrend(withMetrics);

  // ── Claude qualitative analysis ────────────────────────────────────────────

  console.log('🤖 Asking Claude to analyse title patterns...');
  const patternRules = await analysePatterns(winners, losers);

  // ── Generate hard rules from quantitative data ─────────────────────────────

  const quantRules = [];

  const bestPillar = bestKey(pillarStats);
  if (bestPillar && pillarStats[bestPillar]?.avgCtr) {
    const overallAvgCtr = avgOf(withMetrics, 'ctr');
    const lift = pillarStats[bestPillar].avgCtr - overallAvgCtr;
    if (lift > 0.5) quantRules.push(`Prioritise ${bestPillar} pillar — ${lift.toFixed(1)}% higher CTR than channel average`);
  }

  const bestHook = bestKey(hookStats);
  if (bestHook) quantRules.push(`Use ${bestHook} hooks — highest avg CTR (${hookStats[bestHook]?.avgCtr}%) of all hook types tested`);

  const bestFormula = bestKey(titleFormulaStats);
  if (bestFormula) quantRules.push(`${bestFormula} title formula outperforms others — avg CTR ${titleFormulaStats[bestFormula]?.avgCtr}%`);

  const bestLength = bestKey(lengthStats);
  if (bestLength) quantRules.push(`${bestLength} videos get highest retention — keep videos in this range`);

  const longFormStats = typeStats['LongForm'];
  const shortsStats = typeStats['Shorts'];
  if (longFormStats?.avgCtr && shortsStats?.avgAvd) {
    quantRules.push(`Shorts avg AVD: ${shortsStats.avgAvd}% | Long-form avg CTR: ${longFormStats.avgCtr}%`);
  }

  if (trafficInsights.avgSearchPct) {
    const dominant = trafficInsights.avgSearchPct > 50 ? 'Search' : 'Suggested';
    quantRules.push(`Traffic is ${trafficInsights.avgSearchPct}% search-driven — ${dominant === 'Search' ? 'keep optimising titles for search intent' : 'algorithm is distributing — push for more upload velocity'}`);
  }

  const allRules = [...quantRules, ...patternRules].filter(Boolean);

  // ── Clone targets ──────────────────────────────────────────────────────────

  const cloneTargets = await identifyCloneTargets(
    winners.sort((a, b) => (b.ctr + b.avgViewPercentage / 10) - (a.ctr + a.avgViewPercentage / 10)).slice(0, 5)
  );

  // ── Write playbook ─────────────────────────────────────────────────────────

  const playbook = {
    generatedAt: new Date().toISOString(),
    sampleSize: withMetrics.length,
    hasEnoughData: true,
    insights: {
      bestPillar,
      bestHookType: bestKey(hookStats),
      bestTitleFormula: bestKey(titleFormulaStats),
      optimalLengthBucket: bestLength,
      shortsOutperformLongForm: (shortsStats?.avgCtr || 0) > (longFormStats?.avgCtr || 0),
      avgChannelCtr: avgOf(withMetrics, 'ctr'),
      avgChannelAvd: avgOf(withMetrics, 'avgViewPercentage'),
      trafficInsights,
    },
    pillarStats,
    hookStats,
    titleFormulaStats,
    lengthStats,
    typeStats,
    actionableRules: allRules,
    cloneTargets,
    winnerCount: winners.length,
    loserCount: losers.length,
  };

  await fs.writeJson(path.join(DATA_DIR, 'playbook.json'), playbook, { spaces: 2 });

  // ── Print summary ──────────────────────────────────────────────────────────

  console.log('\n📚 PLAYBOOK UPDATED\n');
  console.log(`Sample: ${withMetrics.length} videos | Winners: ${winners.length} | Underperformers: ${losers.length}`);
  console.log(`\nTop insights:`);
  allRules.forEach((r, i) => console.log(`  ${i + 1}. ${r}`));

  if (cloneTargets.length) {
    console.log(`\n🎯 Clone targets (make more of these NOW):`);
    cloneTargets.forEach(t => console.log(`  • "${t.title}" — CTR ${t.ctr}%, AVD ${t.avgViewPercentage}%`));
  }

  console.log('\n✅ Playbook saved to data/playbook.json');
  console.log('   All future scripts and SEO will use these learnings.\n');
}

run().catch(console.error);
