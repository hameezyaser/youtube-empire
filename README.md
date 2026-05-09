# YouTube Empire

End-to-end automated pipeline for a faceless UK personal finance YouTube channel. Research → Script → Voiceover → Video → SEO → Upload. Runs fully unattended.

Built with Claude AI, Kokoro TTS, Remotion, and YouTube Data API v3.

## What it does

```
research.js     → finds 10 high-opportunity topics from competitor gap analysis
script-gen.js   → writes retention-engineered scripts (hook → stakes → solution → CTA)
voiceover.js    → converts scripts to MP3 (Kokoro bm_george voice)
video-gen.js    → renders full video: stock footage + captions + motion graphics (Remotion)
seo-gen.js      → generates 10 title variants, full description, 15 tags
upload.js       → schedules and uploads via YouTube Data API v3
analytics.js    → pulls CTR + AVD 48h after upload, flags winners for replication
agent.js        → orchestrates the full pipeline autonomously via PM2
```

## Stack

- Node.js (ESM) + Claude Sonnet 4 (scripts, SEO, research)
- Kokoro TTS (British voice, local — no API cost)
- Remotion (video render)
- YouTube Data API v3 (upload + analytics)
- Google Gemini (trend research)
- PM2 (process manager for 24/7 agent)

## Key design decisions

- **No ElevenLabs** — switched to Kokoro for zero per-minute TTS cost at scale
- **Retention-first scripts** — every script follows a strict 8-section template with mandatory hooks every 90 seconds
- **Anti-demonetisation** — varied hook types, AI disclosure toggle on upload, metaphorical B-roll (not literal)
- **Session contribution over watch time** — end screens link to exact next-step videos, serialised playlists auto-play

## Setup

```bash
npm install
cp .env.example .env
# Add ANTHROPIC_API_KEY, YOUTUBE credentials, GEMINI_API_KEY
node scripts/auth.js    # generate YouTube OAuth token
npm run status          # check pipeline state
```

## Run

```bash
npm run pipeline    # full run: research → produce → upload
npm run agent       # start 24/7 autonomous agent via PM2
npm run status      # current queue and today's upload count
```

---

> I build things like this for clients. If you want a custom AI automation, content pipeline, or Claude Code workflow — **[DM me on Reddit](https://reddit.com/u/hameezyaser)** or find me on Fiverr.
