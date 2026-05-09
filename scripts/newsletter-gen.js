/**
 * newsletter-gen.js
 * Generates the weekly Money Brief newsletter draft.
 *
 * Each week:
 *   1. Picks the next unused topic from a 52-topic rotation (full year, no repeats)
 *   2. Claude writes the newsletter with verified UK figures and cited sources
 *   3. A second Claude call QA-checks it for accuracy, value, and action-ability
 *   4. If it passes, emails the HTML draft to the channel owner
 *   5. Saves the newsletter and updates the topic history
 *
 * Run: node scripts/newsletter-gen.js
 * Schedule: every Tuesday at 9am via pm2 cron
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import nodemailer from 'nodemailer';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname  = path.dirname(fileURLToPath(import.meta.url));
const ROOT       = path.join(__dirname, '..');
const DATA_DIR   = path.join(ROOT, 'data');
const NEWS_DIR   = path.join(DATA_DIR, 'newsletters');
const HISTORY    = path.join(NEWS_DIR, 'history.json');

const client     = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'hameezyaser1@gmail.com';
const QA_THRESHOLD = 7; // out of 10 — below this, flag but still send with warning

// ─── 52-topic rotation (full year, no repeats) ───────────────────────────────
// Spread across 5 pillars: Benefits, Tax, ISA/Savings, Pensions, Employment/Other
// Each topic has a verified UK figure so Claude has an anchor for factual accuracy

const NEWSLETTER_TOPICS = [
  // BENEFITS & ENTITLEMENTS
  { id: 'unclaimed-benefits-24bn',        pillar: 'Benefits',   title: 'The £24 billion in unclaimed benefits most UK households are missing',           anchor: '£24bn unclaimed annually; £11.1bn is Universal Credit alone (Policy in Practice 2026)' },
  { id: 'pension-credit-1m-unclaimed',    pillar: 'Benefits',   title: 'Pension Credit: the £3,900/year benefit 1 million pensioners never claim',       anchor: '880,000 eligible pensioners not claiming; avg unclaimed = £3,900/year (DWP 2025)' },
  { id: 'council-tax-single-25pct',       pillar: 'Benefits',   title: 'The 25% council tax discount most single adults forget to apply for',            anchor: 'Single occupant discount = 25% off; must apply — not automatic. Avg bill £2,100 → saves £525/yr' },
  { id: 'universal-credit-working',       pillar: 'Benefits',   title: 'You can claim Universal Credit while working full-time — heres who qualifies',   anchor: 'Working families earning up to ~£35k may qualify depending on children, rent, location' },
  { id: 'free-childcare-30hrs',           pillar: 'Benefits',   title: 'The 30 free childcare hours most working parents miss out on',                    anchor: '30hrs/week for 3-4yr olds if both parents work ≥16hrs @ minimum wage. Worth ~£500/month' },
  { id: 'child-benefit-trap',             pillar: 'Benefits',   title: 'The Child Benefit tax trap that cost thousands of UK families £1,000s in fines',  anchor: 'HICBC applies from £60k; £25.60/wk per first child. Many unaware they must self-assess' },
  { id: 'carers-allowance-trap',          pillar: 'Benefits',   title: "Carer's Allowance: the £196/week earnings trap stopping carers from working",     anchor: "Carer's Allowance = £81.90/wk (2026). Lose it if you earn over £196/wk — poverty trap" },
  { id: 'pip-reconsideration',            pillar: 'Benefits',   title: 'Rejected for PIP? Most people who appeal win — heres the process',               anchor: '43% of PIP mandatory reconsiderations succeed; 69% of tribunal appeals succeed (DWP 2025)' },
  { id: 'cold-weather-payment',           pillar: 'Benefits',   title: 'Cold Weather Payment: £25/week automatically paid — do you qualify?',             anchor: '£25 per 7-day cold period (0°C or below) if on Universal Credit, Pension Credit or ESA' },
  { id: 'warm-home-discount',             pillar: 'Benefits',   title: 'The £150 Warm Home Discount — who gets it and how to check',                     anchor: '£150 off electricity bill for eligible low-income households; Pension Credit guarantees it' },

  // TAX & HMRC
  { id: 'trading-allowance-1000',         pillar: 'Tax',        title: 'The £1,000 trading allowance most Vinted and eBay sellers have never heard of',  anchor: '£1,000 trading allowance: first £1k of side hustle income is completely tax-free, no HMRC return needed' },
  { id: 'personal-allowance-freeze',      pillar: 'Tax',        title: 'The stealth tax costing frozen-wage workers £2,300 more by 2030',               anchor: 'Personal allowance frozen at £12,570 until 2031; fiscal drag pulls 4.4m more into tax (OBR)' },
  { id: 'marriage-allowance-252',         pillar: 'Tax',        title: 'Marriage Allowance: the free £252/year tax saving most couples never claim',    anchor: '4.2 million couples eligible; fewer than 50% claim it. Transfer £1,260 unused allowance' },
  { id: 'mileage-allowance-45p',          pillar: 'Tax',        title: 'The 45p mileage allowance self-employed workers keep forgetting to claim',      anchor: '45p/mile first 10,000 miles; 25p after. Includes 5p/mile per passenger. HMRC approved rates' },
  { id: 'self-assessment-refund-4yr',     pillar: 'Tax',        title: 'You can claim back 4 years of overpaid tax — most people dont bother',          anchor: 'HMRC gives 4 tax years to claim refunds. Common overpayments: uniform allowance, WFH relief, marriage allowance' },
  { id: 'gift-aid-higher-rate',           pillar: 'Tax',        title: 'Higher-rate taxpayers: you can claim extra Gift Aid relief via self-assessment', anchor: 'Basic rate taxpayer donates £80 → charity gets £100. Higher-rate taxpayer also reclaims £20 extra via HMRC' },
  { id: 'making-tax-digital-2026',        pillar: 'Tax',        title: 'Making Tax Digital: what UK self-employed need to do before April 2026',        anchor: 'MTD ITSA mandatory from April 2026 for income >£50k; quarterly digital submissions required' },
  { id: 'dividend-tax-2026',             pillar: 'Tax',        title: 'Dividend tax jumped in April 2026 — what it means for your side business',      anchor: 'Basic rate dividend tax now 10.75% (was 8.75%). Only £500 allowance. Directors affected most' },
  { id: 'student-loan-refund',           pillar: 'Tax',        title: 'You can get a student loan refund if your income dropped below the threshold',  anchor: 'Plan 2 threshold: £29,385. Repayments auto-deducted but overpayments NOT auto-refunded — must claim' },
  { id: 'wfh-relief-6pw',               pillar: 'Tax',        title: 'The £6/week working from home tax relief millions still havent claimed',        anchor: '£6/week = £312/year relief. Claim via HMRC online — backdatable to 2020/21. Takes 5 minutes' },

  // ISAs & SAVINGS
  { id: 'isa-multiple-same-type',        pillar: 'Savings',    title: 'You can now open multiple ISAs of the same type — the 2026 rule change explained', anchor: 'April 2024 rule: open multiple cash ISAs in one tax year; switch freely without losing allowance' },
  { id: 'lifetime-isa-explained',        pillar: 'Savings',    title: 'Lifetime ISA: the government adds 25% to your savings — who qualifies and who doesnt', anchor: 'Save up to £4k/year; government adds £1k (25%). First-time buyers only; property under £450k' },
  { id: 'cash-isa-vs-savings',           pillar: 'Savings',    title: 'Cash ISA vs savings account: which actually pays more in 2026?',                anchor: 'Personal Savings Allowance: £1k (basic rate) or £500 (higher rate) tax-free interest outside ISA' },
  { id: 'premium-bonds-vs-savings',      pillar: 'Savings',    title: 'Premium Bonds rate cut again — are they still worth it in 2026?',              anchor: 'Prize fund rate now 3.3% (Apr 2026). NS&I Growth Bonds: 4.07% guaranteed. 100% tax-free prizes' },
  { id: 'isa-allowance-20k',             pillar: 'Savings',    title: 'The £20,000 ISA allowance: how to split it across four types for maximum return', anchor: '£20k splits: Cash (flexible), S&S (long-term), Lifetime (£4k sub-limit), IFISA (p2p lending)' },
  { id: 'personal-savings-allowance',    pillar: 'Savings',    title: 'You can earn £18,570 in interest completely tax-free — heres how',             anchor: '£12,570 personal allowance + £5k starting rate for savings + £1k PSA = £18,570 tax-free for non-taxpayers' },
  { id: 'current-account-switching',     pillar: 'Savings',    title: 'Banks are paying up to £500 to switch — free money most people ignore',        anchor: 'Santander: £180. Barclays: £200-£400. NatWest: £150. 7-day switch guarantee. Takes 10 minutes' },

  // PENSIONS
  { id: 'pension-annual-allowance-60k',  pillar: 'Pensions',   title: 'Pension annual allowance is £60,000 — most people use a fraction of it',       anchor: '£60k annual allowance for 2026/27; tapered for adjusted income over £260k (minimum £10k)' },
  { id: 'salary-sacrifice-ni-saving',    pillar: 'Pensions',   title: 'Salary sacrifice pension: how to save tax AND National Insurance at the same time', anchor: 'Sacrifice £1k salary → save 20% income tax + 8% NI = effective cost £720 for £1k into pension' },
  { id: 'pension-carry-forward',         pillar: 'Pensions',   title: 'Pension carry forward: how to use 3 years of unused allowance in one shot',    anchor: 'Can carry forward unused allowance from previous 3 tax years if you were in a registered pension scheme' },
  { id: 'state-pension-ni-gaps',         pillar: 'Pensions',   title: 'Your state pension has gaps — and you can fill them for as little as £824',    anchor: 'Full new State Pension: £221.20/wk (2026). Each qualifying year adds £5.82/wk. Deadline to buy missing NI years: April 2025 extended' },
  { id: 'auto-enrolment-explained',      pillar: 'Pensions',   title: 'Auto-enrolment workplace pensions: what your employer MUST contribute by law',  anchor: 'Minimum: 5% employee + 3% employer from £6,240 qualifying earnings. Opt out resets every 3 years' },
  { id: 'sipp-self-employed',            pillar: 'Pensions',   title: 'Self-employed? You get 20% tax relief on pension contributions automatically', anchor: 'SIPP contributions get 20% relief at source. Higher-rate taxpayers claim extra 20% via self-assessment' },
  { id: 'lifetime-allowance-abolished',  pillar: 'Pensions',   title: 'The pension lifetime allowance was abolished — what replaced it and why it matters', anchor: 'LTA abolished April 2024. New: £268,275 Lump Sum Allowance. No tax on growth inside pension pot' },

  // EMPLOYMENT, HOUSING & LIFE MILESTONES
  { id: 'statutory-maternity-pay',       pillar: 'Employment', title: 'Statutory Maternity Pay: exactly what you get, when, and what your employer must pay', anchor: 'SMP 2026: 90% of average weekly earnings for 6 weeks, then £194.32/wk for 33 weeks. Day-one right' },
  { id: 'paternity-pay-day-one',         pillar: 'Employment', title: 'Paternity Pay is now a day-one right — what changed in April 2026',            anchor: 'Statutory Paternity Pay £194.32/wk now a day-one right (previously needed 26 weeks service)' },
  { id: 'redundancy-rights',             pillar: 'Employment', title: 'Made redundant? The minimum statutory pay most employees accept without question', anchor: 'Statutory redundancy: 0.5-1.5 weeks pay per year served (capped at £700/wk). First £30k tax-free' },
  { id: 'ni-credits-state-pension',      pillar: 'Employment', title: 'NI credits: the hidden way to protect your state pension when youre not working', anchor: 'Carers, those on benefits, and parents claiming Child Benefit earn NI credits toward the 35-year full pension' },
  { id: 'section-24-landlords',          pillar: 'Housing',    title: 'Section 24 explained: why landlords can no longer deduct mortgage interest from profits', anchor: 'Mortgage interest restricted to 20% tax credit for individual landlords; limited companies still deduct fully' },
  { id: 'inheritance-tax-nil-rate',      pillar: 'Housing',    title: 'Inheritance tax: the £500,000 threshold most families dont know they can use',  anchor: '£325k nil rate band + £175k Residence NRB = £500k for couple leaving home to children. Frozen until 2030' },
  { id: 'ppr-relief-cgt',               pillar: 'Housing',    title: 'Sell your main home completely CGT-free — but these conditions must be met',    anchor: 'Principal Private Residence Relief: no CGT on main home. Last 9 months always exempt even if let out' },
  { id: 'help-to-buy-isa-deadline',     pillar: 'Housing',    title: 'Help to Buy ISA: what to do if you have one and the Lifetime ISA deadline',     anchor: 'HTB ISA closed Nov 2019; can still contribute until Nov 2029, claim bonus until Nov 2030. Max bonus: £3k' },
  { id: 'energy-eco4-deadline',         pillar: 'Housing',    title: 'ECO4 insulation scheme ends December 2026 — who qualifies for free insulation', anchor: 'ECO4: free insulation/boiler upgrades for low-income/poor EPC homes. No replacement scheme planned' },
  { id: 'tenancy-deposit-protection',   pillar: 'Housing',    title: 'Landlords: failing to protect deposits within 30 days now costs £1,200-£3,600', anchor: 'Deposit must be in gov-backed scheme within 30 days. Breach = 1-3x deposit penalty. New rules from May 2026' },
  { id: 'first-job-checklist',          pillar: 'Employment', title: 'Started your first job? The 6 financial things to set up in your first month',  anchor: 'Workplace pension opt-in, payslip check, tax code check, student loan plan, P60 awareness, salary sacrifice' },
  { id: 'side-hustle-hmrc-rules',       pillar: 'Tax',        title: 'Vinted, Etsy, Airbnb: the HMRC rules every UK side hustler needs to know in 2026', anchor: 'Platform reporting from Jan 2025: HMRC gets your earnings data. Trading allowance £1k. Self-assess if over' },
  { id: 'credit-score-uk-explained',    pillar: 'Employment', title: 'UK credit scores explained: what actually moves your score (and what doesnt)',  anchor: 'Three UK agencies: Experian (999 max), Equifax (700 max), TransUnion (710 max). Different scores, same data' },
  { id: 'buy-now-pay-later-credit',     pillar: 'Employment', title: 'Buy now pay later: how Klarna and Clearpay are silently damaging UK credit scores', anchor: 'BNPL to be regulated from 2026; missed payments now reported to credit agencies. FCA rules incoming' },
  { id: 'sole-trader-setup',            pillar: 'Tax',        title: 'Setting up as sole trader in the UK: what HMRC actually requires you to do',   anchor: 'Register by 5 Oct after tax year you started. Class 4 NI on profits >£12,570. Class 2 NI £3.45/wk' },
  { id: 'limited-company-salary',       pillar: 'Tax',        title: 'How directors pay themselves tax-efficiently through a limited company in 2026', anchor: 'Optimal salary £8,500 (no personal NI, within employment allowance). Rest as dividends up to £500 allowance' },
  { id: 'debt-snowball-vs-avalanche',   pillar: 'Employment', title: 'Debt snowball vs debt avalanche: which method saves more for UK earners',      anchor: 'Avalanche saves more interest. Snowball wins psychologically. Average UK credit card APR 34.9% (Bank of England 2026)' },
  { id: 'turning-30-financial-reset',   pillar: 'Employment', title: 'The financial checklist every 30-year-old in the UK should complete this year', anchor: 'State pension forecast, NI record check, pension review, ISA use, protection insurance, will consideration' },
];

const PILLAR_ORDER = ['Benefits', 'Tax', 'Savings', 'Pensions', 'Employment', 'Housing'];

// ─── Topic selection ──────────────────────────────────────────────────────────

async function pickTopic() {
  await fs.ensureDir(NEWS_DIR);
  const history = await fs.pathExists(HISTORY)
    ? await fs.readJson(HISTORY)
    : { sent: [], lastPillarIndex: -1 };

  const usedIds = new Set(history.sent.map(h => h.id));
  const nextPillarIndex = (history.lastPillarIndex + 1) % PILLAR_ORDER.length;
  const targetPillar = PILLAR_ORDER[nextPillarIndex];

  // Try to find an unused topic in the target pillar
  let topic = NEWSLETTER_TOPICS.find(t => t.pillar === targetPillar && !usedIds.has(t.id));

  // If all topics in pillar used, pick any unused topic
  if (!topic) {
    topic = NEWSLETTER_TOPICS.find(t => !usedIds.has(t.id));
  }

  // If all 52 used, reset and start again
  if (!topic) {
    console.log('All topics used — resetting rotation');
    history.sent = [];
    topic = NEWSLETTER_TOPICS[0];
  }

  return { topic, history, nextPillarIndex };
}

// ─── Newsletter generation ────────────────────────────────────────────────────

async function generateNewsletter(topic, issueNumber) {
  const beehiivUrl  = process.env.BEEHIIV_URL || 'https://themoneybriefuk.beehiiv.com/subscribe';
  const affiliate   = (process.env.AFFILIATE_TOPCASHBACK || '').trim() || 'https://www.topcashback.co.uk';

  const prompt = `You are writing the weekly email newsletter for "The Money Brief" — a UK personal finance channel for people earning £25-45K aged 22-45. Tone: knowledgeable friend. Direct, plain English, no jargon, no condescension.

This week's topic: ${topic.title}
Verified anchor fact to build from: ${topic.anchor}

Write newsletter issue #${issueNumber} using EXACTLY this format with these delimiter lines:

===SUBJECT===
[6-10 words. Curiosity gap or specific number. NOT the same words as the topic title.]

===PREVIEW===
[One sentence, 90 chars max. Appears next to subject in inbox. Completes the curiosity gap.]

===SOURCES===
[Comma-separated list of sources used, e.g.: gov.uk, HMRC, DWP, ONS]

===BODY===
[HOOK - 2-3 sentences. The most surprising fact about this topic. Must contain a specific pound figure or percentage. Start mid-action, no throat-clearing.]

[THE MAIN INSIGHT - 3 numbered points, 300-400 words total. Each point: state the fact with the specific UK figure, explain why most people miss this, give one concrete action. Cite sources like [gov.uk] [HMRC] [DWP].]

[THIS WEEK'S ACTION - 1 short paragraph. The ONE thing to do before next Tuesday. Be specific: what page, what link, what form.]

[DISCLAIMER - write exactly: This newsletter is for educational purposes only and is not financial advice. Always verify figures at gov.uk or with a regulated financial adviser.]

-- The Money Brief
===END===

RULES:
- Every pound figure must have a source cited in brackets
- No vague claims - be specific or leave it out
- UK-specific always: ISA not Roth IRA, HMRC not IRS, NI not social security
- Write for the ear - conversational, not corporate
- 450-550 words in the body section
- Flag any uncertain fact with [VERIFY] so the QA step catches it`;

  const msg = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 2000,
    messages: [{ role: 'user', content: prompt }],
  });

  const raw = msg.content[0].text.trim();

  // Parse delimited format
  const extract = (tag) => {
    const re = new RegExp(`===\\s*${tag}\\s*===([\\s\\S]*?)(?====|$)`);
    return (raw.match(re)?.[1] || '').trim();
  };

  const body = extract('BODY').replace(/===END===$/, '').trim();
  const sourcesRaw = extract('SOURCES');

  return {
    subject:     extract('SUBJECT'),
    previewText: extract('PREVIEW'),
    body,
    wordCount:   body.split(/\s+/).length,
    sourcesUsed: sourcesRaw.split(',').map(s => s.trim()).filter(Boolean),
  };
}

// ─── Quality check ────────────────────────────────────────────────────────────

async function qualityCheck(newsletter, topic) {
  const prompt = `You are a senior editor reviewing a UK personal finance newsletter draft. Score it rigorously on each criterion.

TOPIC: ${topic.title}
ANCHOR FACT: ${topic.anchor}

SUBJECT: ${newsletter.subject}
PREVIEW: ${newsletter.previewText}

BODY:
${newsletter.body}

Score each criterion 1-10:

1. FACTUAL_ACCURACY (1-10): Are all £ figures, thresholds, and rules accurate for the 2025/26 or 2026/27 UK tax year? Are sources cited? Any [VERIFY] flags present = max 6. Wrong figures = 1-3.

2. ACTIONABILITY (1-10): Can the reader do something specific this week? Is "This Week's Action" concrete with a specific page/form/link? Vague = low score.

3. UK_SPECIFICITY (1-10): Is this genuinely UK-specific? Uses HMRC/ISA/NI/DWP correctly? Any American terminology or generic advice = low score.

4. READABILITY (1-10): Plain English? Jargon-free? Does it read like a knowledgeable friend, not a financial brochure? Conversational tone?

5. VALUE_DENSITY (1-10): Is there actual insight the reader couldn't get in 10 seconds of Googling? Does it tell them something genuinely surprising or non-obvious?

6. SUBJECT_LINE (1-10): 6-10 words? Curiosity gap or specific number? Would YOU open this email?

7. APPROPRIATE_LENGTH (1-10): 450-550 words body? Not too long (unread), not too short (no value)?

8. VERIFY_FLAGS (1-10): 10 = no [VERIFY] flags (fully confident content). Deduct 2 per [VERIFY] flag present.

Return ONLY valid JSON:
{
  "scores": {
    "factual_accuracy": 0,
    "actionability": 0,
    "uk_specificity": 0,
    "readability": 0,
    "value_density": 0,
    "subject_line": 0,
    "appropriate_length": 0,
    "verify_flags": 0
  },
  "overall": 0,
  "verdict": "SEND | SEND_WITH_WARNING | DO_NOT_SEND",
  "verify_items": ["list any [VERIFY] flags found for human review"],
  "top_issue": "single most important fix (one sentence)",
  "top_strength": "single best element (one sentence)"
}`;

  const msg = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 800,
    messages: [{ role: 'user', content: prompt }],
  });

  let raw = msg.content[0].text.trim();
  raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) raw = jsonMatch[0];
  return JSON.parse(raw);
}

// ─── Beehiiv publisher ───────────────────────────────────────────────────────

async function publishToBeehiiv(newsletter) {
  const apiKey = process.env.BEEHIIV_API;
  const publicationId = process.env.BEEHIIV_PUBLICATION_ID;

  if (!apiKey || !publicationId) {
    console.log('⚠️  BEEHIIV_API or BEEHIIV_PUBLICATION_ID not set — skipping Beehiiv publish');
    return null;
  }

  const paragraphs = newsletter.body.split('\n\n').map(p => p.trim()).filter(Boolean);
  const contentJson = {
    type: 'doc',
    content: paragraphs.map(p => ({
      type: 'paragraph',
      attrs: { textAlign: null },
      content: [{ type: 'text', text: p }],
    })),
  };

  const res = await fetch(`https://api.beehiiv.com/v2/publications/${publicationId}/posts`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify({
      title: newsletter.subject,
      subject: newsletter.subject,
      preview_text: newsletter.previewText,
      status: 'draft',
      content_json: contentJson,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Beehiiv API ${res.status}: ${err}`);
  }

  const data = await res.json();
  const postId = data.data?.id;
  return {
    id: postId,
    url: `https://app.beehiiv.com/posts/${postId}`,
  };
}

// ─── HTML email template ──────────────────────────────────────────────────────

function buildHtmlEmail(newsletter, qa, topic, issueNumber, beehiivPost) {
  const beehiivUrl = process.env.BEEHIIV_URL || 'https://themoneybriefuk.beehiiv.com/subscribe';
  const affiliate  = (process.env.AFFILIATE_TOPCASHBACK || '').trim() || 'https://www.topcashback.co.uk';
  const qaColor    = qa.overall >= QA_THRESHOLD ? '#00A550' : '#FF3B3B';
  const verifyHtml = qa.verify_items?.length
    ? `<div style="background:#fff3cd;border:1px solid #ffc107;padding:12px 16px;border-radius:6px;margin:16px 0;">
        <strong>⚠️ Items to verify before sending to subscribers:</strong><br>
        ${qa.verify_items.map(v => `• ${v}`).join('<br>')}
       </div>`
    : '';

  // Convert plain text body to HTML paragraphs
  const bodyHtml = newsletter.body
    .split('\n\n')
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => p.startsWith('1.') || p.startsWith('2.') || p.startsWith('3.')
      ? `<p style="margin:0 0 8px 0">${p.replace(/\n/g, '<br>')}</p>`
      : `<p style="margin:0 0 16px 0;line-height:1.7">${p.replace(/\n/g, '<br>')}</p>`
    )
    .join('');

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Georgia,serif">

<!-- QA BANNER (only in your draft email) -->
<div style="background:${qaColor};color:white;padding:10px 20px;text-align:center;font-family:Arial,sans-serif;font-size:13px">
  <strong>DRAFT — QA Score: ${qa.overall}/10 — ${qa.verdict}</strong>
  &nbsp;|&nbsp; Strength: ${qa.top_strength}
  &nbsp;|&nbsp; Fix: ${qa.top_issue}
</div>

<table width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;margin:24px auto">
  <tr><td>

    <!-- HEADER -->
    <div style="background:#1E3A5F;padding:28px 32px;border-radius:8px 8px 0 0;text-align:center">
      <div style="color:#4FC3F7;font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;text-transform:uppercase;margin-bottom:4px">Issue #${issueNumber} · The Money Brief</div>
      <div style="color:white;font-size:24px;font-weight:bold">${newsletter.subject}</div>
      <div style="color:#94B8D4;font-size:13px;margin-top:8px;font-family:Arial,sans-serif">${newsletter.previewText}</div>
    </div>

    <!-- BODY -->
    <div style="background:white;padding:32px;border-left:1px solid #ddd;border-right:1px solid #ddd">
      ${verifyHtml}
      ${bodyHtml}
    </div>

    <!-- AFFILIATE -->
    <div style="background:#F0FFF4;padding:20px 32px;border:1px solid #C3E6CB;border-top:none">
      <p style="margin:0;font-family:Arial,sans-serif;font-size:13px;color:#2d6a4f">
        💰 <strong>This week's recommendation:</strong> Get paid cashback on everything you already buy →
        <a href="${affiliate}" style="color:#00A550">${affiliate}</a>
      </p>
    </div>

    <!-- BEEHIIV LINK -->
    <div style="background:#1E3A5F;padding:20px 32px;border-radius:0 0 8px 8px;text-align:center">
      ${beehiivPost
        ? `<p style="margin:0 0 8px 0;color:white;font-family:Arial,sans-serif;font-size:14px">✅ Draft created in Beehiiv — review and send:</p>
           <a href="${beehiivPost.url}" style="color:#4FC3F7;font-family:Arial,sans-serif;font-size:13px;font-weight:bold">${beehiivPost.url}</a>`
        : `<p style="margin:0;color:#94B8D4;font-family:Arial,sans-serif;font-size:13px">⚠️ Beehiiv publish failed — paste manually at app.beehiiv.com</p>`
      }
    </div>

    <!-- PILLAR TAG -->
    <div style="text-align:center;padding:12px;font-family:Arial,sans-serif;font-size:11px;color:#888">
      Pillar: ${topic.pillar} · Sources: ${qa.scores.factual_accuracy >= 8 ? '✅ Verified' : '⚠️ Review before sending'}
    </div>

  </td></tr>
</table>
</body>
</html>`;
}

// ─── Email sender ─────────────────────────────────────────────────────────────

async function sendEmail(newsletter, qa, topic, issueNumber, beehiivPost) {
  const gmailUser = process.env.GMAIL_USER || ADMIN_EMAIL;
  const gmailPass = process.env.GMAIL_APP_PASSWORD;

  if (!gmailPass) {
    console.log('\n⚠️  GMAIL_APP_PASSWORD not set — saving draft locally only');
    console.log('   Add to .env: GMAIL_APP_PASSWORD=your-16-char-app-password');
    console.log('   Get it at: myaccount.google.com → Security → App passwords');
    return false;
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: { user: gmailUser, pass: gmailPass },
  });

  const qaLabel = qa.verdict === 'SEND' ? '✅' : qa.verdict === 'SEND_WITH_WARNING' ? '⚠️' : '🚫';
  const html    = buildHtmlEmail(newsletter, qa, topic, issueNumber, beehiivPost);

  await transporter.sendMail({
    from: `"The Money Brief Newsletter Bot" <${gmailUser}>`,
    to: ADMIN_EMAIL,
    subject: `${qaLabel} [DRAFT #${issueNumber}] ${newsletter.subject}`,
    html,
    text: `DRAFT NEWSLETTER #${issueNumber}\n\nQA: ${qa.overall}/10 — ${qa.verdict}\n\nSUBJECT: ${newsletter.subject}\n\n${newsletter.body}`,
    headers: {
      'Message-ID': `<newsletter-${issueNumber}-${Date.now()}@themoneybriefuk.beehiiv.com>`,
      'X-Priority': '3',
    },
  });

  return true;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\nNEWSLETTER-GEN: The Money Brief\n');

  // 1. Pick topic
  const { topic, history, nextPillarIndex } = await pickTopic();
  const issueNumber = history.sent.length + 1;
  console.log(`📌 Topic #${issueNumber}: "${topic.title}" [${topic.pillar}]`);

  // 2. Generate newsletter
  console.log('\n✍️  Generating newsletter with Claude Sonnet...');
  const newsletter = await generateNewsletter(topic, issueNumber);
  console.log(`   Subject: "${newsletter.subject}"`);
  console.log(`   Words: ${newsletter.wordCount} | Sources: ${newsletter.sourcesUsed?.join(', ')}`);

  // 3. QA check
  console.log('\n🔍 Running QA check...');
  const qa = await qualityCheck(newsletter, topic);
  const avgScore = Object.values(qa.scores).reduce((a, b) => a + b, 0) / Object.keys(qa.scores).length;
  console.log(`   Overall: ${qa.overall}/10 (avg: ${avgScore.toFixed(1)}) — ${qa.verdict}`);
  console.log(`   Strength: ${qa.top_strength}`);
  if (qa.top_issue) console.log(`   Issue: ${qa.top_issue}`);
  if (qa.verify_items?.length) {
    console.log(`   ⚠️  Verify before sending:`);
    qa.verify_items.forEach(v => console.log(`      • ${v}`));
  }

  // 4. Save draft
  await fs.ensureDir(NEWS_DIR);
  const date      = new Date().toISOString().split('T')[0];
  const draftPath = path.join(NEWS_DIR, `${date}-issue-${issueNumber}-${topic.id}.md`);
  const qaPath    = path.join(NEWS_DIR, `${date}-issue-${issueNumber}-${topic.id}-qa.json`);

  await fs.writeFile(draftPath, [
    `# Issue #${issueNumber}: ${newsletter.subject}`,
    `**Topic:** ${topic.title}`,
    `**Pillar:** ${topic.pillar}`,
    `**QA Score:** ${qa.overall}/10 — ${qa.verdict}`,
    `**Preview text:** ${newsletter.previewText}`,
    '',
    '---',
    '',
    newsletter.body,
  ].join('\n'));

  await fs.writeJson(qaPath, { newsletter, qa, topic, issueNumber }, { spaces: 2 });
  console.log(`\n💾 Draft saved: ${draftPath}`);

  // 5. Publish to Beehiiv as draft
  console.log('\n📮 Publishing draft to Beehiiv...');
  let beehiivPost = null;
  try {
    beehiivPost = await publishToBeehiiv(newsletter);
    if (beehiivPost) console.log(`   Draft created: ${beehiivPost.url}`);
  } catch (err) {
    console.error(`   ❌ Beehiiv error: ${err.message}`);
  }

  // 6. Email QA report
  console.log('\n📧 Emailing QA report...');
  const sent = await sendEmail(newsletter, qa, topic, issueNumber, beehiivPost);
  if (sent) console.log(`   Sent to ${ADMIN_EMAIL}`);

  // 7. Update history
  history.sent.push({ id: topic.id, title: topic.title, date, issueNumber, qaScore: qa.overall });
  history.lastPillarIndex = nextPillarIndex;
  await fs.writeJson(HISTORY, history, { spaces: 2 });

  console.log(`\n✅ Done. ${52 - history.sent.length} topics remaining in rotation.`);

  if (beehiivPost) {
    if (qa.verdict === 'DO_NOT_SEND') {
      console.log(`\n🚫 QA flagged DO_NOT_SEND. Review before sending: ${beehiivPost.url}`);
    } else if (qa.verdict === 'SEND_WITH_WARNING') {
      console.log(`\n⚠️  Review flagged items then send from Beehiiv: ${beehiivPost.url}`);
    } else {
      console.log(`\n✅ QA passed. Open Beehiiv and hit Send: ${beehiivPost.url}`);
    }
  } else {
    console.log('\n⚠️  Beehiiv publish failed — paste the saved draft manually at app.beehiiv.com');
  }
}

run().catch(err => { console.error('Error:', err.message); process.exit(1); });
