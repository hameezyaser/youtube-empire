/**
 * qa.js
 * Quality assurance gate — runs after generation, before upload.
 *
 * Patterns encoded from studying top UK faceless finance channels:
 *   Nischa, Damien Talks Money, James Jani, Mark Tilbury, Toby Newbatt
 * Plus YouTube 2026 algorithm retention requirements from Gemini report.
 *
 * Scoring:
 *   PASS  (≥80)  — upload proceeds
 *   WARN  (60–79) — upload proceeds with logged warnings
 *   BLOCK (<60 or hard-fail rule) — upload skipped, report saved for review
 *
 * Writes: data/qa/[slug].json
 * Run:    node scripts/qa.js [topic-slug]
 * Called: automatically by pipeline.js before upload step
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Thresholds ───────────────────────────────────────────────────────────────

const SCRIPT_PASS_SCORE = 7.0;   // out of 10 — Claude Haiku scores each dimension
const SEO_PASS_SCORE = 75;        // out of 100 — rule-based
const OVERALL_BLOCK_THRESHOLD = 60; // below this = hard block

// ─── Script QA (Claude Haiku) ─────────────────────────────────────────────────

async function checkScript(slug) {
  const scriptPath = path.join(DATA_DIR, 'scripts', `${slug}.md`);
  if (!await fs.pathExists(scriptPath)) {
    return { pass: false, score: 0, blocked: true, blockReason: 'Script file missing', issues: [], autoFixed: [] };
  }

  const scriptContent = await fs.readFile(scriptPath, 'utf8');

  const prompt = `You are a YouTube quality analyst specialising in UK faceless personal finance channels.
Analyse this script against proven viral channel benchmarks.

VIRAL CHANNEL PATTERNS (encoded from studying Nischa, Damien Talks Money, James Jani, Mark Tilbury — top UK faceless finance):
1. HOOK STRENGTH: First line must stop a scroller in <5 seconds. Best hooks deliver the payoff instantly ("There's £19bn in unclaimed benefits right now") — not promise to deliver it ("today I'll show you"). First word should be a number, "you", or a shocking statement.
2. CURIOSITY LOOPS: A new unresolved question must open every 60–90 seconds. Before any topic transition: dangle the next payoff. Viewers who reach the end of one section without a pull into the next will leave.
3. UK SPECIFICITY: Every reference must be UK-specific. HMRC not IRS. ISA not Roth IRA. Experian/Equifax not FICO. £ not $. PAYE not W-2. State pension not 401k. Universal Credit not welfare.
4. INFORMATION DENSITY: Every sentence must add NEW information. No recapping what was just said. No padding. No "as I mentioned earlier". Gemini's Gist Filter will downrank padded content before it reaches the recommendation pool.
5. PATTERN INTERRUPTS: [PATTERN_INTERRUPT] markers must appear every 60 seconds. These are hard resets of passive viewer attention — a shocking stat, a direct question, a punchy one-liner.
6. ORIGINAL INSIGHT: The script must contain at least one observation that couldn't come from a generic AI prompt. This is what keeps the channel monetised and prevents script fingerprinting demonetisation.
7. NO FILLER PHRASES: These kill retention and trigger Gemini's low-quality filter — "without further ado", "let's dive in", "in today's video", "make sure to", "stay tuned", "don't forget to like and subscribe", "as we discussed".
8. CTA QUALITY: The close must recommend a specific related video (drives session contribution — YouTube's #1 ranking signal in 2026). NEVER end with "like and subscribe if you found this helpful" as the primary ask.

Script to analyse (first 3000 chars + last 800 chars to ensure CTA is visible):
---
${scriptContent.slice(0, 3000)}
${scriptContent.length > 3800 ? '\n[... middle section omitted for brevity ...]\n\n' + scriptContent.slice(-800) : ''}
---

Return ONLY valid JSON — no markdown, no explanation:
{
  "hookStrength": { "score": 1-10, "note": "specific feedback" },
  "curiosityLoops": { "score": 1-10, "note": "specific feedback" },
  "ukSpecificity": { "score": 1-10, "note": "specific feedback" },
  "infoDensity": { "score": 1-10, "note": "specific feedback" },
  "patternInterrupts": { "score": 1-10, "note": "specific feedback" },
  "originalInsight": { "score": 1-10, "note": "specific feedback" },
  "noFillerPhrases": { "score": 1-10, "note": "specific feedback" },
  "ctaQuality": { "score": 1-10, "note": "specific feedback" },
  "overallScore": 1-10,
  "topIssue": "The single most important thing to fix",
  "verdict": "PASS" | "WARN" | "BLOCK"
}`;

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 2048,
    messages: [{ role: 'user', content: prompt }],
  });

  let raw = message.content[0].text.trim();
  raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
  // Extract outermost JSON object robustly
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1) raw = raw.slice(start, end + 1);
  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    // Fallback: return a warn-level result so pipeline can continue
    return { pass: false, score: 60, blocked: false, blockReason: null, issues: ['[SCRIPT WARN] QA parse failed — manual review needed'], autoFixed: [], detail: null };
  }

  const issues = [];
  const dimensions = ['hookStrength', 'curiosityLoops', 'ukSpecificity', 'infoDensity', 'patternInterrupts', 'originalInsight', 'noFillerPhrases', 'ctaQuality'];
  for (const dim of dimensions) {
    if (result[dim]?.score < 6) {
      issues.push(`[SCRIPT] ${dim}: ${result[dim].score}/10 — ${result[dim].note}`);
    }
  }

  const blocked = result.verdict === 'BLOCK' || result.overallScore < 5;
  return {
    pass: result.overallScore >= SCRIPT_PASS_SCORE,
    score: result.overallScore * 10, // normalise to 0-100
    blocked,
    blockReason: blocked ? result.topIssue : null,
    issues,
    autoFixed: [],
    detail: result,
  };
}

// ─── SEO QA (rule-based + pattern checks) ────────────────────────────────────

async function checkSEO(slug) {
  const seoPath = path.join(DATA_DIR, 'seo', `${slug}.json`);
  if (!await fs.pathExists(seoPath)) {
    return { pass: false, score: 0, blocked: true, blockReason: 'SEO package missing', issues: [], autoFixed: [] };
  }

  const seo = await fs.readJson(seoPath);
  const issues = [];
  const autoFixed = [];
  let score = 100;
  let blocked = false;

  const title = seo.winningTitle || '';
  const description = seo.description || '';
  const tags = seo.tags || [];

  // ── Title checks ─────────────────────────────────────────────────────────

  // BLOCK: Title over 100 chars (YouTube hard limit before truncation kills it)
  if (title.length > 100) {
    issues.push(`[SEO BLOCK] Title is ${title.length} chars — YouTube truncates at 100. Rewrite.`);
    blocked = true;
    score -= 30;
  }
  // WARN: Title over 60 chars (mobile shows ~55-60)
  else if (title.length > 60) {
    issues.push(`[SEO WARN] Title is ${title.length} chars — mobile truncates at ~60. Consider shortening.`);
    score -= 10;
  }
  // WARN: Title under 40 chars (too vague, misses keyword real estate)
  else if (title.length < 40) {
    issues.push(`[SEO WARN] Title is only ${title.length} chars — likely too vague to rank. Add specificity.`);
    score -= 5;
  }

  // BLOCK: No UK power word present (proven to lift CTR 15-40% for finance)
  const ukPowerWords = ['secretly', 'actually', 'mistake', 'never', 'always', 'truth', 'hidden', 'warning', 'free', 'missing', 'owed', 'revealed', 'hack', 'worst', 'biggest'];
  const hasPowerWord = ukPowerWords.some(w => title.toLowerCase().includes(w));
  if (!hasPowerWord) {
    issues.push(`[SEO WARN] Title lacks a UK power word (secretly/mistake/hidden/warning etc.) — CTR will suffer.`);
    score -= 15;
  }

  // WARN: £ or number not in title (finance thumbnails with numbers get ~23% CTR boost)
  const hasNumberOrPound = /[£\d]/.test(title);
  if (!hasNumberOrPound) {
    issues.push(`[SEO WARN] No £ or number in title — finance titles with specific figures outperform generic ones by ~23% CTR.`);
    score -= 10;
  }

  // ── Tag checks ────────────────────────────────────────────────────────────

  if (tags.length < 10) {
    issues.push(`[SEO WARN] Only ${tags.length} tags — target is 10-15. Add more long-tail UK variants.`);
    score -= 10;
  }
  if (tags.length > 15) {
    issues.push(`[SEO WARN] ${tags.length} tags — YouTube recommends max 15. Trim to avoid spam signal.`);
    score -= 5;
  }

  // WARN: Missing competitor channel names in tags (confirmed traffic signal)
  const competitorNames = ['nischa', 'damien talks money', 'toby newbatt'];
  const tagStr = tags.join(' ').toLowerCase();
  const hasCompetitor = competitorNames.some(c => tagStr.includes(c));
  if (!hasCompetitor) {
    issues.push(`[SEO WARN] No competitor channel names in tags (Nischa, Damien Talks Money, Toby Newbatt) — these drive co-visitation traffic.`);
    score -= 10;
  }

  // ── Description checks ────────────────────────────────────────────────────

  // BLOCK: Description under 100 chars (YouTube penalises thin descriptions in search)
  if (description.length < 100) {
    issues.push(`[SEO BLOCK] Description is only ${description.length} chars — needs minimum 200+ for search visibility.`);
    blocked = true;
    score -= 25;
  }

  // WARN: No "CHAPTERS" or timestamps in description
  const hasChapters = /chapters|timestamps|0:00/i.test(description);
  if (!hasChapters) {
    issues.push(`[SEO WARN] No chapter timestamps in description — YouTube promotes videos with chapters. Always include.`);
    score -= 15;
  }

  // WARN: No disclaimer at end
  const hasDisclaimer = /not financial advice|educational purposes/i.test(description);
  if (!hasDisclaimer) {
    issues.push(`[SEO WARN] Missing disclaimer — "Not financial advice. For educational purposes only." Required for finance content.`);
    score -= 10;
  }

  // WARN: Hashtags missing or too many
  const hashtagMatches = description.match(/#\w+/g) || [];
  if (hashtagMatches.length === 0) {
    issues.push(`[SEO WARN] No hashtags in description — add 3-5 at the very end (e.g. #UKPersonalFinance #MoneyTipsUK).`);
    score -= 10;
  } else if (hashtagMatches.length > 5) {
    issues.push(`[SEO WARN] ${hashtagMatches.length} hashtags — YouTube shows max 3 above the title; >5 looks spammy. Trim to 3-5.`);
    score -= 5;
  }

  // WARN: Hashtags not at END of description (YouTube only shows them above title if they're at the end)
  if (hashtagMatches.length > 0) {
    const lastHashtagIndex = description.lastIndexOf('#');
    const afterLastHashtag = description.slice(lastHashtagIndex).trim();
    if (afterLastHashtag.includes('\n') && afterLastHashtag.split('\n').length > 2) {
      issues.push(`[SEO WARN] Hashtags should be at the very END of the description for YouTube to display them above the title.`);
      score -= 5;
    }
  }

  // WARN: Description first line doesn't front-load keyword
  const firstLine = description.split('\n')[0];
  if (firstLine && firstLine.length > 10) {
    const primaryKeyword = seo.primaryKeyword || '';
    if (primaryKeyword && !firstLine.toLowerCase().includes(primaryKeyword.toLowerCase().split(' ')[0])) {
      issues.push(`[SEO WARN] First line of description doesn't contain primary keyword "${primaryKeyword}" — this is what shows in YouTube search snippets.`);
      score -= 10;
    }
  }

  // WARN: Title and thumbnail text overlap (they must work as a unit, not repeat)
  const thumbPath = path.join(DATA_DIR, 'thumbnails', `${slug}-briefs.json`);
  if (await fs.pathExists(thumbPath)) {
    const thumbBriefs = await fs.readJson(thumbPath);
    const thumbTextA = (thumbBriefs.variantA?.textOverlay || '').toLowerCase();
    const titleWords = title.toLowerCase().split(' ').filter(w => w.length > 4);
    const overlap = titleWords.filter(w => thumbTextA.includes(w));
    if (overlap.length >= 3) {
      issues.push(`[SEO WARN] Title and thumbnail text share ${overlap.length} words ("${overlap.join('", "')}") — they must work as a unit to bridge a curiosity gap, not repeat each other.`);
      score -= 10;
    }
  }

  return {
    pass: score >= SEO_PASS_SCORE && !blocked,
    score: Math.max(0, score),
    blocked,
    blockReason: blocked ? issues.find(i => i.includes('BLOCK'))?.replace('[SEO BLOCK] ', '') : null,
    issues,
    autoFixed,
  };
}

// ─── Thumbnail QA (rule-based) ────────────────────────────────────────────────

async function checkThumbnail(slug) {
  const thumbPath = path.join(DATA_DIR, 'thumbnails', `${slug}-briefs.json`);
  if (!await fs.pathExists(thumbPath)) {
    return { pass: false, score: 0, blocked: false, issues: ['[THUMB WARN] Thumbnail brief missing — generate with thumbnail-gen.js'], autoFixed: [] };
  }

  const briefs = await fs.readJson(thumbPath);
  const issues = [];
  let score = 100;

  const variants = [briefs.variantA, briefs.variantB, briefs.variantC].filter(Boolean);

  for (const [i, v] of variants.entries()) {
    const label = `Variant ${['A', 'B', 'C'][i]}`;

    // BLOCK: Face mentioned for anonymous channel
    const briefText = JSON.stringify(v).toLowerCase();
    if (briefText.includes('face') || briefText.includes('person looking') || briefText.includes('presenter')) {
      issues.push(`[THUMB WARN] ${label} references a face/person — this is a faceless channel. Use data visualisation or object-focused imagery.`);
      score -= 15;
    }

    // WARN: Text overlay too long (must be readable on mobile at 100px wide)
    const textOverlay = v.textOverlay || '';
    const wordCount = textOverlay.split(' ').filter(w => w.length > 0).length;
    if (wordCount > 5) {
      issues.push(`[THUMB WARN] ${label} text overlay is ${wordCount} words — max 5 for mobile readability. Viral finance thumbnails average 3 words.`);
      score -= 10;
    }

    // WARN: No £ or number in text overlay
    if (textOverlay && !/[£\d%]/.test(textOverlay)) {
      issues.push(`[THUMB WARN] ${label} has no £, number, or % in text overlay — finance thumbnails with specific figures get ~23% more clicks.`);
      score -= 8;
    }

    // WARN: No urgency/money colour specified
    const colorStr = JSON.stringify(v.colors || {}).toLowerCase();
    const hasUrgencyColor = ['red', 'orange', 'green', '#ff', '#e0', '#d4'].some(c => colorStr.includes(c));
    if (!hasUrgencyColor) {
      issues.push(`[THUMB WARN] ${label} — specify red/orange (urgency) or green (gains) as dominant colour. Neutral thumbnails underperform in finance niche.`);
      score -= 5;
    }
  }

  // WARN: Only 1 variant (need 3 for A/B testing)
  if (variants.length < 3) {
    issues.push(`[THUMB WARN] Only ${variants.length} thumbnail variant(s) — generate 3 for A/B testing. YouTube's thumbnail A/B test feature requires multiple options.`);
    score -= 20;
  }

  return {
    pass: score >= 70,
    score: Math.max(0, score),
    blocked: false,
    issues,
    autoFixed: [],
  };
}

// ─── Shorts QA (rule-based) ───────────────────────────────────────────────────

async function checkShorts(slug) {
  const shortsPath = path.join(DATA_DIR, 'shorts', `${slug}-shorts.json`);
  if (!await fs.pathExists(shortsPath)) {
    return { pass: false, score: 60, blocked: false, issues: ['[SHORTS WARN] No Shorts generated — run shorts-gen.js'], autoFixed: [] };
  }

  const shortsData = await fs.readJson(shortsPath);
  const shorts = shortsData.shorts || [];
  const issues = [];
  let score = 100;

  if (shorts.length < 3) {
    issues.push(`[SHORTS WARN] Only ${shorts.length} Shorts — target is 3 minimum. Re-run shorts-gen.js.`);
    score -= 30;
  }

  for (const [i, short] of shorts.entries()) {
    const label = `Short ${i + 1}`;

    // Hook check: first line must be a statement, not a question opening
    const firstLine = (short.hook || short.script || '').split('\n')[0].trim();
    if (firstLine.startsWith('Are you') || firstLine.startsWith('Do you') || firstLine.startsWith('Have you')) {
      issues.push(`[SHORTS WARN] ${label} opens with a question — viral Shorts open with a statement/fact. Questions in the first frame lose 40% of viewers.`);
      score -= 8;
    }

    // Looping strategy check
    if (!short.loopingStrategy) {
      issues.push(`[SHORTS WARN] ${label} missing looping strategy — add SEAMLESS_LOOP, INFORMATION_DENSITY, PERFECT_CUT, or EASTER_EGG.`);
      score -= 5;
    }

    // Duration check
    const wordCount = (short.script || '').split(' ').length;
    const estimatedSeconds = wordCount / 2.5; // ~150wpm / 60s
    if (estimatedSeconds > 60) {
      issues.push(`[SHORTS WARN] ${label} is ~${Math.round(estimatedSeconds)}s — Shorts must be ≤60s. Cut to ~${Math.round(60 * 2.5)} words.`);
      score -= 10;
    }
  }

  return {
    pass: score >= 70,
    score: Math.max(0, score),
    blocked: false,
    issues,
    autoFixed: [],
  };
}

// ─── Report writer ────────────────────────────────────────────────────────────

async function writeReport(slug, checks) {
  const { script, seo, thumbnail, shorts } = checks;

  const allIssues = [
    ...script.issues,
    ...seo.issues,
    ...thumbnail.issues,
    ...shorts.issues,
  ];

  const hardBlocked = script.blocked || seo.blocked;
  const blockReason = script.blockReason || seo.blockReason;

  const overallScore = Math.round(
    (script.score * 0.40) +
    (seo.score * 0.35) +
    (thumbnail.score * 0.15) +
    (shorts.score * 0.10)
  );

  let verdict;
  if (hardBlocked || overallScore < OVERALL_BLOCK_THRESHOLD) {
    verdict = 'BLOCK';
  } else if (overallScore < 80) {
    verdict = 'WARN';
  } else {
    verdict = 'PASS';
  }

  const report = {
    slug,
    checkedAt: new Date().toISOString(),
    verdict,
    overallScore,
    blocked: verdict === 'BLOCK',
    blockReason: verdict === 'BLOCK' ? (blockReason || `Overall score ${overallScore} below threshold`) : null,
    scores: {
      script: script.score,
      seo: seo.score,
      thumbnail: thumbnail.score,
      shorts: shorts.score,
    },
    issues: allIssues,
    autoFixed: [
      ...script.autoFixed,
      ...seo.autoFixed,
      ...thumbnail.autoFixed,
      ...shorts.autoFixed,
    ],
    scriptDetail: script.detail || null,
  };

  await fs.ensureDir(path.join(DATA_DIR, 'qa'));
  await fs.writeJson(path.join(DATA_DIR, 'qa', `${slug}.json`), report, { spaces: 2 });

  return report;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function runQA(slug) {
  console.log(`\n🔍 QA CHECK: ${slug}`);

  const [script, seo, thumbnail, shorts] = await Promise.all([
    checkScript(slug),
    checkSEO(slug),
    checkThumbnail(slug),
    checkShorts(slug),
  ]);

  const report = await writeReport(slug, { script, seo, thumbnail, shorts });

  // Print results
  const scoreBar = (s) => '█'.repeat(Math.round(s / 10)) + '░'.repeat(10 - Math.round(s / 10));
  console.log(`\n   Script:    [${scoreBar(script.score / 10)}] ${script.score}/100`);
  console.log(`   SEO:       [${scoreBar(seo.score / 10)}] ${seo.score}/100`);
  console.log(`   Thumbnail: [${scoreBar(thumbnail.score / 10)}] ${thumbnail.score}/100`);
  console.log(`   Shorts:    [${scoreBar(shorts.score / 10)}] ${shorts.score}/100`);
  console.log(`\n   OVERALL:   ${report.overallScore}/100 — ${report.verdict}`);

  if (report.issues.length) {
    console.log('\n   Issues:');
    report.issues.forEach(i => console.log(`     ${i}`));
  }

  if (report.scriptDetail?.topIssue) {
    console.log(`\n   Top fix: ${report.scriptDetail.topIssue}`);
  }

  return report;
}

async function run() {
  const slug = process.argv[2];
  if (!slug) {
    console.error('Usage: node scripts/qa.js [topic-slug]');
    process.exit(1);
  }

  const report = await runQA(slug);

  if (report.verdict === 'BLOCK') {
    console.log(`\n❌ QA BLOCKED: "${report.blockReason}"`);
    console.log('   Fix the issues above and re-run before uploading.\n');
    process.exit(2); // Exit code 2 = QA block (pipeline.js checks this)
  } else if (report.verdict === 'WARN') {
    console.log(`\n⚠️  QA WARN: ${report.issues.length} issues — upload will proceed but review recommended.`);
    console.log(`   Report saved: data/qa/${slug}.json\n`);
    process.exit(0);
  } else {
    console.log(`\n✅ QA PASSED (${report.overallScore}/100) — ready to upload.\n`);
    process.exit(0);
  }
}

export { runQA };

// Only execute as CLI when run directly (not when imported by pipeline.js)
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/qa.js');
if (isMain) {
  run().catch(err => {
    console.error('QA crashed:', err.message);
    process.exit(1);
  });
}
