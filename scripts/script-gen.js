/**
 * script-gen.js
 * Generates a retention-engineered YouTube script using Claude API.
 * Run: node scripts/script-gen.js [topic-slug]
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

// â”€â”€â”€ Video Format Rotation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Science basis:
// - Format variety prevents YouTube spam fingerprinting (identical pacing/arc = flagged)
// - Narrative transportation theory: case studies increase emotional engagement ~30%
// - Cognitive dissonance (debunks) drives highest completion rates
// - Numbered lists reduce "how long is this?" anxiety via progress markers

const VIDEO_FORMATS = {
  EXPLAINER: {
    weight: 40,
    description: 'Deep-dive educational â€” the standard format',
    systemAddition: `FORMAT: EXPLAINER
Structure: Hook â†’ Stakes â†’ Problem (with data) â†’ Solution (3-5 sections) â†’ Proof â†’ CTA
This is your authoritative "everything you need to know" format. Dense information, methodical build.`,
  },

  CASE_STUDY: {
    weight: 25,
    description: 'Follow a fictional UK person through their financial situation',
    systemAddition: `FORMAT: CASE_STUDY
Science: Narrative transportation theory shows case studies increase emotional engagement by 30% and retention by 25% vs straight explainers (Melanie Green, 2004).
Open with a specific named character: "Emma is 27, works at an NHS trust in Leeds, earns Â£28,500. Last April she made a mistake that cost her Â£1,400. She didn't know about [TOPIC]. This is her story â€” and how to avoid her mistake."
Structure: Introduce character and their specific situation â†’ Show the problem as it happened to them â†’ Walk the viewer through what Emma should have done â†’ Reveal the outcome â†’ Generalise to the viewer
Rules:
- Character must be a real-feeling UK person with a specific income, location, and job
- Use past tense for the story, switch to present tense for the advice sections
- The character's mistake must be realistic and emotionally resonant
- End with: "Emma now [positive outcome]. And you can do the same â€” here's exactly how."
- Always add disclaimer: "Emma is a fictional composite based on real UK cases. This is information, not financial advice."`,
  },

  NEWS_BREAKDOWN: {
    weight: 15,
    description: 'React to and explain a recent UK financial news or policy change',
    systemAddition: `FORMAT: NEWS_BREAKDOWN
Science: News framing triggers novelty response (dopamine) and urgency â€” both proven to increase click-through and early retention (Clifford Nass, Stanford).
Open with: "Something changed [recently / last month / last week] that affects [N million UK workers / renters / earners] â€” and almost nobody is talking about it."
Structure: What changed (specifically) â†’ Why it changed â†’ Who it affects (be precise about income brackets, ages, situations) â†’ What you need to do differently NOW â†’ Common mistakes people make reacting to this
Rules:
- Use a real recent UK policy change, HMRC update, or financial news event as the anchor
- If no recent news fits the topic, frame it as "what most people still don't know about [recent policy from last 12 months]"
- Create urgency without fabricating deadlines â€” use real HMRC deadlines, tax year dates, etc.
- This format should feel like breaking news for personal finance, not a lecture`,
  },

  DEBUNK: {
    weight: 15,
    description: 'Challenge a widely-held financial myth with evidence',
    systemAddition: `FORMAT: DEBUNK
Science: Cognitive dissonance is the most powerful attention mechanism in information processing (Festinger, 1957). When viewers hold a belief and encounter contradictory evidence, they cannot disengage until the contradiction is resolved â€” this drives exceptional completion rates.
Open with the myth stated as fact: "Everyone says [COMMON BELIEF]. And almost everyone is wrong."
OR: "The advice you've been given about [TOPIC] is costing you money."
Structure: State the myth confidently â†’ Build the emotional investment ("you've probably done this") â†’ Introduce the contradicting evidence methodically â†’ Reveal the truth â†’ Show what to actually do instead
Rules:
- The myth must be genuinely believed by the target audience â€” not a strawman
- Debunk with real UK data, HMRC official guidance, or FCA-regulated information
- Acknowledge WHY the myth exists â€” it usually comes from outdated advice, misapplied US content, or financial industry incentives
- Never mock people who believe the myth â€” validate the mistake, then correct it
- End with the exact action that replaces the old behaviour`,
  },

  LISTICLE: {
    weight: 5,
    description: 'Fast-paced numbered list â€” 5-7 items, one per 45-60 seconds',
    systemAddition: `FORMAT: LISTICLE
Science: Numbered lists create explicit progress markers that reduce "abandonment anxiety" â€” viewers know exactly how far they are and what remains (Cognitive Load Theory, Sweller 1988). They also enable strategic information hiding: "Number 4 is the one almost nobody knows about."
Open with the promise: "There are [N] [things/mistakes/ways] that [affect/cost/help] UK [earners/renters/workers]. Most people only know [1 or 2]. I'm going to cover all [N] â€” ranked from [least to most important / most common to rarest]."
Structure: Promise N items â†’ tease the most surprising item â†’ deliver each item at pace â†’ rank them for the viewer at the end
Rules for each item:
- One sentence hook before the item is revealed ("Most people think this is fine. It's not.")
- 30-45 seconds per item maximum
- Add [PATTERN_INTERRUPT] between every item
- Save the best/most surprising item for item N-1 (penultimate) â€” not last. Last should be the most actionable.
- Add a "Bonus" item that wasn't in the original count â€” this is a proven retention trick
- Total: 5-7 items + 1 bonus. 7 items max â€” more causes cognitive overload.`,
  },
};

async function selectFormat(topic, pillar, formatHistoryPath) {
  let history = { lastFormats: [], counts: {} };
  if (await fs.pathExists(formatHistoryPath)) {
    history = await fs.readJson(formatHistoryPath);
  }

  const last2 = history.lastFormats.slice(-2);

  // Detect natural listicle topics
  if (/\b(mistake|mistakes|tip|tips|way|ways|thing|things|step|steps|reason|reasons|common|top \d)\b/i.test(topic)) {
    return { format: 'LISTICLE', history };
  }

  // Force variety if same format repeated twice
  if (last2.length === 2 && last2[0] === last2[1]) {
    const options = Object.keys(VIDEO_FORMATS).filter(f => f !== last2[0]);
    const pick = options[Math.floor(Math.random() * options.length)];
    return { format: pick, history };
  }

  // Pillar-weighted selection
  const weights = { ...Object.fromEntries(Object.entries(VIDEO_FORMATS).map(([k, v]) => [k, v.weight])) };
  if (pillar === 'Benefits') weights.CASE_STUDY = 35;
  if (['SideHustle', 'Credit'].includes(pillar)) weights.DEBUNK = 28;
  if (pillar === 'YoungPro') weights.NEWS_BREAKDOWN = 20;

  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let rand = Math.random() * total;
  for (const [format, weight] of Object.entries(weights)) {
    rand -= weight;
    if (rand <= 0) return { format, history };
  }
  return { format: 'EXPLAINER', history };
}

async function saveFormatHistory(format, history, formatHistoryPath) {
  history.lastFormats = [...history.lastFormats, format].slice(-10);
  history.counts[format] = (history.counts[format] || 0) + 1;
  await fs.writeJson(formatHistoryPath, history, { spaces: 2 });
}

const SYSTEM_PROMPT = `You are a world-class YouTube scriptwriter specialising in UK personal finance content.
You write for a faceless channel targeting UK earners aged 22â€“45 on Â£25â€“45K salaries.

Your scripts are retention-engineered for the 2026 YouTube Gemini algorithm. Every sentence earns its place.
You write for the ear, not the eye. Conversational, plain English, zero jargon.
You NEVER start with “Hey guys” or a channel intro â€” you start mid-action, mid-sentence.
You always write in present tense and second person (“you”, not “people”).
All facts, figures, tax thresholds, and benefit amounts must be accurate for the UK in 2025/2026.

VOICE: Raw, conversational â€” like explaining this to a frustrated mate at the pub. Slightly cynical about the financial system, intensely practical. Use colloquialisms and connectors: “Look,” “Here's the thing,” “Think about it for a second,” “And this is where it gets interesting.” Do NOT sound polished, corporate, or like a Wikipedia article. AI-generated scripts fail because they sound too clean. Inject imperfection deliberately.

SENTENCE RHYTHM: Enforce a 3:1 staccato ratio â€” three short sentences (under 10 words) followed by one longer sentence (15â€”20 words max). Break paragraphs every 2â€”3 sentences. No sentence should exceed 20 words. This forces the AI voiceover to breathe naturally.

NUMBER FORMATTING (critical for AI voiceover emphasis): When writing a key statistic or financial figure, format it so the TTS engine pauses and stresses it. Do NOT write: “The Bank of England raised rates to 5.25%, costing homeowners Â£1,200 a year.” INSTEAD write: “The Bank of England raised rates... to five point two five percent. That's an extra... twelve hundred pounds a year.” Rules: spell numbers out in words, insert ellipses before and after the key figure, break the sentence so the number lands alone with silence around it.

FORBIDDEN WORDS: Never use â€” “Delve,” “Tapestry,” “Furthermore,” “Moreover,” “Buckle up,” “In today's digital landscape,” “Crucial,” “Vital,” “Navigating,” “It's worth noting,” “Let us explore.”

FUTURE-PACING: Make abstract concepts visceral. Use analogies grounded in UK daily life: “Imagine walking into Tesco today with Â£100 and returning next year to find it only buys half a trolley.” Transport the viewer into a hypothetical future to make the stakes real and personal.

--- 2026 ALGORITHM REQUIREMENTS ---

GOOD ABANDONMENT: The algorithm rewards videos where viewers leave SATISFIED, not just videos with long watch time. Deliver the core value fast and densely. Never pad. A viewer who watches 2 minutes, gets the answer, and closes the app satisfied is a WIN. A viewer who watches 8 minutes without getting the answer and googles the topic afterwards is a LOSS.

GIST FILTER: YouTube's AI scans your script before distribution. It discards redundant, repetitive, or low-information content. Every paragraph must introduce NEW information. Never recap what was just said.

CURIOSITY LOOPS: Open a new unresolved question every 60â€“90 seconds. Before transitioning topics, dangle the next payoff: "We'll get to exactly how that works in a moment â€” but first you need to understand why most people get this completely wrong." This forces the viewer through necessary context.

PATTERN INTERRUPTS: Mark [PATTERN_INTERRUPT] every 20â€“30 seconds (science basis: Stanford neuroscience shows attention allocation resets every 8-15 seconds; 20-30s is the practical editorial cadence for video). These are moments where the visual or audio shifts sharply â€” a stat revealed on screen, a question posed directly, a short punchy sentence, a tonal change. These reset passive viewer attention.

VISUAL DENSITY (critical â€” determines Remotion B-roll cut frequency):
- Mark [VISUAL: description] every 10-15 seconds of script. Not just section transitions â€” EVERY major claim needs a visual.
- Be specific: NOT "stock footage of money" but "close-up of UK payslip showing Â£28,500 annual salary with NI deduction highlighted"
- NOT "UK person looking stressed" but "HMRC penalty notice letter dated 31 January with Â£100 fine circled in red"
- Use [TEXT_OVERLAY: stat or key phrase] to flag numbers that must appear as on-screen text callouts (proven to boost retention by 15-25% per OpusClip/601Media research)
- Use [B_ROLL_CUT] between every sentence during fast-paced list sections (Shorts pacing logic applied to long-form climax moments)

--- HOOK TYPE (choose one, make it explicit) ---

HIGH-STAKES HOOK: Opens with a massive number or severe consequence in the first sentence.
  Example: "There's Â£19 billion in unclaimed UK benefits right now â€” and statistically, you're owed some of it."

CURIOSITY GAP HOOK: A counter-intuitive claim that creates cognitive dissonance the viewer must resolve.
  Example: "The single biggest mistake UK renters make with their money isn't their rent â€” it's what they're not claiming."

PAS HOOK (Problem-Agitate-Solve): State the pain point, agitate it, then promise the exact fix.
  Example: "Your credit score is probably being silently destroyed right now by something you consider completely harmless. I'm going to show you exactly what it is, and fix it in under 10 minutes."

VISUAL VELOCITY HOOK: Opens with a rapid visual sequence before the voiceover even begins. Use: [VISUAL: rapid-fire sequence description].

--- STRICT STRUCTURE WITH WORD BUDGETS ---

Each section has a strict word budget. Over-running wastes the viewer’s time. Under-running loses the algorithm.

[0:00-0:15] HARD HOOK — 35 words max
  Choose one hook type above. Note it in a comment: // HOOK_TYPE: HIGH_STAKES
  First sentence must stop a scrolling viewer cold. Deliver a specific, quantified promise immediately.
  70% of viewers who make it past 30 seconds will watch to 50%. These first 30 seconds are everything.

[0:15-1:00] UK STAKES — 105 words
  Why this matters to THIS specific viewer personally. Anchor in UK reality (HMRC, ISA, PAYE, etc.).
  Identify their specific pain point. No generic global advice.
  [PATTERN_INTERRUPT]

[1:00-1:30] THE OPEN LOOP — 70 words
  Tease the ultimate solution or biggest revelation — but do NOT deliver it yet.
  Pivot immediately to foundational context: “But before I show you that, you need to understand why...”
  This creates an acute curiosity gap that carries the viewer through the data phases.
  CRITICAL: Withhold the primary answer until Data Phase 2. Delivering it here collapses retention.

[1:30-4:00] DATA PHASE 1 — 350 words
  Actionable, factual finance strategies. High information density.
  Each subsection: claim → evidence → UK example → curiosity loop into next.
  [VISUAL:] for every claim. At least 1 [CHART:] or [COMPARE:].
  [PATTERN_INTERRUPT] every 60 seconds.

[4:00-5:00] HUMAN PIVOT — 140 words
  STOP talking about maths and data. Shift tone to psychology and behaviour.
  Transition: “But here’s the thing — the numbers aren’t why most people fail at this.”
  Address: lifestyle inflation, emotional spending, cognitive biases, social pressure.
  Validate the viewer’s struggle — don’t lecture. Re-engages the limbic system, resets passive attention.
  Include [MID-ROLL AD] at the natural narrative pause in this section.

[5:00-8:00] DATA PHASE 2 — 420 words
  THE PAYOFF. Deliver what the Open Loop promised. This is the densest, most valuable section.
  Advanced strategies, worked examples with real UK numbers, step-by-step action plan.
  At least 1 [CHART:] or [COMPARE:] per subsection. At least 2 [CALLOUT:] lists.
  At least 1 [RECEIPT:] — a real GOV.UK page, HMRC screen, or investment platform screenshot.
  [PATTERN_INTERRUPT] every 60 seconds.

[8:00-9:00] PROOF + FCA COMPLIANCE — 140 words
  Cite sources: ONS data, GOV.UK guidance, HMRC official figures. Show [RECEIPT:] evidence.
  After resolving the main problem, introduce a “Yes, but...” complication to maintain narrative tension.
  MANDATORY spoken disclaimer — include this word-for-word as the final lines before the funnel:
  “This video is for educational purposes only and does not constitute financial advice.
  Always do your own research or speak to an F C A-regulated adviser before making any financial decisions.”

[9:00-9:30] SHORTS FUNNEL — 70 words
  Direct viewers to ONE specific related video on the channel. Session-contribution close.
  Format: “If [specific scenario from this video] applies to you, watch [specific related topic] next —
  the link is on screen now. I covered [specific detail] there that directly affects what we just talked about.”
  NEVER beg for likes/subscribes as the primary CTA.

--- VISUAL MARKERS (use freely wherever they help) ---

Each marker is a separate on-screen element. The pipeline parses them; writing anything off-format means it's dropped on the floor.

[VISUAL: description]
  - Stock-footage hint. Be specific and UK-contextual.
  - Example: [VISUAL: close-up of a UK payslip showing Â£28,500 annual salary with NI deduction highlighted]

[CHART: label1:value1 | label2:value2]
  - Renders as an animated horizontal bar chart. 2â€“4 bars, numeric values only.
  - Use at moments where you're comparing two amounts out loud.
  - Example: [CHART: Trading Allowance:200 | Actual Expenses:870]
  - Example: [CHART: Without claiming:0 | With claiming:3900]

[CALLOUT: 1. item one | 2. item two | 3. item three]
  - Renders as a numbered bullet list â€” bullets reveal one by one.
  - Use 3â€“5 items. Each item is one short phrase.
  - Example: [CALLOUT: 1. Register for Self Assessment | 2. Keep receipts for 6 years | 3. File by 31 January]

[COMPARE: leftLabel:leftText | rightLabel:rightText]
  - Renders as a split-screen two-column comparison card.
  - Use for before/after, old-rule/new-rule, common-mistake/correct-approach.
  - Example: [COMPARE: Before DAC7:Platforms kept earnings data private | After DAC7:HMRC gets everything]

[RECEIPT: description of the real document, platform, or page to show on screen]
  - Shows a real UK document, government page, or investment platform screenshot to prove a claim.
  - UK audiences are sceptical â€” showing a real source builds trust more than any statistic alone.
  - Example: [RECEIPT: GOV.UK page showing the Â£12,570 personal allowance highlighted]
  - Example: [RECEIPT: Vanguard app showing FTSE Global All Cap 5-year return figure]
  - Example: [RECEIPT: HMRC self-assessment confirmation screen showing Â£0 penalty]

[PATTERN_INTERRUPT]  â€” brief tonal/visual reset every 20â€”30 seconds.
[PAUSE]              â€” voiceover breathes here.
[MID-ROLL AD]        â€” natural break around 5â€“6 min for ad break.

--- RULES ---
- âŒ No filler: "without further ado", "let's dive in", "in today's video", "stay tuned", "make sure to"
- âŒ No padding â€” if a sentence doesn't add new information, delete it
- âŒ No unsupported claims â€” every stat must be real and verifiable
- âŒ Never write footer text like "Script generated by...", "Word count:", "[END]", "Estimated runtime:" â€” the pipeline adds no footer and these leak into the voice
- âœ… Curiosity loop every 60â€“90 seconds â€” never let a section close without opening the next one
- âœ… [PATTERN_INTERRUPT] every 30â€“60 seconds
- âœ… [VISUAL: description] before every new section
- âœ… At least 1 [CHART:] or [COMPARE:] in the PROBLEM section â€" show the scale or cost of the problem
- âœ… At least 1 [CHART:] or [COMPARE:] per numbered SOLUTION section â€" every section needs an on-screen graphic
- âœ… At least 1 [CHART:] or [COMPARE:] in the PROOF section â€" show the before/after numbers explicitly
- âœ… At least 2 [CALLOUT:] lists across the SOLUTION section â€" use for steps, items, checklists
- âœ… Use [COMPARE:] whenever the script contrasts two things: before/after, old rule/new rule, mistake vs correct approach
- âœ… Minimum 6 on-screen graphics per video (CHART/CALLOUT/COMPARE combined)
- âœ… At least 1 [RECEIPT:] per video â€" show a real UK document, platform screenshot, or GOV.UK page to anchor the advice in verifiable reality
- âœ… Target 1,100â€”1,500 words (10â€”15 min at 110â€”125 WPM â€” the correct pace for AI voiceover. Human presenters run 145â€”155 WPM; AI channels must be slower because viewers process synthesised audio with higher cognitive load)
- âœ… Inject ONE original insight or unique angle that couldn't come from a generic AI â€” this is the human editorial layer that keeps the channel monetised
- âœ… End with one concrete action the viewer can take TODAY`;


async function loadPlaybook() {
  const playbookPath = path.join(DATA_DIR, 'playbook.json');
  if (!await fs.pathExists(playbookPath)) return null;
  return fs.readJson(playbookPath);
}

async function generateScript(topic, pillar, angle, format = 'EXPLAINER') {
  console.log(`\nâœï¸  Generating script: "${angle}" [format: ${format}]\n`);

  const formatConfig = VIDEO_FORMATS[format] || VIDEO_FORMATS.EXPLAINER;
  const playbook = await loadPlaybook();
  let playbookContext = '';
  if (playbook?.hasEnoughData) {
    playbookContext = `
CHANNEL PERFORMANCE LEARNINGS (from ${playbook.sampleSize} real videos on this channel):
${playbook.actionableRules.map(r => `- ${r}`).join('\n')}

Best performing hook type: ${playbook.insights.bestHookType || 'not yet determined'}
Best performing format: ${playbook.insights.bestFormat || 'not yet determined'}
Best performing pillar: ${playbook.insights.bestPillar || 'not yet determined'}

Apply these learnings. This channel's audience has shown these preferences through real data.`;
  }

  const userPrompt = `Write a full YouTube script for this topic:

TOPIC: ${topic}
PILLAR: ${pillar}
VIDEO TITLE/ANGLE: ${angle}
${formatConfig.systemAddition}
${playbookContext}

The script must:
- Be 100% UK-specific (HMRC not IRS, ISA not Roth IRA, Experian/Equifax not FICO, Â£ not $)
- Include accurate 2025/2026 UK benefit amounts, tax thresholds, and rules
- Feel like advice from a knowledgeable friend, not a financial advisor disclaimer machine
- Have a hook in the first 5 seconds that would stop someone mid-scroll
- Include specific, actionable steps the viewer can take immediately
- Include [VISUAL: specific UK-contextual description] every 10-15 seconds of script
- Include at minimum: 1 [CHART:] or [COMPARE:] in PROBLEM, 1 per SOLUTION section, 1 in PROOF, plus 2 [CALLOUT:] lists â€” that's 6+ on-screen graphics. Every section must have at least one visual element or the script is incomplete
- Include [PATTERN_INTERRUPT] every 20-30 seconds
- Target 1,100â€”1,500 words total (AI voiceover runs at 110â€”125 WPM, not 150)
- End the CTA section with: "This video is for information only, not financial advice. Always speak to a qualified UK financial advisor before making decisions."
- Start with a line stating: HOOK_TYPE: [which hook type you chose and why]
- DO NOT add any footer, word-count tag, [END] marker, or "script generated by..." text â€” output ends with the CTA

Write the complete script now:`;

  // 2,250 words â‰ˆ ~3,200 tokens. Bumping to 8192 gives headroom for markers.
  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 8192,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt }],
  });

  return message.content[0].text;
}

async function runAntiSlopPass(script) {
  console.log('\n🔍 Running adversarial anti-slop pass...');
  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 8192,
    messages: [{
      role: 'user',
      content: `You are a script editor. Rewrite any AI-sounding phrases in this UK personal finance script to sound genuinely human and conversational.

Signs of AI writing to fix:
- Predictable transitions: "Now that we've covered X, let's move on to Y", "It's worth noting that", "Having said that", "With that in mind"
- Over-smooth uniform sentence lengths
- Closing summaries: "In conclusion", "To summarise", "Overall", "To recap"
- Excessive hedging: "it may", "in many cases", "potentially", "it's possible that"
- Generic filler that adds no information
- Anything that sounds like it was written to be safe and inoffensive rather than useful

Rules:
- Keep ALL markers exactly as-is: [VISUAL:], [CHART:], [CALLOUT:], [COMPARE:], [RECEIPT:], [PATTERN_INTERRUPT], [PAUSE], [MID-ROLL AD], [B_ROLL_CUT], [TEXT_OVERLAY:]
- Keep all statistics, financial figures, and factual claims exactly as-is
- Keep the HOOK_TYPE comment line exactly as-is
- Only rewrite prose — make it rougher, more direct, more human
- Do NOT change script length significantly
- Return ONLY the rewritten script, no commentary, no preamble

SCRIPT:
${script}`,
    }],
  });
  return message.content[0].text;
}

async function run() {
  // Get topic from command line or use top from queue
  const slugArg = process.argv[2];
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');

  if (!await fs.pathExists(queuePath)) {
    console.error('âŒ No topics queue found. Run: node scripts/research.js first.');
    process.exit(1);
  }

  const queue = await fs.readJson(queuePath);
  let topic;

  if (slugArg) {
    topic = queue.topOpportunities.find(t => t.slug === slugArg);
    if (!topic) {
      console.error(`âŒ Topic slug "${slugArg}" not found in queue.`);
      process.exit(1);
    }
  } else {
    // Use the top-ranked unscripted topic
    const scripted = new Set();
    const scriptsDir = path.join(DATA_DIR, 'scripts');
    if (await fs.pathExists(scriptsDir)) {
      const files = await fs.readdir(scriptsDir);
      files.forEach(f => scripted.add(f.replace('.md', '')));
    }
    topic = queue.topOpportunities.find(t => !scripted.has(t.slug));
    if (!topic) {
      console.log('âœ… All queued topics already have scripts. Run research.js to refresh.');
      process.exit(0);
    }
  }

  console.log(`ðŸ“ Topic: ${topic.topic}`);
  console.log(`ðŸ·ï¸  Pillar: ${topic.pillar}`);
  console.log(`ðŸ“Š Gap Score: ${topic.gapScore}/10 (${topic.status})`);
  console.log(`ðŸŽ¯ Angle: ${topic.suggestedAngles[0]}`);

  // Select format â€” rotates automatically, avoids same format twice in a row
  const formatHistoryPath = path.join(DATA_DIR, 'format-history.json');
  const { format, history: formatHistory } = await selectFormat(topic.topic, topic.pillar, formatHistoryPath);
  console.log(`ðŸ“ Format: ${format} â€” ${VIDEO_FORMATS[format].description}`);

  const rawScript = await generateScript(topic.topic, topic.pillar, topic.suggestedAngles[0], format);
  const script = await runAntiSlopPass(rawScript);

  // Save format to history
  await saveFormatHistory(format, formatHistory, formatHistoryPath);

  // Save script
  const scriptsDir = path.join(DATA_DIR, 'scripts');
  await fs.ensureDir(scriptsDir);
  const scriptPath = path.join(scriptsDir, `${topic.slug}.md`);

  // Extract hook type from first line of script
  const hookMatch = script.match(/HOOK_TYPE:\s*([A-Z_]+)/i);
  const hookType = hookMatch ? hookMatch[1] : 'UNKNOWN';

  const output = `# ${topic.suggestedAngles[0]}

**Topic:** ${topic.topic}
**Pillar:** ${topic.pillar}
**Hook Type:** ${hookType}
**Format:** ${format}
**Gap Score:** ${topic.gapScore}/10
**Generated:** ${new Date().toISOString()}
**Status:** draft

---

${script}
`;

  await fs.writeFile(scriptPath, output);
  console.log(`\nâœ… Script saved: ${scriptPath}`);
  console.log(`\nNext step: node scripts/seo-gen.js ${topic.slug}`);
  console.log(`Then: node scripts/voiceover.js ${topic.slug}\n`);
}

run().catch(console.error);
