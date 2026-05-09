/**
 * dashboard-gen.js
 * Generates a self-contained HTML dashboard from all data files.
 * Output: data/dashboard.html — open in any browser, no server needed.
 * Run: node scripts/dashboard-gen.js
 * Also called by agent.js after every run.
 */

import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');

async function loadData() {
  const load = async (file, fallback) => {
    const p = path.join(DATA_DIR, file);
    return (await fs.pathExists(p)) ? fs.readJson(p) : fallback;
  };

  const [analytics, queue, trendScout, agentLog, playbook] = await Promise.all([
    load('analytics.json', { uploads: [] }),
    load('topics-queue.json', { topOpportunities: [] }),
    load('trend-scout.json', null),
    load('agent-log.json', { decisions: [] }),
    load('playbook.json', null),
  ]);

  return { analytics, queue, trendScout, agentLog, playbook };
}

function classifyVideo(upload) {
  const ctr = upload.metrics?.ctr ?? 0;
  const avd = upload.metrics?.avgViewPercentage ?? 0;
  if (ctr >= 8 && avd >= 50) return { label: 'WINNER', colour: '#00C853' };
  if (ctr >= 5 && avd >= 40) return { label: 'GOOD', colour: '#69F0AE' };
  if (ctr >= 5 && avd < 30) return { label: 'FIX CONTENT', colour: '#FFD740' };
  if (ctr < 3 && avd >= 50) return { label: 'FIX PACKAGING', colour: '#FF9100' };
  if (ctr < 2 && avd < 25) return { label: 'SHELVE', colour: '#FF1744' };
  if (!upload.metrics?.views) return { label: 'PENDING', colour: '#607D8B' };
  return { label: 'MONITOR', colour: '#78909C' };
}

function fmt(n) {
  if (n === undefined || n === null) return '—';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
  return String(Math.round(n));
}

function pct(n) {
  if (n === undefined || n === null) return '—';
  return Math.round(n) + '%';
}

function timeAgo(iso) {
  if (!iso) return '—';
  const diff = (Date.now() - new Date(iso)) / 1000;
  if (diff < 3600) return Math.round(diff / 60) + 'm ago';
  if (diff < 86400) return Math.round(diff / 3600) + 'h ago';
  return Math.round(diff / 86400) + 'd ago';
}

function generateHtml(data) {
  const { analytics, queue, trendScout, agentLog, playbook } = data;
  const uploads = (analytics.uploads || []).sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));

  const totalUploads = uploads.length;
  const withMetrics = uploads.filter(u => u.metrics?.views);
  const avgCtr = withMetrics.length ? (withMetrics.reduce((s, u) => s + (u.metrics.ctr || 0), 0) / withMetrics.length).toFixed(1) : '—';
  const avgAvd = withMetrics.length ? (withMetrics.reduce((s, u) => s + (u.metrics.avgViewPercentage || 0), 0) / withMetrics.length).toFixed(0) : '—';
  const winners = withMetrics.filter(u => (u.metrics.ctr || 0) >= 8 && (u.metrics.avgViewPercentage || 0) >= 50).length;
  const estRevenue = withMetrics.length
    ? '£' + (withMetrics.reduce((s, u) => s + ((u.metrics.views || 0) / 1000) * 12, 0)).toFixed(0)
    : '£0';

  const today = new Date().toISOString().split('T')[0];
  const todayUploads = uploads.filter(u => u.uploadedAt?.startsWith(today));

  const queueTopics = (queue.topOpportunities || []).slice(0, 8);
  const decisions = (agentLog.decisions || []).slice(-10).reverse();

  const uploadsRows = uploads.slice(0, 20).map(u => {
    const cls = classifyVideo(u);
    return `
    <tr>
      <td class="td-title">${u.title || u.slug || '—'}</td>
      <td><span class="badge" style="background:${cls.colour}20;color:${cls.colour};border:1px solid ${cls.colour}40">${cls.label}</span></td>
      <td>${fmt(u.metrics?.views)}</td>
      <td>${pct(u.metrics?.ctr)}</td>
      <td>${pct(u.metrics?.avgViewPercentage)}</td>
      <td>${u.pillar || '—'}</td>
      <td class="td-muted">${timeAgo(u.uploadedAt)}</td>
    </tr>`;
  }).join('');

  const queueRows = queueTopics.map(t => `
    <tr>
      <td class="td-title">${t.suggestedAngles?.[0] || t.topic}</td>
      <td><span class="badge" style="background:#1E3A5F;color:#4FC3F7;border:1px solid #4FC3F7">${t.pillar}</span></td>
      <td>${t.gapScore}/10</td>
      <td class="td-muted">${t.status || 'QUEUED'}</td>
    </tr>`).join('');

  const decisionRows = decisions.map(d => `
    <tr>
      <td class="td-muted">${timeAgo(d.timestamp)}</td>
      <td>${d.decision}</td>
      <td class="td-muted">${d.reasoning?.slice(0, 80) || '—'}</td>
    </tr>`).join('');

  const trendRows = trendScout ? (trendScout.topFindings || []).slice(0, 6).map(f => `
    <tr>
      <td class="td-title">${f.title}</td>
      <td>${f.engagementScore}/10</td>
      <td class="td-muted">${f.source}</td>
    </tr>`).join('') : '<tr><td colspan="3" class="td-muted">No trend data yet. Run: node scripts/trend-scout.js</td></tr>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>YouTube Empire — Dashboard</title>
<style>
  :root { --bg: #0D1117; --surface: #161B22; --border: #30363D; --text: #E6EDF3; --muted: #8B949E; --green: #00C853; --blue: #4FC3F7; --yellow: #FFD740; --navy: #1E3A5F; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 14px; line-height: 1.5; }
  .header { background: var(--navy); padding: 16px 24px; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); }
  .header h1 { font-size: 18px; font-weight: 700; color: var(--blue); }
  .header .updated { color: var(--muted); font-size: 12px; }
  .stats { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; padding: 20px 24px; }
  .stat-card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 16px; }
  .stat-card .label { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .5px; margin-bottom: 8px; }
  .stat-card .value { font-size: 26px; font-weight: 700; }
  .stat-card .sub { color: var(--muted); font-size: 11px; margin-top: 4px; }
  .section { padding: 0 24px 24px; }
  .section-title { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); margin-bottom: 12px; padding-top: 4px; }
  table { width: 100%; border-collapse: collapse; background: var(--surface); border-radius: 8px; overflow: hidden; border: 1px solid var(--border); }
  th { background: #0D1117; color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .5px; padding: 10px 14px; text-align: left; border-bottom: 1px solid var(--border); }
  td { padding: 10px 14px; border-bottom: 1px solid #21262D; vertical-align: middle; }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: #1C2128; }
  .td-title { max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .td-muted { color: var(--muted); }
  .badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 4px; white-space: nowrap; }
  .today-pill { display: inline-block; background: #00C85320; color: var(--green); border: 1px solid #00C85340; padding: 2px 10px; border-radius: 12px; font-size: 12px; margin-right: 8px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; padding: 0 24px 24px; }
</style>
</head>
<body>

<div class="header">
  <div>
    <h1>🎬 YouTube Empire Dashboard</h1>
    <div style="color:var(--muted);font-size:12px;margin-top:2px">UK Personal Finance Channel</div>
  </div>
  <div>
    <div class="updated">Updated: ${new Date().toLocaleString('en-GB')}</div>
    <div style="color:var(--muted);font-size:11px;margin-top:2px">Today: ${todayUploads.length} uploaded</div>
  </div>
</div>

<div class="stats">
  <div class="stat-card">
    <div class="label">Total Uploads</div>
    <div class="value">${totalUploads}</div>
    <div class="sub">${todayUploads.length} today</div>
  </div>
  <div class="stat-card">
    <div class="label">Avg CTR</div>
    <div class="value" style="color:var(--blue)">${avgCtr}%</div>
    <div class="sub">Target: 4–6%</div>
  </div>
  <div class="stat-card">
    <div class="label">Avg AVD</div>
    <div class="value" style="color:var(--blue)">${avgAvd}%</div>
    <div class="sub">Target: &gt;50%</div>
  </div>
  <div class="stat-card">
    <div class="label">Winners</div>
    <div class="value" style="color:var(--green)">${winners}</div>
    <div class="sub">CTR≥8% + AVD≥50%</div>
  </div>
  <div class="stat-card">
    <div class="label">Est. Revenue</div>
    <div class="value" style="color:var(--yellow)">${estRevenue}</div>
    <div class="sub">@£12 RPM estimate</div>
  </div>
</div>

<div class="section">
  <div class="section-title">📹 Video Performance (Last 20)</div>
  <table>
    <thead><tr><th>Title</th><th>Status</th><th>Views</th><th>CTR</th><th>AVD</th><th>Pillar</th><th>Uploaded</th></tr></thead>
    <tbody>${uploadsRows || '<tr><td colspan="7" class="td-muted" style="padding:20px;text-align:center">No uploads yet. Run: node scripts/pipeline.js</td></tr>'}</tbody>
  </table>
</div>

<div class="grid2">
  <div>
    <div class="section-title">📋 Queue — Next to Produce</div>
    <table>
      <thead><tr><th>Topic</th><th>Pillar</th><th>Gap</th><th>Status</th></tr></thead>
      <tbody>${queueRows || '<tr><td colspan="4" class="td-muted">Queue empty. Run: node scripts/research.js</td></tr>'}</tbody>
    </table>
  </div>
  <div>
    <div class="section-title">🔥 Trend Scout — Latest Findings</div>
    <table>
      <thead><tr><th>Trend</th><th>Score</th><th>Source</th></tr></thead>
      <tbody>${trendRows}</tbody>
    </table>
    ${trendScout ? `<div style="color:var(--muted);font-size:11px;margin-top:8px">Last scout: ${timeAgo(trendScout.scoutedAt)} · ${trendScout.newTopicsInjected} new topics injected</div>` : ''}
  </div>
</div>

${playbook?.hasEnoughData ? `
<div class="section">
  <div class="section-title">🧠 Playbook — What's Working (${playbook.sampleSize} videos analysed)</div>
  <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px">
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:14px">
      <div style="color:var(--muted);font-size:11px;text-transform:uppercase;margin-bottom:6px">Best Pillar</div>
      <div style="font-weight:700;color:var(--blue)">${playbook.insights?.bestPillar || '—'}</div>
      ${playbook.pillarStats?.[playbook.insights?.bestPillar] ? `<div style="color:var(--muted);font-size:11px">Avg CTR ${playbook.pillarStats[playbook.insights.bestPillar].avgCtr}%</div>` : ''}
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:14px">
      <div style="color:var(--muted);font-size:11px;text-transform:uppercase;margin-bottom:6px">Best Hook</div>
      <div style="font-weight:700;color:var(--blue)">${playbook.insights?.bestHookType || '—'}</div>
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:14px">
      <div style="color:var(--muted);font-size:11px;text-transform:uppercase;margin-bottom:6px">Best Title Formula</div>
      <div style="font-weight:700;color:var(--blue)">${playbook.insights?.bestTitleFormula || '—'}</div>
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:14px">
      <div style="color:var(--muted);font-size:11px;text-transform:uppercase;margin-bottom:6px">Optimal Length</div>
      <div style="font-weight:700;color:var(--blue)">${playbook.insights?.optimalLengthBucket || '—'}</div>
    </div>
  </div>
  ${playbook.actionableRules?.length ? `
  <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px;margin-bottom:16px">
    <div style="color:var(--muted);font-size:11px;text-transform:uppercase;margin-bottom:10px">Learned Rules</div>
    ${playbook.actionableRules.map(r => `<div style="padding:4px 0;border-bottom:1px solid #21262D;font-size:13px">→ ${r}</div>`).join('')}
  </div>` : ''}
  ${playbook.cloneTargets?.length ? `
  <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px">
    <div style="color:var(--muted);font-size:11px;text-transform:uppercase;margin-bottom:10px">🎯 Clone These Videos Now</div>
    ${playbook.cloneTargets.map(t => `<div style="padding:6px 0;border-bottom:1px solid #21262D"><span style="color:var(--green);font-weight:600">${t.title}</span> <span style="color:var(--muted);font-size:12px">CTR ${t.ctr}% · AVD ${t.avgViewPercentage}% · ${t.pillar}</span></div>`).join('')}
  </div>` : ''}
</div>` : `
<div class="section">
  <div class="section-title">🧠 Playbook — Learning Engine</div>
  <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:20px;color:var(--muted);text-align:center">
    Not enough data yet. Need 5+ videos with 48h metrics. Keep uploading — the playbook activates automatically.
  </div>
</div>`}

<div class="section">
  <div class="section-title">🤖 Agent Decisions — Last 10</div>
  <table>
    <thead><tr><th>When</th><th>Decision</th><th>Reasoning</th></tr></thead>
    <tbody>${decisionRows || '<tr><td colspan="3" class="td-muted" style="padding:20px;text-align:center">No agent decisions yet. Agent runs every 6h via PM2.</td></tr>'}</tbody>
  </table>
</div>

</body>
</html>`;
}

async function run() {
  console.log('\n📊 Generating dashboard...');
  const data = await loadData();
  const html = generateHtml(data);
  const outputPath = path.join(DATA_DIR, 'dashboard.html');
  await fs.ensureDir(DATA_DIR);
  await fs.writeFile(outputPath, html, 'utf8');
  console.log(`✅ Dashboard saved: ${outputPath}`);
  console.log('   Open in your browser to view.\n');
}

run().catch(console.error);
