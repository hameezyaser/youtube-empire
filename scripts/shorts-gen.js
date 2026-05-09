/**
 * shorts-gen.js
 * Extracts 5 viral Shorts concepts from a long-form script.
 * Applies 2026 Shorts algorithm: looping architecture, >70% Viewed vs. Swiped target.
 * Run: node scripts/shorts-gen.js [topic-slug]
 * Or called automatically by pipeline.js
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const SYSTEM_PROMPT = `You are a YouTube Shorts specialist for a UK personal finance channel.
You extract viral Shorts from long-form scripts, engineered for the 2026 YouTube Shorts algorithm.

--- 2026 SHORTS ALGORITHM RULES ---

YouTube Shorts distribution ignores thumbnails and CTR entirely. The single gatekeeper metric is:
"Viewed vs. Swiped Away" — more than 70% of viewers must NOT swipe away in the first 400 milliseconds.
After passing that threshold, the algorithm pushes the Short to exponentially larger audiences.

To achieve >100% Average Percentage Viewed (APV) — required for viral distribution — Shorts must
use a looping architecture that compels the viewer to rewatch.

FOUR LOOPING STRATEGIES (choose one per Short):
1. SEAMLESS LOOP: The final sentence connects perfectly to the opening sentence, creating an
   infinite narrative circle where the viewer doesn't realise it restarted.
2. INFORMATION DENSITY: Pack the Short with stats and data so rapidly that the viewer cannot
   absorb it in one watch. They replay to catch what they missed.
3. PERFECT CUT: Cut the video at a moment of rapid motion or a dramatic visual transition,
   masking the loop reset completely.
4. EASTER EGG: Plant a subtle detail at the start that is referenced at the very end.
   The callback compels the viewer to rewatch to confirm they saw it.

HOOK RULE: The first 2 seconds must pass the "400ms swipe test."
Either open with a shocking number, a direct challenge to the viewer's assumption, or a rapid
visual cut. Never open with context-setting or introductions.

UK-SPECIFIC: All facts, figures, and examples must be UK-accurate (HMRC, ISA, Experian, £ not $).`;

async function generateShorts(slug, longFormScript, topicAngle, pillar) {
  const prompt = `Extract 5 distinct viral Shorts from this long-form UK personal finance script.

LONG-FORM TITLE: ${topicAngle}
LONG-FORM SLUG (for CTA): ${slug}
PILLAR: ${pillar}

STEP 1 — IDENTIFY HIGH-DENSITY MOMENTS:
Before extracting, scan the script for:
- Sentences with shocking statistics or counterintuitive claims
- The single most actionable step (can be done in 60 seconds)
- Emotional peaks — moments where a viewer would react "I didn't know that"
- The highest information-density paragraphs (most facts per sentence)
- The biggest mistake most people make (agitation moment)
Extract Shorts from THESE moments only — not arbitrary time positions.

LONG-FORM SCRIPT:
${longFormScript.slice(0, 8000)}

Generate exactly 5 Shorts. Each Short must:
- Be 30–55 seconds of spoken content (approx 75–140 words at 150wpm)
- Cover a different high-density moment from the long-form
- Use a different looping strategy
- Open with a hook that passes the 400ms swipe test
- End with an inverted narrative: most dramatic statement FIRST, context after
- Include a 3-second CTA at the end directing to the long-form video

CTA format: "The full breakdown is in my video — [topicAngle] — link in bio."

For each Short, output valid JSON:

{
  "shorts": [
    {
      "shortNumber": 1,
      "title": "Short title for YouTube (max 60 chars, front-load keyword)",
      "hookType": "SHOCKING_STAT | DIRECT_CHALLENGE | COUNTER_INTUITIVE_CLAIM",
      "loopingStrategy": "SEAMLESS_LOOP | INFORMATION_DENSITY | PERFECT_CUT | EASTER_EGG",
      "loopingExecution": "One sentence explaining specifically how this Short executes the loop",
      "sourceSection": "Which part of the long-form this was extracted from (e.g. DATA PHASE 2, OPEN LOOP)",
      "script": "Full spoken script, 75–140 words. UK-specific. Starts mid-action. No intro. Ends with 3-second CTA directing to long-form. The loop connects the end back to the opening.",
      "openingVisual": "Describe the first visual frame — must be striking enough to survive 400ms",
      "keyStatOrClaim": "The one number, claim, or fact at the core of this Short",
      "pillarTag": "${pillar}",
      "estimatedDuration": "seconds",
      "searchTags": ["array", "of", "5", "tags"]
    }
  ]
}

VARIETY RULES:
- Short 1: The most shocking stat or claim from the entire script (highest density moment)
- Short 2: The single most actionable tip (what to do RIGHT NOW, in under 60 seconds)
- Short 3: The counter-intuitive claim that challenges a common assumption
- Short 4: A specific UK number or threshold most people don't know
- Short 5: The biggest mistake most people make (agitate then quick fix)

Return only valid JSON, no markdown.`;

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 3000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: prompt }],
  });

  let rawText = message.content[0].text.trim();
  rawText = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
  return JSON.parse(rawText);
}

async function run() {
  const slugArg = process.argv[2];
  if (!slugArg) {
    console.error('Usage: node scripts/shorts-gen.js [topic-slug]');
    process.exit(1);
  }

  const scriptPath = path.join(DATA_DIR, 'scripts', `${slugArg}.md`);
  if (!await fs.pathExists(scriptPath)) {
    console.error(`❌ Script not found: ${scriptPath}\nRun: node scripts/script-gen.js ${slugArg} first.`);
    process.exit(1);
  }

  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  if (!await fs.pathExists(queuePath)) {
    console.error('❌ No topics queue found.');
    process.exit(1);
  }

  const queue = await fs.readJson(queuePath);
  const topic = queue.topOpportunities.find(t => t.slug === slugArg);
  const angle = topic?.suggestedAngles[0] || slugArg;
  const pillar = topic?.pillar || 'Finance';

  const longFormScript = await fs.readFile(scriptPath, 'utf8');

  console.log(`\n📱 Generating 5 viral Shorts for: "${angle}"\n`);

  const result = await generateShorts(slugArg, longFormScript, angle, pillar);

  // Save shorts package
  const shortsDir = path.join(DATA_DIR, 'shorts');
  await fs.ensureDir(shortsDir);
  const shortsPath = path.join(shortsDir, `${slugArg}-shorts.json`);
  await fs.writeJson(shortsPath, result, { spaces: 2 });

  // Print summary
  console.log(`🎬 ${result.shorts.length} Shorts generated:\n`);
  result.shorts.forEach(s => {
    console.log(`  Short ${s.shortNumber}: "${s.title}"`);
    console.log(`  Loop: ${s.loopingStrategy} | Hook: ${s.hookType}`);
    console.log(`  Duration: ~${s.estimatedDuration}s | Core claim: ${s.keyStatOrClaim}`);
    console.log('');
  });

  console.log(`✅ Shorts saved: ${shortsPath}`);
  console.log('\n📌 NEXT STEP: Create voiceovers for each Short then render in Remotion.');
  console.log('   Each Short script is in the JSON above — copy into voiceover.js manually or');
  console.log('   automate with: node scripts/voiceover.js --short ' + slugArg + ' --index 1\n');
}

run().catch(console.error);
