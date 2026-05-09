/**
 * report.js
 * Sends structured Telegram reports on channel performance.
 *
 * REPORT TYPES:
 *   full  — daily 9am report: performance, learnings, proof of yesterday's commitments, new commitments
 *   brief — sent after every agent run: what happened, what changed
 *
 * Data sources: analytics.json, agent-log.json, playbook.json, topics-queue.json, qa/ reports
 * Commitment tracking: data/commitments.json (yesterday's promises → today's proof)
 *
 * Run: node scripts/report.js [full|brief]
 * Called: by agent.js (brief) and ecosystem cron (full at 9am)
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import fetch from 'node-fetch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

// ─── Telegram sender ──────────────────────────────────────────────────────────

async function sendTelegram(text, parseMode = 'HTML') {
  if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log('\n📱 TELEGRAM NOT CONFIGURED — printing report instead:\n');
    console.log(text.replace(/<[^>]+>/g, ''));
    return;
  }

  // Telegram message limit is 4096 chars — split if needed
  const chunks = [];
  let remaining = text;
  while (remaining.length > 4000) {
    const splitAt = remaining.lastIndexOf('\n', 4000);
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt + 1);
  }
  chunks.push(remaining);

  for (const chunk of chunks) {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: chunk,
        parse_mode: parseMode,
        disable_web_page_preview: true,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      console.error('Telegram send failed:', json.description);
    }
  }
}

// ─── Data loaders ─────────────────────────────────────────────────────────────

async function loadAll() {
  const load = async (file, fallback) => {
    const p = path.join(DATA_DIR, file);
    return (await fs.pathExists(p)) ? fs.readJson(p) : fallback;
  };

  const [analytics, agentLog, playbook, queue, commitments] = await Promise.all([
    load('analytics.json', { uploads: [] }),
    load('agent-log.json', { decisions: [] }),
    load('playbook.json', null),
    load('topics-queue.json', { topOpportunities: [] }),
    load('commitments.json', { commitments: [], generatedAt: null }),
  ]);

  return { analytics, agentLog, playbook, queue, commitments };
}

// ─── Performance calculators ──────────────────────────────────────────────────

function getPerformanceSummary(analytics) {
  const uploads = analytics.uploads || [];
  const today = new Date().toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];

  const todayUploads = uploads.filter(u => u.uploadedAt?.startsWith(today));
  const withMetrics = uploads.filter(u => u.metrics?.ctr != null);
  const recentWithMetrics = withMetrics.filter(u => {
    const age = (Date.now() - new Date(u.uploadedAt)) / 86400000;
    return age <= 7;
  });

  const avg = (arr, key) => {
    const valid = arr.filter(v => v[key] != null && !isNaN(v[key]));
    if (!valid.length) return null;
    return parseFloat((valid.reduce((s, v) => s + v[key], 0) / valid.length).toFixed(1));
  };

  const recentMetrics = recentWithMetrics.map(u => ({
    ...u.metrics,
    ctr: parseFloat(u.metrics.ctr || 0),
    avgViewPercentage: parseFloat(u.metrics.avgViewPercentage || 0),
  }));

  const winners = withMetrics.filter(u =>
    parseFloat(u.metrics.ctr) >= 8 && parseFloat(u.metrics.avgViewPercentage) >= 50
  );
  const losers = withMetrics.filter(u =>
    parseFloat(u.metrics.ctr) < 2 && parseFloat(u.metrics.avgViewPercentage) < 25
  );

  const totalViews = recentWithMetrics.reduce((s, u) => s + (u.metrics.views || 0), 0);
  const totalSubs = recentWithMetrics.reduce((s, u) => s + (u.metrics.subscribersGained || 0), 0);

  return {
    today: {
      longForm: todayUploads.filter(u => !u.isShort).length,
      shorts: todayUploads.filter(u => u.isShort).length,
    },
    recent7d: {
      avgCtr: avg(recentMetrics, 'ctr'),
      avgAvd: avg(recentMetrics, 'avgViewPercentage'),
      totalViews,
      totalSubs,
      videoCount: recentWithMetrics.length,
    },
    channel: {
      totalUploads: uploads.length,
      totalWithMetrics: withMetrics.length,
      winnerCount: winners.length,
      loserCount: losers.length,
    },
    topWinner: winners.sort((a, b) =>
      (parseFloat(b.metrics.ctr) + parseFloat(b.metrics.avgViewPercentage) / 10) -
      (parseFloat(a.metrics.ctr) + parseFloat(a.metrics.avgViewPercentage) / 10)
    )[0] || null,
    recentLosers: losers.slice(-2),
    recentWinners: winners.slice(-3),
  };
}

// ─── Commitment checker ───────────────────────────────────────────────────────

async function checkYesterdaysCommitments(commitments, analytics, playbook) {
  if (!commitments.commitments?.length) return [];

  const uploads = analytics.uploads || [];
  const today = new Date().toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
  const yesterdayUploads = uploads.filter(u => u.uploadedAt?.startsWith(yesterday));

  const results = [];

  for (const commitment of commitments.commitments) {
    let met = false;
    let proof = '';

    switch (commitment.type) {
      case 'PILLAR_FOCUS': {
        const pillarUploads = yesterdayUploads.filter(u => u.pillar === commitment.pillar);
        met = pillarUploads.length >= commitment.target;
        proof = `${pillarUploads.length}/${commitment.target} videos used ${commitment.pillar} pillar`;
        break;
      }
      case 'HOOK_TYPE': {
        const hookUploads = yesterdayUploads.filter(u => u.hookType === commitment.hookType);
        met = hookUploads.length >= commitment.target;
        proof = `${hookUploads.length}/${commitment.target} videos used ${commitment.hookType} hook`;
        break;
      }
      case 'UPLOAD_TARGET': {
        const longForm = yesterdayUploads.filter(u => !u.isShort).length;
        const shorts = yesterdayUploads.filter(u => u.isShort).length;
        met = longForm >= (commitment.longForm || 3) && shorts >= (commitment.shorts || 3);
        proof = `${longForm} long-form + ${shorts} Shorts uploaded`;
        break;
      }
      case 'QUEUE_REFRESH': {
        const queuePath = path.join(DATA_DIR, 'topics-queue.json');
        if (await fs.pathExists(queuePath)) {
          const q = await fs.readJson(queuePath);
          const age = (Date.now() - new Date(q.generatedAt)) / 86400000;
          met = age < 1.5;
          proof = `Queue last refreshed ${age.toFixed(1)} days ago`;
        }
        break;
      }
      default:
        proof = 'No automated verification available';
        met = null; // unknown
    }

    results.push({ ...commitment, met, proof });
  }

  return results;
}

// ─── Commitment generator (Claude Haiku) ─────────────────────────────────────

async function generateCommitments(perf, playbook, agentLog) {
  const recentDecisions = (agentLog.decisions || []).slice(-5).map(d => d.decision).join('\n');

  const prompt = `You are the operating brain of a UK personal finance YouTube channel.
Based on this data, generate 4 specific, measurable commitments for tomorrow.

PERFORMANCE DATA:
- Recent 7d avg CTR: ${perf.recent7d.avgCtr || 'no data yet'}%
- Recent 7d avg AVD: ${perf.recent7d.avgAvd || 'no data yet'}%
- Winners (CTR≥8% + AVD≥50%): ${perf.channel.winnerCount}
- Losers (CTR<2% + AVD<25%): ${perf.channel.loserCount}
- Top winner: ${perf.topWinner ? `"${perf.topWinner.title}" (CTR: ${perf.topWinner.metrics.ctr}%, AVD: ${perf.topWinner.metrics.avgViewPercentage}%)` : 'none yet'}

PLAYBOOK INSIGHTS:
${playbook?.hasEnoughData ? `
- Best pillar: ${playbook.insights.bestPillar || 'unknown'}
- Best hook type: ${playbook.insights.bestHookType || 'unknown'}
- Best title formula: ${playbook.insights.bestTitleFormula || 'unknown'}
- Optimal length: ${playbook.insights.optimalLengthBucket || 'unknown'}
` : 'Not enough data yet — first week of uploads.'}

RECENT AGENT DECISIONS:
${recentDecisions || 'No decisions yet.'}

Generate 4 commitments as a JSON array. Each must be specific and verifiable tomorrow.
Return ONLY valid JSON:
[
  {
    "type": "PILLAR_FOCUS" | "HOOK_TYPE" | "UPLOAD_TARGET" | "QUEUE_REFRESH" | "CUSTOM",
    "pillar": "string (if PILLAR_FOCUS)",
    "hookType": "string (if HOOK_TYPE)",
    "target": number,
    "longForm": number (if UPLOAD_TARGET),
    "shorts": number (if UPLOAD_TARGET),
    "description": "Plain English: what we will do tomorrow and why",
    "expectedImpact": "What metric should improve and by how much"
  }
]`;

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 600,
    messages: [{ role: 'user', content: prompt }],
  });

  let raw = message.content[0].text.trim();
  raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '');
  return JSON.parse(raw);
}

// ─── Full daily report ────────────────────────────────────────────────────────

async function buildFullReport() {
  const { analytics, agentLog, playbook, queue, commitments } = await loadAll();
  const perf = getPerformanceSummary(analytics);
  const proofResults = await checkYesterdaysCommitments(commitments, analytics, playbook);
  const newCommitments = await generateCommitments(perf, playbook, agentLog);

  // Save new commitments for tomorrow's proof
  await fs.writeJson(path.join(DATA_DIR, 'commitments.json'), {
    generatedAt: new Date().toISOString(),
    commitments: newCommitments,
  }, { spaces: 2 });

  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const hasData = perf.channel.totalWithMetrics > 0;

  // ── Proof section ──────────────────────────────────────────────────────────
  let proofSection = '';
  if (proofResults.length) {
    proofSection = `\n✅ <b>PROOF: YESTERDAY'S COMMITMENTS</b>\n`;
    for (const r of proofResults) {
      const icon = r.met === true ? '✅' : r.met === false ? '❌' : '⏳';
      proofSection += `${icon} ${r.description}\n   <i>${r.proof}</i>\n`;
    }
  } else {
    proofSection = `\n⏳ <b>YESTERDAY'S COMMITMENTS</b>\nFirst report — no previous commitments to verify.\n`;
  }

  // ── Performance section ────────────────────────────────────────────────────
  const perfSection = `
📊 <b>CHANNEL TODAY — ${today}</b>
━━━━━━━━━━━━━━━━━━━━━━
📹 Uploaded: ${perf.today.longForm} long-form + ${perf.today.shorts} Shorts
${hasData ? `
📈 Last 7 days (${perf.recent7d.videoCount} videos with data):
• Avg CTR: <b>${perf.recent7d.avgCtr ?? '—'}%</b>
• Avg AVD: <b>${perf.recent7d.avgAvd ?? '—'}%</b>
• Total views: <b>${(perf.recent7d.totalViews || 0).toLocaleString()}</b>
• Subs gained: <b>+${perf.recent7d.totalSubs || 0}</b>
` : `<i>No analytics yet — data appears after 48h. Keep uploading.</i>`}
📁 Channel totals: ${perf.channel.totalUploads} uploaded | ${perf.channel.winnerCount} winners | ${perf.channel.loserCount} losers`;

  // ── Winners section ────────────────────────────────────────────────────────
  let winnersSection = '';
  if (perf.recentWinners.length) {
    winnersSection = `\n\n🏆 <b>WINNERS</b>`;
    for (const w of perf.recentWinners) {
      winnersSection += `\n• "${w.title}"\n  CTR: <b>${w.metrics.ctr}%</b> | AVD: <b>${w.metrics.avgViewPercentage}%</b> | Views: ${w.metrics.views || '—'}`;
    }
    winnersSection += `\n<i>→ Making more of these immediately</i>`;
  }

  // ── Losers section ─────────────────────────────────────────────────────────
  let losersSection = '';
  if (perf.recentLosers.length) {
    losersSection = `\n\n💀 <b>UNDERPERFORMERS</b>`;
    for (const l of perf.recentLosers) {
      losersSection += `\n• "${l.title}"\n  CTR: ${l.metrics.ctr}% | AVD: ${l.metrics.avgViewPercentage}%`;
    }
    losersSection += `\n<i>→ Pillar/hook deprioritised</i>`;
  }

  // ── Learnings section ──────────────────────────────────────────────────────
  let learningsSection = '';
  if (playbook?.hasEnoughData && playbook.actionableRules?.length) {
    learningsSection = `\n\n🧠 <b>WHAT THE CHANNEL HAS LEARNT</b>`;
    playbook.actionableRules.slice(0, 5).forEach((r, i) => {
      learningsSection += `\n${i + 1}. ${r}`;
    });
    if (playbook.cloneTargets?.length) {
      learningsSection += `\n\n🎯 <b>Clone these NOW:</b>`;
      playbook.cloneTargets.slice(0, 2).forEach(t => {
        learningsSection += `\n• "${t.title}" — CTR ${t.ctr}%, AVD ${t.avgViewPercentage}%`;
      });
    }
  } else {
    learningsSection = `\n\n🧠 <b>LEARNINGS</b>\n<i>Building up data... Need ${Math.max(0, 5 - perf.channel.totalWithMetrics)} more videos with 48h+ metrics before pattern analysis kicks in.</i>`;
  }

  // ── Agent decisions ────────────────────────────────────────────────────────
  const recentDecisions = (agentLog.decisions || []).slice(-3);
  let decisionsSection = '';
  if (recentDecisions.length) {
    decisionsSection = `\n\n🤖 <b>AGENT DECISIONS (last 3)</b>`;
    for (const d of recentDecisions) {
      const time = new Date(d.timestamp).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      decisionsSection += `\n• [${time}] ${d.decision}`;
    }
  }

  // ── New commitments ────────────────────────────────────────────────────────
  let commitmentsSection = `\n\n🎯 <b>COMMITMENTS FOR TOMORROW</b>`;
  for (const [i, c] of newCommitments.entries()) {
    commitmentsSection += `\n${i + 1}. ${c.description}`;
    if (c.expectedImpact) {
      commitmentsSection += `\n   <i>Expected: ${c.expectedImpact}</i>`;
    }
  }

  // ── Queue status ───────────────────────────────────────────────────────────
  const queueSize = (queue.topOpportunities || []).length;
  const footerSection = `\n\n━━━━━━━━━━━━━━━━━━━━━━\n📋 Queue: ${queueSize} topics | 🕐 Next agent run: ~${nextRunIn()} | 📅 ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

  return [perfSection, proofSection, winnersSection, losersSection, learningsSection, decisionsSection, commitmentsSection, footerSection]
    .filter(Boolean)
    .join('');
}

// ─── Brief agent-run report ───────────────────────────────────────────────────

async function buildBriefReport() {
  const { analytics, agentLog, playbook, queue } = await loadAll();
  const perf = getPerformanceSummary(analytics);
  const latestDecisions = (agentLog.decisions || []).slice(-4);

  const today = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  let text = `⚡ <b>AGENT RUN — ${today}</b>\n`;
  text += `📹 Today: ${perf.today.longForm} long-form + ${perf.today.shorts} Shorts\n`;
  text += `📋 Queue: ${(queue.topOpportunities || []).length} topics ready\n`;

  if (latestDecisions.length) {
    text += `\n<b>Decisions made:</b>\n`;
    for (const d of latestDecisions) {
      text += `• ${d.decision}\n`;
    }
  }

  if (playbook?.hasEnoughData && playbook.insights?.bestPillar) {
    text += `\n<b>Active playbook:</b> Best pillar → ${playbook.insights.bestPillar} | Best hook → ${playbook.insights.bestHookType || '?'}`;
  }

  text += `\n\n<i>Full report at 9am.</i>`;
  return text;
}

function nextRunIn() {
  const now = new Date();
  const nextHour = new Date(now);
  nextHour.setHours(Math.ceil(now.getHours() / 6) * 6, 0, 0, 0);
  const diff = Math.round((nextHour - now) / 3600000);
  return `${diff}h`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const type = process.argv[2] || 'full';

  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY not set');
    process.exit(1);
  }

  console.log(`\n📱 Building ${type} Telegram report...`);

  let text;
  if (type === 'brief') {
    text = await buildBriefReport();
  } else {
    text = await buildFullReport();
  }

  await sendTelegram(text);
  console.log('✅ Report sent.\n');
}

export { buildFullReport, buildBriefReport, sendTelegram };
run().catch(err => {
  console.error('Report crashed:', err.message);
  process.exit(1);
});
