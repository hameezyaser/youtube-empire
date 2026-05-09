/**
 * ecosystem.config.cjs
 * PM2 process manager configuration.
 *
 * SETUP (one time):
 *   npm install -g pm2
 *   cd "C:\Users\eshaa\Desktop\Claude Code\youtube-empire"
 *   pm2 start ecosystem.config.cjs
 *   pm2 save
 *
 * WINDOWS AUTO-START ON BOOT:
 *   npm install -g pm2-windows-startup
 *   pm2-startup install
 *
 * USEFUL COMMANDS:
 *   pm2 list              — see all running jobs
 *   pm2 logs yt-agent     — stream agent logs
 *   pm2 logs yt-trends    — stream trend scout logs
 *   pm2 stop all          — pause everything
 *   pm2 restart all       — restart everything
 *   pm2 delete all        — wipe all jobs (then re-run pm2 start)
 */

module.exports = {
  apps: [

    // ── Agent Brain (every 6 hours) ─────────────────────────────────────────
    // Checks state, runs whatever is needed (research, pipeline, analytics).
    // This is the only script you need running — it calls everything else.
    {
      name: 'yt-agent',
      script: './scripts/agent.js',
      cron_restart: '0 */6 * * *',  // 12am, 6am, 12pm, 6pm
      autorestart: false,           // Don't restart on exit — it's a one-shot job
      watch: false,
      log_file: './logs/agent.log',
      error_file: './logs/agent-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },

    // ── Trend Scout (every 4 hours) ─────────────────────────────────────────
    // Scans Reddit + YouTube + autocomplete for viral opportunities.
    // Injects trending topics into the queue at high priority.
    {
      name: 'yt-trends',
      script: './scripts/trend-scout.js',
      cron_restart: '0 */4 * * *',  // Every 4 hours
      autorestart: false,
      watch: false,
      log_file: './logs/trends.log',
      error_file: './logs/trends-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },

    // ── Analytics Pull (8am and 8pm daily) ──────────────────────────────────
    // Pulls CTR + AVD from YouTube Analytics for videos that are 48h+ old.
    // Results appear in data/analytics.json and dashboard.html.
    {
      name: 'yt-analytics',
      script: './scripts/analytics.js',
      cron_restart: '0 8,20 * * *',  // 8am and 8pm
      autorestart: false,
      watch: false,
      log_file: './logs/analytics.log',
      error_file: './logs/analytics-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },

    // ── Learning Engine (after each analytics pull — 8:15am and 8:15pm) ────
    // Analyses all video performance data and writes data/playbook.json.
    // All future scripts inject the playbook automatically.
    {
      name: 'yt-learn',
      script: './scripts/learn.js',
      cron_restart: '15 8,20 * * *',  // 8:15am and 8:15pm (15 min after analytics)
      autorestart: false,
      watch: false,
      log_file: './logs/learn.log',
      error_file: './logs/learn-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },

    // ── Daily Telegram Report (9am) ─────────────────────────────────────────
    // Full report: performance, learnings, proof of yesterday's commitments, new commitments.
    // Brief reports are also sent automatically after every agent run.
    {
      name: 'yt-report',
      script: './scripts/report.js',
      args: 'full',
      cron_restart: '0 9 * * *',  // 9am daily
      autorestart: false,
      watch: false,
      log_file: './logs/report.log',
      error_file: './logs/report-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },

    // ── Dashboard Refresh (every 2 hours) ───────────────────────────────────
    // Regenerates data/dashboard.html so you always have fresh visuals.
    // Open data/dashboard.html in your browser to see live channel state.
    {
      name: 'yt-dashboard',
      script: './scripts/dashboard-gen.js',
      cron_restart: '0 */2 * * *',  // Every 2 hours
      autorestart: false,
      watch: false,
      log_file: './logs/dashboard.log',
      error_file: './logs/dashboard-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
      },
    },

    // ── Agent Dashboard (always-on web server) ──────────────────────────────
    // Interactive dashboard at http://localhost:3001
    // Chat with Marcus, Sophie, James, Priya, Leo, Aisha, Tom
    {
      name: 'yt-dashboard-server',
      script: './dashboard/server.js',
      autorestart: true,
      watch: false,
      log_file: './logs/dashboard-server.log',
      error_file: './logs/dashboard-server-error.log',
      time: true,
      env: {
        NODE_ENV: 'production',
        DASHBOARD_PORT: 3003,
      },
    },

  ],
};
