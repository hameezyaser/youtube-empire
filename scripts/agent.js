/**
 * agent.js
 * Autonomous 24/7 agent brain. Runs every 6 hours via PM2.
 * Uses Claude API with tool_use to reason about what to do, then executes it.
 * Decision log written to data/agent-log.json.
 * Run: node scripts/agent.js
 */

import 'dotenv/config';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { buildBriefReport, sendTelegram } from './report.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const VIDEOS_PER_DAY = parseInt(process.env.VIDEOS_PER_DAY || '3', 10);
const SHORTS_PER_DAY = parseInt(process.env.SHORTS_PER_DAY || '3', 10);
const MAX_TOOL_ITERATIONS = 10;

// â”€â”€â”€ Tool definitions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const TOOLS = [
  {
    name: 'get_current_state',
    description: 'Read all current pipeline state: uploads today, queue size, analytics summary, when things last ran, any winners/losers to act on.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'run_script',
    description: 'Run a pipeline script. Available: research, trend-scout, pipeline, analytics, learn, dashboard-gen.',
    input_schema: {
      type: 'object',
      properties: {
        script: { type: 'string', enum: ['research', 'trend-scout', 'pipeline', 'analytics', 'learn', 'dashboard-gen'] },
        reason: { type: 'string', description: 'Why you are running this script.' },
      },
      required: ['script', 'reason'],
    },
  },
  {
    name: 'prioritize_winners',
    description: 'Move topics similar to WINNER videos to the top of the queue so the pipeline produces more content like what is already working.',
    input_schema: {
      type: 'object',
      properties: {
        winnerPillar: { type: 'string', description: 'Pillar of the winning video.' },
        winnerTitle: { type: 'string', description: 'Title of the winning video.' },
      },
      required: ['winnerPillar'],
    },
  },
  {
    name: 'log_decision',
    description: 'Log a decision with reasoning so the operator can see what the agent decided and why.',
    input_schema: {
      type: 'object',
      properties: {
        decision: { type: 'string', description: 'Short summary of the decision made.' },
        reasoning: { type: 'string', description: 'Why this decision was made based on data.' },
        action: { type: 'string', description: 'What action was taken as a result.' },
      },
      required: ['decision', 'reasoning', 'action'],
    },
  },
];

// â”€â”€â”€ Tool implementations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function getCurrentState() {
  const load = async (file, fallback) => {
    const p = path.join(DATA_DIR, file);
    return (await fs.pathExists(p)) ? fs.readJson(p) : fallback;
  };

  const [analytics, queue, trendScout, agentLog] = await Promise.all([
    load('analytics.json', { uploads: [] }),
    load('topics-queue.json', { topOpportunities: [], generatedAt: null, lastTrendScout: null }),
    load('trend-scout.json', null),
    load('agent-log.json', { decisions: [] }),
  ]);

  const today = new Date().toISOString().split('T')[0];
  const uploads = analytics.uploads || [];
  const todayUploads = uploads.filter(u => u.uploadedAt?.startsWith(today));
  const longFormToday = todayUploads.filter(u => !u.isShort).length;
  const shortsToday = todayUploads.filter(u => u.isShort).length;

  const withMetrics = uploads.filter(u => u.metrics?.views);
  const winners = withMetrics.filter(u => (u.metrics.ctr || 0) >= 8 && (u.metrics.avgViewPercentage || 0) >= 50);
  const losers = withMetrics.filter(u => (u.metrics.ctr || 0) < 2 && (u.metrics.avgViewPercentage || 0) < 25);

  // Videos awaiting analytics (uploaded 48h+ ago, no metrics yet)
  const awaitingAnalytics = uploads.filter(u => {
    if (u.metrics?.views) return false;
    const ageH = (Date.now() - new Date(u.uploadedAt)) / 3600000;
    return ageH >= 48;
  });

  // Check if playbook exists and is fresh
  const playbookPath = path.join(DATA_DIR, 'playbook.json');
  let playbookAge = 99;
  if (await fs.pathExists(playbookPath)) {
    const pb = await fs.readJson(playbookPath);
    playbookAge = Math.round((Date.now() - new Date(pb.generatedAt)) / 86400000);
  }

  const queueAge = queue.generatedAt
    ? Math.round((Date.now() - new Date(queue.generatedAt)) / 86400000)
    : 99;
  const scoutAge = queue.lastTrendScout
    ? Math.round((Date.now() - new Date(queue.lastTrendScout)) / 3600000)
    : 99;

  const unproducedTopics = (queue.topOpportunities || []).filter(t => {
    // Check if script exists (rough proxy for "produced")
    return true; // The pipeline handles idempotency
  }).length;

  return {
    date: today,
    uploadTargets: { longForm: VIDEOS_PER_DAY, shorts: SHORTS_PER_DAY },
    uploadedToday: { longForm: longFormToday, shorts: shortsToday },
    longFormTargetMet: longFormToday >= VIDEOS_PER_DAY,
    shortsTargetMet: shortsToday >= SHORTS_PER_DAY,
    queueSize: unproducedTopics,
    queueAgedays: queueAge,
    lastTrendScoutHoursAgo: scoutAge,
    awaitingAnalyticsCount: awaitingAnalytics.length,
    playbookAgeDays: playbookAge,
    playbookNeedsRefresh: playbookAge > 7,
    winners: winners.map(u => ({ title: u.title, pillar: u.pillar, ctr: u.metrics.ctr, avd: u.metrics.avgViewPercentage })),
    losers: losers.map(u => ({ title: u.title, pillar: u.pillar })),
    totalUploads: uploads.length,
    lastDecision: (agentLog.decisions || []).slice(-1)[0]?.timestamp || null,
  };
}

function runScript(scriptName) {
  return new Promise((resolve, reject) => {
    const scriptFile = scriptName === 'trend-scout' ? 'trend-scout.js'
      : scriptName === 'dashboard-gen' ? 'dashboard-gen.js'
      : `${scriptName}.js`;

    const child = spawn('node', [`scripts/${scriptFile}`], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: true,
    });
    child.on('close', code => {
      if (code === 0) resolve(`${scriptName} completed successfully`);
      else reject(new Error(`${scriptName} exited with code ${code}`));
    });
  });
}

async function prioritizeWinners(winnerPillar) {
  const queuePath = path.join(DATA_DIR, 'topics-queue.json');
  if (!await fs.pathExists(queuePath)) return 'Queue not found';

  const queue = await fs.readJson(queuePath);
  const topics = queue.topOpportunities || [];

  // Move matching pillar topics to front
  const matching = topics.filter(t => t.pillar === winnerPillar && t.status !== 'WINNER');
  const others = topics.filter(t => t.pillar !== winnerPillar || t.status === 'WINNER');
  matching.forEach(t => { t.gapScore = Math.min(10, (t.gapScore || 5) + 2); });

  queue.topOpportunities = [...matching, ...others];
  await fs.writeJson(queuePath, queue, { spaces: 2 });
  return `Moved ${matching.length} ${winnerPillar} topics to top of queue with boosted scores`;
}

async function logDecision(decision, reasoning, action) {
  const logPath = path.join(DATA_DIR, 'agent-log.json');
  const log = (await fs.pathExists(logPath)) ? await fs.readJson(logPath) : { decisions: [] };

  log.decisions.push({
    timestamp: new Date().toISOString(),
    decision,
    reasoning,
    action,
  });

  // Keep last 100 decisions
  if (log.decisions.length > 100) log.decisions = log.decisions.slice(-100);

  await fs.ensureDir(DATA_DIR);
  await fs.writeJson(logPath, log, { spaces: 2 });
  return 'Decision logged';
}

// â”€â”€â”€ Tool dispatcher â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function executeTool(name, input) {
  console.log(`\nðŸ”§ Tool: ${name}`, input.reason || input.script || input.decision || '');
  try {
    switch (name) {
      case 'get_current_state': {
        const state = await getCurrentState();
        console.log('   State:', JSON.stringify(state, null, 2).split('\n').slice(0, 8).join('\n') + '...');
        return JSON.stringify(state);
      }
      case 'run_script': {
        const scriptFile = input.script === 'trend-scout' ? 'trend-scout.js'
          : input.script === 'dashboard-gen' ? 'dashboard-gen.js'
          : `${input.script}.js`;
        await runScript(input.script);
        return `Successfully ran ${input.script}`;
      }
      case 'prioritize_winners': {
        const result = await prioritizeWinners(input.winnerPillar);
        return result;
      }
      case 'log_decision': {
        await logDecision(input.decision, input.reasoning, input.action);
        return 'Decision logged';
      }
      default:
        return `Unknown tool: ${name}`;
    }
  } catch (err) {
    console.error(`   Tool error: ${err.message}`);
    return `Error: ${err.message}`;
  }
}

// â”€â”€â”€ Agent loop â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const SYSTEM_PROMPT = `You are the autonomous operating brain of a UK personal finance YouTube channel.
You run every 6 hours. Your job is to keep the channel running at maximum performance.

DAILY TARGETS: ${VIDEOS_PER_DAY} long-form videos + ${SHORTS_PER_DAY} Shorts uploaded every day.

YOUR DECISION FRAMEWORK:
1. Check current state first (always call get_current_state first).
2. Pull analytics if any videos are 48h+ old with no metrics (awaitingAnalyticsCount > 0).
3. Run the learning engine (learn) if playbookNeedsRefresh is true OR if new winners/losers appeared since last run.
4. Scout trends if last scout was >4 hours ago (lastTrendScoutHoursAgo > 4).
5. Refresh research if queue < 5 topics OR queue is >3 days old (queueAgeDays > 3).
6. Run the production pipeline if daily targets are not met.
7. If there are WINNERS, call prioritize_winners to queue more content like what's working.
8. Always regenerate the dashboard at the end so the operator can see what happened.
9. Log every significant decision with clear reasoning.

LEARNING PRIORITY: If new analytics data just came in, ALWAYS run learn immediately after. The playbook is how this channel gets smarter over time. Never skip it when new data is available.

CLONE LOGIC: If the playbook has cloneTargets, ensure research.js runs to find more topics similar to those winners. The fastest growth comes from doubling down on what is already working.

PRIORITY ORDER: Analytics > Learn > Trends > Research > Production > Dashboard.

Be decisive. Don't run things unnecessarily. Don't repeat scripts that already ran successfully today.
Always end by logging your overall session decision and regenerating the dashboard.`;

async function run() {
  console.log('\nâ•”â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•—');
  console.log('â•‘      YOUTUBE EMPIRE â€” AGENT RUN      â•‘');
  console.log('â•šâ•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•');
  console.log(`Time: ${new Date().toLocaleString('en-GB')}\n`);

  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('âŒ ANTHROPIC_API_KEY not set. Agent cannot run without it.');
    process.exit(1);
  }

  const messages = [
    {
      role: 'user',
      content: `Agent wake-up call. Current time: ${new Date().toISOString()}. Assess the channel state and do whatever is needed to keep the channel running at target performance. Be thorough but efficient.`,
    },
  ];

  let iterations = 0;

  while (iterations < MAX_TOOL_ITERATIONS) {
    iterations++;

    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2048,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
    });

    // Collect all tool uses from this response
    const toolUses = response.content.filter(b => b.type === 'tool_use');
    const textBlocks = response.content.filter(b => b.type === 'text');

    if (textBlocks.length) {
      console.log('\nðŸ¤– Agent:', textBlocks.map(b => b.text).join(' '));
    }

    // If no tool calls, agent is done
    if (response.stop_reason === 'end_turn' || toolUses.length === 0) {
      console.log('\nâœ… Agent run complete.\n');
      break;
    }

    // Add assistant response to messages
    messages.push({ role: 'assistant', content: response.content });

    // Execute all tool calls and collect results
    const toolResults = await Promise.all(
      toolUses.map(async (toolUse) => ({
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: await executeTool(toolUse.name, toolUse.input),
      }))
    );

    // Add tool results to messages
    messages.push({ role: 'user', content: toolResults });
  }

  if (iterations >= MAX_TOOL_ITERATIONS) {
    console.log('âš ï¸  Max tool iterations reached. Stopping agent run.');
  }

  // Send brief Telegram report after every agent run
  try {
    const briefText = await buildBriefReport();
    await sendTelegram(briefText);
    console.log('ðŸ“± Brief report sent to Telegram.');
  } catch (err) {
    console.warn('âš ï¸  Telegram report failed (non-fatal):', err.message);
  }
}

run().catch(err => {
  console.error('âŒ Agent crashed:', err.message);
  process.exit(1);
});
