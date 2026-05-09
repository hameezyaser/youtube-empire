/**
 * trend-scout.js
 * Finds real-time viral opportunities from Reddit, YouTube, and Google autocomplete.
 * Runs every 4 hours via PM2. Injects high-signal topics into the priority queue.
 * Run: node scripts/trend-scout.js
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

const YT_API_KEY = process.env.YOUTUBE_API_KEY;
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// UK finance subreddits to monitor (AskUK removed — general discussion, off-niche)
const SUBREDDITS = ['UKPersonalFinance', 'FIREUK', 'UKInvesting'];

// Seed terms for YouTube autocomplete and search
const SEED_TERMS = [
  'UK benefits 2026', 'HMRC tax 2026', 'ISA UK', 'Universal Credit',
  'UK pension', 'UK side hustle tax', 'council tax reduction', 'child benefit',
  'UK credit score', 'salary sacrifice UK', 'state pension gaps',
];

// Pillars to map topics to
const PILLAR_KEYWORDS = {
  Benefits: ['benefit', 'universal credit', 'council tax', 'child benefit', 'pension credit', 'hmrc claim', 'free childcare', 'nhs'],
  YoungPro: ['first job', 'salary sacrifice', 'student loan', 'workplace pension', 'isa', 'national insurance', 'payslip'],
  Credit: ['credit score', 'credit card', 'experian', 'equifax', 'debt', 'buy now pay later', 'bnpl', 'loan'],
  SideHustle: ['hmrc', 'self assessment', 'vinted', 'ebay', 'etsy', 'sole trader', 'self employed', 'tax return', 'trading allowance'],
  Milestones: ['marriage', 'baby', 'maternity', 'inheritance', 'house', 'mortgage', 'turning 30', 'retire'],
};

function guessPillar(text) {
  const lower = text.toLowerCase();
  for (const [pillar, keywords] of Object.entries(PILLAR_KEYWORDS)) {
    if (keywords.some(k => lower.includes(k))) return pillar;
  }
  return null; // null = off-topic, will be filtered out
}

function isFinanceRelevant(text) {
  return guessPillar(text) !== null;
}

function slugify(text) {
  return text
    .replace(/&amp;/g, 'and').replace(/&quot;/g, '').replace(/&#39;/g, 's')
    .replace(/&[a-z]+;/gi, '')  // strip any remaining HTML entities
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

function isEnglish(text) {
  // Reject titles containing non-Latin script characters (Urdu, Arabic, Hindi, etc.)
  return !/[؀-ۿݐ-ݿऀ-ॿ一-鿿]/.test(text);
}

async function fetchRedditTrends() {
  const findings = [];
  for (const sub of SUBREDDITS) {
    try {
      const res = await fetch(`https://www.reddit.com/r/${sub}/hot.json?limit=20`, {
        headers: { 'User-Agent': 'youtube-empire-bot/1.0' },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const posts = data?.data?.children || [];

      for (const post of posts) {
        const { title, score, num_comments, url, created_utc } = post.data;
        const ageHours = (Date.now() / 1000 - created_utc) / 3600;
        if (ageHours > 48) continue; // Only last 48h

        const engagementScore = Math.min(10, Math.round((score + num_comments * 3) / 100));
        if (engagementScore < 3) continue;

        if (!isFinanceRelevant(title)) continue; // Skip off-topic posts

        findings.push({
          source: `reddit:${sub}`,
          title: title.slice(0, 120),
          engagementScore,
          ageHours: Math.round(ageHours),
          url,
        });
      }
    } catch {
      // Silent — don't crash if one subreddit is unavailable
    }
  }
  return findings;
}

async function fetchYouTubeTrends() {
  if (!YT_API_KEY) return [];
  const findings = [];

  for (const term of SEED_TERMS.slice(0, 4)) { // Limit API calls
    try {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(term)}&type=video&order=viewCount&publishedAfter=${sevenDaysAgo}&regionCode=GB&relevanceLanguage=en&maxResults=5&key=${YT_API_KEY}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();

      for (const item of data.items || []) {
        const title = item.snippet.title;
        if (!title) continue;
        findings.push({
          source: 'youtube:trending',
          title: title.slice(0, 120),
          engagementScore: 7, // High-view recent video = strong signal
          channelTitle: item.snippet.channelTitle,
          publishedAt: item.snippet.publishedAt,
        });
      }
    } catch {
      // Silent
    }
    await new Promise(r => setTimeout(r, 300)); // Rate limit buffer
  }
  return findings;
}

async function fetchGoogleTrends() {
  return new Promise((resolve) => {
    const scriptPath = path.join(__dirname, 'trends.py');
    execFile('python', [scriptPath], { timeout: 90000 }, (err, stdout, stderr) => {
      if (err) {
        console.log(`   ⚠️  Google Trends unavailable: ${err.message.split('\n')[0]}`);
        return resolve([]);
      }
      try {
        const data = JSON.parse(stdout.trim());
        const findings = [];
        for (const [seed, queries] of Object.entries(data.rising || {})) {
          for (const query of queries) {
            findings.push({ source: 'google-trends', title: query, engagementScore: 7, seed });
          }
        }
        resolve(findings);
      } catch {
        resolve([]);
      }
    });
  });
}

async function fetchAutocompleteTrends() {
  const findings = [];
  const terms = ['UK personal finance', 'HMRC 2026', 'UK benefits', 'Universal Credit'];

  for (const term of terms) {
    try {
      const url = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(term)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!res.ok) continue;
      const data = await res.json();
      const suggestions = data[1] || [];

      for (const suggestion of suggestions.slice(0, 3)) {
        findings.push({
          source: 'autocomplete',
          title: suggestion,
          engagementScore: 5,
        });
      }
    } catch {
      // Silent
    }
  }
  return findings;
}

function deduplicateAgainstQueue(findings, existingQueue) {
  const existingSlugs = new Set((existingQueue.topOpportunities || []).map(t => t.slug));
  const existingTitles = new Set((existingQueue.topOpportunities || []).map(t => t.topic.toLowerCase()));

  return findings.filter(f => {
    const slug = slugify(f.title);
    if (existingSlugs.has(slug)) return false;
    const titleLower = f.title.toLowerCase();
    return !Array.from(existingTitles).some(t => t.includes(titleLower.slice(0, 20)) || titleLower.includes(t.slice(0, 20)));
  });
}

// ─── AI Topic Evaluator (Claude Haiku) ───────────────────────────────────────
// Evaluates each raw finding before injecting into the queue.
// Filters out off-topic content and surfaces the best angles.

async function evaluateTopicsWithAI(findings) {
  if (!findings.length || !process.env.ANTHROPIC_API_KEY) return findings;

  const topicList = findings.map((f, i) => `${i + 1}. "${f.title}" (source: ${f.source})`).join('\n');

  const prompt = `You are the editorial director of "The Money Brief" — a UK personal finance YouTube channel targeting people earning £25–45K who want plain-English money advice.

Your channel covers: UK benefits & entitlements, young professional finances, credit building, HMRC/side hustle tax, and life milestone money guides.

Evaluate each topic below. For each one, decide:
1. Is this genuinely relevant to a UK personal finance audience? (not general life questions, politics, or lifestyle)
2. Is there a viable 8–12 minute video angle with enough substance?
3. Does it serve the £25–45K earner who wants actionable money advice?
4. Would this perform well as a faceless finance video in 2026?

Topics to evaluate:
${topicList}

Return ONLY valid JSON — an array, one entry per topic in the same order:
[
  {
    "index": 1,
    "keep": true/false,
    "reason": "one line why",
    "refinedAngle": "improved video title if keeping, null if rejecting",
    "pillar": "Benefits|YoungPro|Credit|SideHustle|Milestones or null",
    "editorialScore": 1-10
  }
]`;

  try {
    const message = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1500,
      messages: [{ role: 'user', content: prompt }],
    });

    let raw = message.content[0].text.trim();
    raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
    const evaluations = JSON.parse(raw);

    const filtered = [];
    for (const ev of evaluations) {
      const finding = findings[ev.index - 1];
      if (!finding) continue;
      if (!ev.keep || ev.editorialScore < 6) {
        console.log(`   ✗ AI rejected: "${finding.title}" — ${ev.reason}`);
        continue;
      }
      console.log(`   ✓ AI approved [${ev.editorialScore}/10]: "${ev.refinedAngle || finding.title}"`);
      filtered.push({
        ...finding,
        title: ev.refinedAngle || finding.title,
        pillar: ev.pillar || finding.pillar || 'Benefits',
        editorialScore: ev.editorialScore,
        aiReason: ev.reason,
      });
    }
    return filtered;
  } catch (err) {
    console.warn(`   ⚠️  AI evaluation failed (${err.message}) — using keyword filter as fallback`);
    return findings; // Fall back to the keyword filter already applied upstream
  }
}

async function run() {
  console.log('\n🔍 TREND SCOUT — Scanning for viral opportunities...\n');

  // Load existing queue
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  let existingQueue = { topOpportunities: [] };
  if (await fs.pathExists(queuePath)) {
    existingQueue = await fs.readJson(queuePath);
  }

  // Fetch from all sources in parallel
  const [redditFindings, ytFindings, autocompleteFindings, trendsFindings] = await Promise.all([
    fetchRedditTrends(),
    fetchYouTubeTrends(),
    fetchAutocompleteTrends(),
    fetchGoogleTrends(),
  ]);

  const allFindings = [...redditFindings, ...ytFindings, ...autocompleteFindings, ...trendsFindings];
  console.log(`📊 Raw findings: Reddit(${redditFindings.length}) YT(${ytFindings.length}) Autocomplete(${autocompleteFindings.length}) GoogleTrends(${trendsFindings.length})`);

  // Hard filter: English-only, must match a pillar keyword, no hashtags or emoji titles
  const englishFinanceOnly = allFindings.filter(f => {
    if (!isEnglish(f.title)) { console.log(`   ✗ Non-English: "${f.title.slice(0, 60)}"`); return false; }
    // Reject TikTok-style titles (hashtags or emoji sequences)
    if (/#\w/.test(f.title) || /[\u{1F300}-\u{1FFFF}]/u.test(f.title)) {
      console.log(`   ✗ TikTok/emoji title rejected: "${f.title.slice(0, 60)}"`);
      return false;
    }
    if (!isFinanceRelevant(f.title)) return false;
    return true;
  });

  // AI editorial filter — Claude Haiku evaluates each topic before it enters the queue
  console.log('\n🤖 AI editorial review...');
  const editoriallyApproved = await evaluateTopicsWithAI(englishFinanceOnly);
  console.log(`   ${editoriallyApproved.length}/${allFindings.length} topics approved`);

  // Deduplicate against existing queue
  const newFindings = deduplicateAgainstQueue(editoriallyApproved, existingQueue);

  // Sort by engagement score
  const topFindings = newFindings
    .sort((a, b) => b.engagementScore - a.engagementScore)
    .slice(0, 8);

  // Convert to queue format and inject at top (high priority)
  const injectedTopics = topFindings.map((f, i) => ({
    rank: i + 1,
    topic: f.title,
    slug: slugify(f.title),
    pillar: guessPillar(f.title) || 'Benefits',
    gapScore: Math.min(10, f.engagementScore + 1),
    status: 'TRENDING',
    source: f.source,
    suggestedAngles: [f.title],
    detectedAt: new Date().toISOString(),
  }));

  // Prepend to queue (trending topics go first)
  const updatedQueue = {
    ...existingQueue,
    topOpportunities: [
      ...injectedTopics,
      ...(existingQueue.topOpportunities || []),
    ],
    lastTrendScout: new Date().toISOString(),
  };

  await fs.writeJson(queuePath, updatedQueue, { spaces: 2 });

  // Save scout report
  const scoutReport = {
    scoutedAt: new Date().toISOString(),
    totalFound: allFindings.length,
    newTopicsInjected: injectedTopics.length,
    sources: {
      reddit: redditFindings.length,
      youtube: ytFindings.length,
      autocomplete: autocompleteFindings.length,
    },
    topFindings: topFindings,
  };

  await fs.ensureDir(DATA_DIR);
  await fs.writeJson(path.join(DATA_DIR, 'trend-scout.json'), scoutReport, { spaces: 2 });

  console.log(`\n✅ Injected ${injectedTopics.length} trending topics into queue:`);
  injectedTopics.forEach(t => console.log(`   [${t.gapScore}/10] ${t.topic} (${t.source})`));
  console.log('\nNext pipeline run will pick these up first.\n');
}

run().catch(console.error);
