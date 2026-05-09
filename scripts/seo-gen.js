/**
 * seo-gen.js
 * Generates full SEO package: 10 title variants, description, tags, chapters.
 * Run: node scripts/seo-gen.js [topic-slug]
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Affiliate link definitions â€” URLs pulled from .env
// Add your referral URLs to .env: AFFILIATE_TRADING212, AFFILIATE_FREETRADE, etc.
const AFFILIATE_DEFS = {
  // â”€â”€ Active (no age restriction) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  topcashback: {
    label: 'ðŸ’° Get cashback on everything you buy (free to join) â†’',
    envKey: 'AFFILIATE_TOPCASHBACK',
    fallback: 'https://topcashback.co.uk',
    ageRestriction: false,
  },
  quidco: {
    label: 'ðŸ’° Join Quidco free and get Â£20 cashback on your first purchase â†’',
    envKey: 'AFFILIATE_QUIDCO',
    fallback: 'https://quidco.com',
    ageRestriction: false,
  },
  // â”€â”€ Active when 18+ â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  trading212: {
    label: 'ðŸ“ˆ Open a free Stocks & Shares ISA â†’',
    envKey: 'AFFILIATE_TRADING212',
    fallback: 'https://trading212.com',
    ageRestriction: true,
  },
  freetrade: {
    label: 'ðŸ“ˆ Free stock when you open a Freetrade ISA â†’',
    envKey: 'AFFILIATE_FREETRADE',
    fallback: 'https://freetrade.io',
    ageRestriction: true,
    banned: true, // Freetrade T&Cs ban YouTube promotion â€” never use
  },
  monzo: {
    label: 'ðŸ¦ Open a Monzo account (takes 5 mins) â†’',
    envKey: 'AFFILIATE_MONZO',
    fallback: 'https://monzo.com',
    ageRestriction: true,
  },
  chase: {
    label: 'ðŸ¦ Chase UK â€” 1% cashback on all spending â†’',
    envKey: 'AFFILIATE_CHASE',
    fallback: 'https://chase.co.uk',
    ageRestriction: true,
  },
  experian: {
    label: 'âœ… Check your free UK credit score â†’ Experian',
    envKey: 'AFFILIATE_EXPERIAN',
    fallback: 'https://experian.co.uk',
    ageRestriction: true,
  },
};

// Which affiliates to show per content pillar
// Age-restricted affiliates commented out â€” activate at 18
const PILLAR_AFFILIATES = {
  Benefits:   ['topcashback', 'quidco'],
  YoungPro:   ['topcashback', 'quidco'],
  Credit:     ['topcashback', 'quidco'],
  SideHustle: ['topcashback', 'quidco'],
  Milestones: ['topcashback', 'quidco'],
};

function buildAffiliateBlock(pillar) {
  const keys = PILLAR_AFFILIATES[pillar] || ['topcashback', 'experian'];
  const lines = keys.map(key => {
    const def = AFFILIATE_DEFS[key];
    // Aggressively clean the env value â€” strip whitespace, inline `#` comments,
    // and anything after a stray space. YouTube only auto-links URLs that sit
    // on their own line with no junk around them.
    const raw = process.env[def.envKey] || '';
    const cleaned = raw
      .replace(/#.*$/, '')
      .trim()
      .split(/\s+/)[0] || '';
    const url = cleaned || def.fallback;
    // Label on one line, URL on the next â€” maximises YouTube's URL detection.
    return `${def.label}\n${url}`;
  });
  return lines.join('\n\n');
}

async function loadPlaybook() {
  const p = path.join(DATA_DIR, 'playbook.json');
  return (await fs.pathExists(p)) ? fs.readJson(p) : null;
}

async function generateSEOPackage(topic, angle, scriptContent, pillar) {
  const playbook = await loadPlaybook();
  let playbookNote = '';
  if (playbook?.hasEnoughData && playbook.insights?.bestTitleFormula) {
    const fStats = playbook.titleFormulaStats?.[playbook.insights.bestTitleFormula];
    playbookNote = `\nCHANNEL DATA: The best performing title formula on this channel so far is ${playbook.insights.bestTitleFormula} (avg CTR: ${fStats?.avgCtr || '?'}%). Bias toward this formula unless another is clearly stronger for this topic.`;
  }

  const prompt = `You are a YouTube SEO expert specialising in UK personal finance.${playbookNote}

Generate a complete SEO package for this video:

TOPIC: ${topic}
PILLAR: ${pillar}
PRIMARY ANGLE/TITLE DRAFT: ${angle}

SCRIPT EXCERPT (first 500 chars):
${scriptContent.slice(0, 500)}

Generate the following as valid JSON (no markdown, just raw JSON):

{
  "titleVariants": [
    {
      "title": "string (60 chars max, primary keyword in first 40 chars)",
      "titleFormula": "INEVITABLE_COLLAPSE | HIDDEN_TRUTH | ABSOLUTE_SUPERLATIVE | CHRONOLOGICAL_TRAP | DATA_OUTLIER",
      "curiosityGap": 1-10,
      "keywordMatch": 1-10,
      "specificity": 1-10,
      "keywordPosition": "number of characters before primary keyword appears",
      "lengthPass": true/false,
      "totalScore": number
    }
    // 10 variants total â€” use each formula at least once
  ],
  "winningTitle": "string â€” the highest scoring title",
  "description": "string â€” full YouTube description with \\n for newlines",
  "tags": ["array", "of", "10-15", "tags"],
  "chapters": [
    { "timestamp": "0:00", "label": "string" }
  ],
  "primaryKeyword": "string",
  "category": "Finance",
  "pinComment": "string â€” the comment the channel should pin immediately after upload (timestamps + teaser + engagement question)"
}

TITLE RULES:
- PRIMARY KEYWORD must appear in the first 40 characters (mobile truncation + Gemini indexing)
- Title and thumbnail text must NEVER repeat the same words â€” they work as a unit to bridge a curiosity gap
- Choose ONE of these 5 proven title formulas and apply it:
  1. INEVITABLE COLLAPSE: "The Terrifying [Problem] Millions of UK [People] Are Ignoring"
  2. HIDDEN TRUTH: "What [Institution/Company] Is Actively Hiding From You About [Topic]"
  3. ABSOLUTE SUPERLATIVE: "The [Most/Biggest/Worst] [Topic] Mistake You Can Make in the UK"
  4. CHRONOLOGICAL TRAP: "Why [Thing] Will Destroy Your [Asset/Future] by [Year]"
  5. DATA OUTLIER: "How a [Specific Person/Situation] Used [Topic] to [Specific Outcome]"
- Use UK power words: secretly, actually, mistake, never, always, truth, hidden, warning, free, missing, owed
- Include a specific UK amount or number where possible (Â£ figures perform well)
- Keep under 60 chars total but front-load keyword in first 40 chars
- State which formula you used in a "titleFormula" field in the JSON

DESCRIPTION RULES (study these from viral faceless finance channels â€” Nischa, Damien Talks Money, James Jani):
- LINE 1: Hook stat or benefit statement with PRIMARY KEYWORD in the first 5 words. This is what appears in YouTube search snippets â€” make it click-worthy. Example: "Universal Credit claimants are missing Â£3,900/year on average â€” here's the exact check to do."
- BLANK LINE (increases "show more" click rate by ~30%)
- LINES 3-5: 2-3 sentence summary with secondary keywords. Conversational, not robotic.
- BLANK LINE
- CHAPTERS section â€” label it exactly "CHAPTERS" on its own line, then timestamps every 60-90 seconds. Chapter labels must be curiosity hooks, not bland section names:
  BAD: "Introduction", "Section 1", "Conclusion"
  GOOD: "The Â£3,900 most claimants are missing", "Why your employer is lying about this", "The 10-minute fix"
- BLANK LINE
- DIVIDER LINE: â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
- "ðŸ”— FREE TOOLS MENTIONED:" section with affiliate links
- BLANK LINE
- DIVIDER LINE: â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
- "â–¶ï¸ WATCH NEXT:" section with 1â€“2 related-topic TITLES only. Write the titles as plain text â€” do NOT include any "[LINK]" placeholders, URL placeholders, or parenthetical "(link)" markers. Our uploader can't substitute them and they render as broken text on the final video. Just the titles.
- BLANK LINE
- DIVIDER LINE: â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
- "âš ï¸ Not financial advice. For educational purposes only." on its own line
- BLANK LINE
- 3-5 HASHTAGS at the very end (hashtags MUST go last â€” YouTube displays them above the video title in search only when they're at the end of the description):
  Always include: #UKPersonalFinance #MoneyTipsUK
  Plus 1 topic-specific hashtag (e.g. #UniversalCredit #ISA2026 #UKTax)
  NEVER more than 5 â€” looks spammy and YouTube ignores excess

ALSO GENERATE a "pinComment" field â€” the first comment the channel should pin. Pattern from viral channels:
"â° TIMESTAMPS\n[repeat timestamps here]\n\nðŸ“Œ [One sentence teasing the most surprising fact in the video]\n\nWhat's your current situation with [topic]? Drop it below ðŸ‘‡"

TAGS RULES:
- Primary keyword exact match first
- 3-5 long-tail UK variants (e.g. "universal credit 2026 uk", "how to claim universal credit uk")
- 2-3 competitor channel names: Nischa, Damien Talks Money, Toby Newbatt (drives co-visitation traffic â€” confirmed YouTube signal)
- 2-3 broad category tags: personal finance UK, money tips UK, UK finance 2026`;

  // Upgrade from Haiku â†’ Opus: title/description is the highest-leverage output
  // in the pipeline. Extra ~$0.03/video for better CTR is a rounding error.
  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 4096,
    messages: [{ role: 'user', content: prompt }],
  });

  function extractJson(text) {
    let t = text.trim()
      .replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
    const m = t.match(/\{[\s\S]*\}/);
    return m ? m[0] : t;
  }

  let rawText = extractJson(message.content[0].text);
  try {
    return JSON.parse(rawText);
  } catch {
    // Claude put literal newlines inside JSON string values — retry with strict instruction
    console.warn('   ⚠️  SEO JSON malformed, retrying with strict JSON mode...');
    const retry = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      system: 'Respond with ONLY valid JSON. No markdown fences, no prose. Escape ALL newlines inside string values as \\n and all double-quotes as \\". The output must pass JSON.parse() without modification.',
      messages: [{ role: 'user', content: prompt }],
    });
    return JSON.parse(extractJson(retry.content[0].text));
  }
}

async function run() {
  const slugArg = process.argv[2];
  if (!slugArg) {
    console.error('Usage: node scripts/seo-gen.js [topic-slug]');
    process.exit(1);
  }

  const scriptPath = path.join(DATA_DIR, 'scripts', `${slugArg}.md`);
  if (!await fs.pathExists(scriptPath)) {
    console.error(`âŒ Script not found: ${scriptPath}\nRun: node scripts/script-gen.js first.`);
    process.exit(1);
  }

  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  const queue = await fs.readJson(queuePath);
  const topic = queue.topOpportunities.find(t => t.slug === slugArg);

  if (!topic) {
    console.error(`âŒ Topic "${slugArg}" not found in queue.`);
    process.exit(1);
  }

  const scriptContent = await fs.readFile(scriptPath, 'utf8');
  console.log(`\nðŸŽ¯ Generating SEO package for: "${topic.suggestedAngles[0]}"\n`);

  const seoPackage = await generateSEOPackage(
    topic.topic,
    topic.suggestedAngles[0],
    scriptContent,
    topic.pillar
  );

  // Build and inject affiliate block into description
  const affiliateBlock = buildAffiliateBlock(topic.pillar);
  seoPackage.affiliateLinks = affiliateBlock;

  // Replace whatever Claude put in the FREE TOOLS section with real links
  if (seoPackage.description) {
    seoPackage.description = seoPackage.description.replace(
      /ðŸ”— FREE TOOLS MENTIONED:[\s\S]*?(?=\nâ”€|â–¶ï¸|âš ï¸|#)/,
      `ðŸ”— FREE TOOLS MENTIONED:\n${affiliateBlock}\n\n`
    );
    // Scrub any literal placeholder artefacts ("[LINK]", "(link)", "[URL]")
    // that Claude might still insert despite the prompt telling it not to.
    seoPackage.description = seoPackage.description
      .replace(/\s*[\[\(]\s*(?:LINK|URL|link|url)\s*[\]\)]/g, '')
      .replace(/\s*[\[\(]\s*insert\s+(?:link|url)[\]\)]/gi, '');
  }

  // Inject newsletter signup at the end
  const beehiivUrl = process.env.BEEHIIV_URL;
  if (beehiivUrl && seoPackage.description) {
    seoPackage.description = seoPackage.description.trimEnd()
      + `\n\nðŸ“© FREE weekly money tips â€” join thousands of UK readers:\n${beehiivUrl}`;
  }

  // Save SEO package
  const seoDir = path.join(DATA_DIR, 'seo');
  await fs.ensureDir(seoDir);
  const seoPath = path.join(seoDir, `${slugArg}.json`);
  await fs.writeJson(seoPath, seoPackage, { spaces: 2 });

  // Print summary
  console.log('ðŸ† WINNING TITLE:');
  console.log(`   "${seoPackage.winningTitle}"\n`);

  console.log('ðŸ“Š ALL TITLE VARIANTS (scored):');
  seoPackage.titleVariants
    .sort((a, b) => b.totalScore - a.totalScore)
    .forEach((t, i) => {
      console.log(`   ${i + 1}. [${t.totalScore}pts] ${t.title}`);
    });

  console.log('\nðŸ·ï¸  TAGS:', seoPackage.tags.join(', '));
  console.log('\nâœ… SEO package saved:', seoPath);
  console.log('\nNext step: node scripts/voiceover.js', slugArg);
}

run().catch(console.error);
