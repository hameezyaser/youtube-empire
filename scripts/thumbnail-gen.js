/**
 * thumbnail-gen.js
 * Generates 3 thumbnail briefs per video using Claude.
 * Each brief is a detailed creative spec ready for Canva or an AI image tool.
 * Run: node scripts/thumbnail-gen.js [topic-slug]
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Proven UK personal finance thumbnail styles
const THUMBNAIL_STYLES = {
  URGENCY: {
    name: 'Urgency/Warning',
    palette: ['#FF3B3B', '#FFFFFF', '#1A1A1A'],
    description: 'Red background, white bold text, warning icon or shocked expression stock image',
    bestFor: ['Benefits', 'SideHustle', 'Credit'],
  },
  MONEY: {
    name: 'Money/Success',
    palette: ['#00A550', '#FFFFFF', '#FFD700'],
    description: 'Green background suggesting money/growth, pound sign or banknote imagery',
    bestFor: ['YoungPro', 'Milestones'],
  },
  TRUST: {
    name: 'Trust/Education',
    palette: ['#1E3A5F', '#FFFFFF', '#4FC3F7'],
    description: 'Deep navy blue background, clean white text, professional data/chart overlay',
    bestFor: ['YoungPro', 'Milestones', 'Benefits'],
  },
  CURIOSITY: {
    name: 'Curiosity/Reveal',
    palette: ['#6C3483', '#FFFFFF', '#F39C12'],
    description: 'Purple/mystery background, question mark or "?" element, intriguing imagery',
    bestFor: ['Credit', 'SideHustle', 'Benefits'],
  },
};

async function generateThumbnailBriefs(title, topic, pillar, scriptExcerpt) {
  const prompt = `You are a world-class YouTube thumbnail designer specialising in UK personal finance.

Generate 3 distinct thumbnail concepts for this video:

TITLE: ${title}
TOPIC: ${topic}
PILLAR: ${pillar}
SCRIPT HOOK (first 200 chars): ${scriptExcerpt.slice(0, 200)}

--- 2026 THUMBNAIL RULES FOR FINANCE ---

CRITICAL: For UK personal finance content, removing faces and using data visualization yields SUPERIOR CTR over face-based thumbnails. Do NOT include faces. Viewers in this niche want proof of expertise and utility — they want to see data, objects, and specific financial visuals, not a person's expression.

TITLE ≠ THUMBNAIL: The thumbnail text and the video title must NEVER use the same words. They work as a unit to bridge a curiosity gap. The thumbnail raises the question; the title specifies the answer (or vice versa).

DESIGN CONSTRAINTS: Maximum 3 visual elements on the frame. Maximum 5 words of text. Minimum 4.5:1 contrast ratio. Must be readable as a 120px thumbnail on mobile.

Generate exactly 4 variants, each using a distinct psychological mechanism. Do NOT reuse the same layout approach across variants — they must look completely different from each other.

Variant A — OBJECT FOCUS + DATA (logic and scale)
  Use: A single high-contrast object (pound coins, HMRC letter, payslip, bank statement, utility bill) dominating 70% of the frame. Object must be UK-specific and instantly recognisable. Overlay a stark number or percentage in bold Impact font.
  Layout: Object fills left 65%, text stack right 35%. OR object full-width, text overlaid bottom-left corner.
  Psychology: "I need to understand this number." (works via specificity — vague thumbnails get scrolled past)

Variant B — EXTREME TEXT + HIGH CONTRAST (urgency and alarm)
  Use: Pure black, deep red (#8B0000), or electric blue background ONLY. 2–3 massive words, min 120px equivalent. Zero or one minimal accent image.
  Layout: Text centred vertically, stacked. Maximum 3 words total on the entire frame.
  Forbidden words: "important", "video", "watch", "click" — too generic.
  Proven words: "THEY LIED", "FREE MONEY", "YOU'RE OWED", "STOP PAYING", "CLAIM NOW", "HIDDEN TAX", "UNCLAIMED"
  Psychology: "I need to act on this NOW." (scroll-stop via visual disruption)

Variant C — BEFORE/AFTER FINANCIAL STAKES (curiosity and financial envy)
  Use: Split screen OR dramatic financial metric with visible direction. Examples: "£0 → £1,400" in massive type. Red downward arrow vs green upward arrow. Bank balance before/after with specific UK amounts.
  Layout: Always show two contrasting states — the problem and the solution — in one frame.
  Psychology: "I need to know what this means for my money." (loss aversion + aspiration simultaneously)

Variant D — SOCIAL PROOF / AUTHORITY SIGNAL (trust and credibility)
  Use: Official-looking document element (HMRC letter header, DWP envelope, GOV.UK logo style — never actual logos, but the visual language of officialdom). Combined with a specific pound amount that feels like it was "discovered" not invented.
  Layout: Document/letter takes 60% of frame, key figure highlighted in yellow marker or red circle. Feels like a screenshot of something real.
  Psychology: "This is a real thing that exists, not an opinion." (trust via institutional visual language)

For each thumbnail, provide:

[
  {
    "variant": "A",
    "psychologicalAppeal": "OBJECT_FOCUS_DATA | EXTREME_TEXT_CONTRAST | DATA_VISUALIZATION",
    "headline": "max 5 words — the ONLY text on the thumbnail (must NOT repeat words from video title)",
    "subtext": "max 3 words secondary text (optional, null if not needed)",
    "backgroundColour": "#hexcode",
    "textColour": "#hexcode",
    "accentColour": "#hexcode",
    "focalImage": "describe the central image specifically — NO human faces. Examples: 'HMRC brown envelope on dark background', 'pound coin stack next to a graph spiking upward', 'UK payslip with amounts visible but name blurred'",
    "composition": "describe layout precisely: e.g. 'Object fills left 70%, 3-word text right 30%' or 'Full black background, 2-word text centred at 200px, red underline accent'",
    "contrastRatio": "estimated ratio, must be >4.5:1",
    "emotionalTrigger": "fear | urgency | greed | curiosity | relief",
    "canvaPrompt": "One sentence to type into Canva AI or Midjourney to generate the background — be specific about UK context",
    "mobileReadable": true,
    "titleCuriosityGap": "One sentence explaining how this thumbnail and the video title work together as a unit to bridge a curiosity gap (they should not overlap)",
    "rationale": "One sentence — why this specific design wins clicks for this specific UK finance topic"
  }
]

Return only valid JSON array (4 objects, variants A through D), no markdown.`;

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 3000,
    messages: [{ role: 'user', content: prompt }],
  });

  let rawText = message.content[0].text.trim();
  rawText = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
  const arrStart = rawText.indexOf('[');
  const arrEnd = rawText.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd !== -1) rawText = rawText.slice(arrStart, arrEnd + 1);
  return JSON.parse(rawText);
}

async function run() {
  const slugArg = process.argv[2];
  if (!slugArg) {
    console.error('Usage: node scripts/thumbnail-gen.js [topic-slug]');
    process.exit(1);
  }

  const scriptPath = path.join(DATA_DIR, 'scripts', `${slugArg}.md`);
  const seoPath = path.join(DATA_DIR, 'seo', `${slugArg}.json`);

  if (!await fs.pathExists(scriptPath)) {
    console.error(`❌ Script not found. Run: node scripts/script-gen.js first.`);
    process.exit(1);
  }

  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  const queue = await fs.readJson(queuePath);
  const topic = queue.topOpportunities.find(t => t.slug === slugArg);

  let winningTitle = topic?.suggestedAngles[0] || slugArg;
  if (await fs.pathExists(seoPath)) {
    const seo = await fs.readJson(seoPath);
    winningTitle = seo.winningTitle || winningTitle;
  }

  const scriptContent = await fs.readFile(scriptPath, 'utf8');

  console.log(`\n🖼️  Generating thumbnail briefs for: "${winningTitle}"\n`);

  const briefs = await generateThumbnailBriefs(
    winningTitle,
    topic?.topic || slugArg,
    topic?.pillar || 'Finance',
    scriptContent
  );

  // Save briefs
  const thumbDir = path.join(DATA_DIR, 'thumbnails');
  await fs.ensureDir(thumbDir);
  const briefPath = path.join(thumbDir, `${slugArg}-briefs.json`);
  await fs.writeJson(briefPath, briefs, { spaces: 2 });

  // Print summary
  console.log(`🎨 THUMBNAIL BRIEFS (${briefs.length} variants):\n`);
  briefs.forEach(b => {
    console.log(`  Variant ${b.variant} — ${b.psychologicalAppeal || b.style || ''}`);
    console.log(`  Headline: "${b.headline}"`);
    console.log(`  Colours: BG ${b.backgroundColour} | Text ${b.textColour}`);
    console.log(`  Focal image: ${b.focalImage}`);
    console.log(`  Why it clicks: ${b.rationale}`);
    console.log(`  Canva prompt: "${b.canvaPrompt}"`);
    console.log('');
  });

  console.log(`✅ Briefs saved: ${briefPath} (4 variants: A=Object/Data, B=Extreme Text, C=Before/After, D=Authority Signal)`);
  console.log('\n📌 HOW TO BUILD IN CANVA:');
  console.log('  1. Go to canva.com → Create → YouTube Thumbnail (1280x720)');
  console.log('  2. Use the Canva AI prompt above to generate the background');
  console.log('  3. Add headline text in Impact or Anton font, max 5 words');
  console.log('  4. Export at 2x for maximum sharpness');
  console.log('\nNext step: node scripts/upload.js', slugArg);
}

run().catch(console.error);
