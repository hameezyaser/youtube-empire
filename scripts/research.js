/**
 * research.js
 * Pulls competitor top videos, scores topic gaps, outputs prioritised queue.
 * Run: node scripts/research.js
 */

import 'dotenv/config';
import { google } from 'googleapis';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

const youtube = google.youtube({ version: 'v3', auth: process.env.YOUTUBE_API_KEY });

// Competitor channels to monitor
const COMPETITORS = [
  { id: 'UCQpPo9BNwezg54N9hMFQp6Q', name: 'Nischa' },
  { id: 'UCjPR68IfHV0aY9s6cF5u0uQ', name: 'DamienTalksMoney' },
  { id: 'UCLXQalldcm6gMYMQfLMliww', name: 'JamesShack' },
  { id: 'UC9OIwUcx-Uss7xj7s1P5XGw', name: 'PensionCraft' },
  { id: 'UC2DCjFH0taLx6MB4a3pbLmQ', name: 'TobyNewbatt' },
  { id: 'UCuCL2wCePWeblnWDnNjoy-g', name: 'PrinciplesPersonalFinance' },
  { id: 'UC9kjfIm_T1zcevv6L1_HeAw', name: 'UKMoneyWisdom' },
];

// High-priority topic seeds with base demand scores
const TOPIC_SEEDS = [
  // Pillar 1: Benefits & Entitlements
  { topic: 'Universal Credit UK entitlement calculator how much', pillar: 'Benefits', demandScore: 9 },
  { topic: 'Child Benefit UK claim high income trap', pillar: 'Benefits', demandScore: 9 },
  { topic: 'Council tax 25% single person discount renters', pillar: 'Benefits', demandScore: 8 },
  { topic: 'Free childcare hours UK who qualifies 2025', pillar: 'Benefits', demandScore: 9 },
  { topic: 'Pension credit UK low income', pillar: 'Benefits', demandScore: 8 },
  { topic: 'Free NHS prescriptions dental who qualifies UK', pillar: 'Benefits', demandScore: 8 },
  // Pillar 2: Young Professional
  { topic: 'First job financial checklist UK salary', pillar: 'YoungPro', demandScore: 9 },
  { topic: 'Salary sacrifice workplace pension free money UK', pillar: 'YoungPro', demandScore: 9 },
  { topic: 'Student loan plan 2 should you overpay UK', pillar: 'YoungPro', demandScore: 8 },
  { topic: 'State pension NI record gaps how to fill UK', pillar: 'YoungPro', demandScore: 8 },
  // Pillar 3: Debt & Credit
  { topic: 'How UK credit score works Experian TransUnion', pillar: 'Credit', demandScore: 9 },
  { topic: 'Build credit from scratch UK no credit history', pillar: 'Credit', demandScore: 9 },
  { topic: 'Buy now pay later credit score damage UK', pillar: 'Credit', demandScore: 8 },
  // Pillar 4: Side Hustle Tax
  { topic: 'Self assessment tax return UK beginner guide', pillar: 'SideHustle', demandScore: 9 },
  { topic: '1000 trading allowance HMRC side hustle', pillar: 'SideHustle', demandScore: 9 },
  { topic: 'Vinted eBay Etsy seller tax UK what you owe HMRC', pillar: 'SideHustle', demandScore: 9 },
  // Pillar 5: Life Milestones
  { topic: 'Getting married financial checklist UK joint finances', pillar: 'Milestones', demandScore: 8 },
  { topic: 'Having a baby financial checklist UK maternity pay', pillar: 'Milestones', demandScore: 9 },
  { topic: 'Financial mistakes 30s UK what to do with money', pillar: 'Milestones', demandScore: 8 },
];

async function getCompetitorVideos(channelId, channelName) {
  try {
    const searchRes = await youtube.search.list({
      part: ['snippet'],
      channelId,
      order: 'date',
      type: ['video'],
      maxResults: 20,
      publishedAfter: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const items = searchRes.data.items || [];
    if (!items.length) return [];

    // Batch-fetch view counts for all videos
    const ids = items.map(i => i.id.videoId).filter(Boolean);
    const statsRes = await youtube.videos.list({ part: ['statistics'], id: ids });
    const statsMap = {};
    for (const v of statsRes.data.items || []) {
      statsMap[v.id] = parseInt(v.statistics?.viewCount || '0', 10);
    }

    const videos = items.map(item => ({
      title: item.snippet.title,
      videoId: item.id.videoId,
      publishedAt: item.snippet.publishedAt,
      channel: channelName,
      views: statsMap[item.id.videoId] || 0,
    }));

    // Calculate outlier score: video views / channel median
    const viewCounts = videos.map(v => v.views).filter(v => v > 0).sort((a, b) => a - b);
    const median = viewCounts.length
      ? viewCounts[Math.floor(viewCounts.length / 2)]
      : 1;

    for (const v of videos) {
      v.outlierScore = median > 0 ? Math.round((v.views / median) * 10) / 10 : 0;
    }

    console.log(`  ✓ ${channelName}: ${videos.length} videos | median ${median.toLocaleString()} views`);
    return videos;
  } catch (err) {
    console.error(`  ✗ ${channelName}: ${err.message}`);
    return [];
  }
}

async function scoreTopicCoverage(topicSeed, competitorVideos) {
  const keywords = topicSeed.topic.toLowerCase().split(' ');

  // Find competitor videos that match this topic
  const matchingVideos = competitorVideos.filter(v =>
    keywords.some(kw => kw.length > 4 && v.title.toLowerCase().includes(kw))
  );
  const coverageCount = matchingVideos.length;

  // Outlier multiplier: if matching videos have high outlier scores, the topic has proven demand
  // If no matching videos (UNCOVERED), assume neutral demand (multiplier = 1.0)
  let outlierMultiplier = 1.0;
  if (matchingVideos.length > 0) {
    const maxOutlier = Math.max(...matchingVideos.map(v => v.outlierScore || 0));
    if (maxOutlier >= 3.0) outlierMultiplier = 1.8;       // viral proof — strong boost
    else if (maxOutlier >= 1.5) outlierMultiplier = 1.4;  // outlier threshold — moderate boost
    else if (maxOutlier < 0.5) outlierMultiplier = 0.7;   // underperforming topic — reduce
  }

  // Apply performance weights from analytics feedback if available
  let demandBoost = 1.0;
  try {
    const weights = await fs.readJson(path.join(DATA_DIR, 'research-weights.json'));
    demandBoost = weights.pillarWeights?.[topicSeed.pillar] || 1.0;
  } catch { /* no weights file yet — ignore */ }

  const gapScore = topicSeed.demandScore * (1 - Math.min(coverageCount / 10, 0.8)) * outlierMultiplier * demandBoost;

  const topOutlier = matchingVideos.length > 0
    ? Math.max(...matchingVideos.map(v => v.outlierScore || 0))
    : null;

  const coveredBy = matchingVideos
    .sort((a, b) => (b.outlierScore || 0) - (a.outlierScore || 0))
    .map(v => `${v.channel}: "${v.title}" (${v.outlierScore}x outlier, ${v.views?.toLocaleString()} views)`)
    .slice(0, 3);

  return {
    ...topicSeed,
    coverageCount,
    coveredBy,
    topOutlierScore: topOutlier,
    outlierMultiplier,
    gapScore: Math.round(gapScore * 10) / 10,
    status: coverageCount === 0 ? 'UNCOVERED' : coverageCount < 3 ? 'LIGHT' : 'SATURATED',
  };
}

async function generateTopicAngles(topic) {
  // Generate 5 specific video angle variations per topic
  const baseAngles = {
    'Benefits': [
      `The ${topic.topic} — Most People Miss This`,
      `You're Probably Owed Money: ${topic.topic}`,
      `${topic.topic} — Full 2025 Guide`,
      `How to Check if You're Entitled to ${topic.topic}`,
      `${topic.topic} — The Government Isn't Advertising This`,
    ],
    'YoungPro': [
      `Nobody Told Me This About ${topic.topic}`,
      `${topic.topic} — Do This in Your First Month`,
      `The ${topic.topic} Mistake That Costs You Thousands`,
      `Everything You Need to Know About ${topic.topic}`,
      `${topic.topic} — The Complete Beginner's Guide`,
    ],
    'Credit': [
      `${topic.topic} — The Truth Nobody Explains`,
      `How to Fix ${topic.topic} in 6 Months`,
      `${topic.topic} — I Tested This for 90 Days`,
      `The Fastest Way to Improve ${topic.topic}`,
      `${topic.topic} Mistakes Costing You Thousands`,
    ],
    'SideHustle': [
      `HMRC Warning: ${topic.topic}`,
      `${topic.topic} — What They Don't Tell You`,
      `${topic.topic} — Complete 2025 Guide`,
      `The ${topic.topic} Loophole Most People Miss`,
      `${topic.topic} — Don't Get Caught Out`,
    ],
    'Milestones': [
      `${topic.topic} — Do This Before Anything Else`,
      `The ${topic.topic} Checklist Nobody Gives You`,
      `${topic.topic} — 10 Things to Sort Immediately`,
      `Most People Get ${topic.topic} Wrong — Here's What to Do`,
      `${topic.topic} — The Money Guide You Actually Need`,
    ],
  };
  return baseAngles[topic.pillar] || [`${topic.topic} — Complete UK Guide`];
}

async function run() {
  console.log('\n🔍 RESEARCH ENGINE — UK Personal Finance\n');
  await fs.ensureDir(DATA_DIR);
  await fs.ensureDir(path.join(DATA_DIR, 'scripts'));
  await fs.ensureDir(path.join(DATA_DIR, 'audio'));
  await fs.ensureDir(path.join(DATA_DIR, 'videos'));
  await fs.ensureDir(path.join(DATA_DIR, 'thumbnails'));
  await fs.ensureDir(path.join(DATA_DIR, 'seo'));

  // Step 1: Pull competitor videos
  console.log('📡 Pulling competitor recent videos...');
  const allVideos = [];
  for (const competitor of COMPETITORS) {
    const videos = await getCompetitorVideos(competitor.id, competitor.name);
    allVideos.push(...videos);
  }

  // Step 2: Score each topic seed against competitor coverage
  console.log('\n📊 Scoring topic gaps...');
  const scoredTopics = [];
  for (const seed of TOPIC_SEEDS) {
    const scored = await scoreTopicCoverage(seed, allVideos);
    const angles = await generateTopicAngles(scored);
    scoredTopics.push({ ...scored, suggestedAngles: angles });
  }

  // Step 3: Sort by gap score (highest opportunity first)
  scoredTopics.sort((a, b) => b.gapScore - a.gapScore);

  // Step 4: Output top 10 as queue, preserving any trend-scout topics already at the top
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  let trendingPreserved = [];
  if (await fs.pathExists(queuePath)) {
    const existing = await fs.readJson(queuePath);
    trendingPreserved = (existing.topOpportunities || []).filter(t => t.source);
  }

  const researchTopics = scoredTopics.slice(0, 10).map((t, i) => ({
    rank: i + 1,
    topic: t.topic,
    pillar: t.pillar,
    gapScore: t.gapScore,
    status: t.status,
    coverageCount: t.coverageCount,
    coveredBy: t.coveredBy,
    topOutlierScore: t.topOutlierScore,
    outlierMultiplier: t.outlierMultiplier,
    suggestedAngles: t.suggestedAngles,
    slug: t.topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
  }));

  const queue = {
    generatedAt: new Date().toISOString(),
    totalCompetitorVideosAnalysed: allVideos.length,
    topOpportunities: [...trendingPreserved, ...researchTopics],
  };

  await fs.writeJson(queuePath, queue, { spaces: 2 });

  // Print results
  console.log('\n🏆 TOP 10 OPPORTUNITIES\n');
  queue.topOpportunities.forEach(t => {
    const indicator = t.status === 'UNCOVERED' ? '🟢' : t.status === 'LIGHT' ? '🟡' : '🔴';
    const outlierTag = t.topOutlierScore !== null
      ? ` | Outlier: ${t.topOutlierScore}x${t.outlierMultiplier > 1 ? ' ↑' : t.outlierMultiplier < 1 ? ' ↓' : ''}`
      : ' | Outlier: no data';
    console.log(`${indicator} #${t.rank} [${t.pillar}] ${t.topic}`);
    console.log(`   Gap Score: ${t.gapScore}/10 | Coverage: ${t.coverageCount} competitors${outlierTag}`);
    console.log(`   Best angle: "${t.suggestedAngles[0]}"`);
    console.log('');
  });

  console.log(`✅ Queue saved to ${queuePath}`);
  console.log(`\nNext step: node scripts/script-gen.js\n`);

  return queue;
}

run().catch(console.error);
