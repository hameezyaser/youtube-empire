/**
 * auth.js
 * One-time OAuth2 setup for YouTube upload access.
 * Run ONCE: node scripts/auth.js
 * Browser opens automatically — just click Allow.
 */

import 'dotenv/config';
import { google } from 'googleapis';
import fs from 'fs-extra';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube',
  'https://www.googleapis.com/auth/youtube.readonly',
];

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function saveToken(refreshToken) {
  const envPath = path.join(__dirname, '..', '.env');
  if (await fs.pathExists(envPath)) {
    let envContent = await fs.readFile(envPath, 'utf8');
    if (envContent.includes('YOUTUBE_REFRESH_TOKEN=')) {
      envContent = envContent.replace(/YOUTUBE_REFRESH_TOKEN=.*/, `YOUTUBE_REFRESH_TOKEN=${refreshToken}`);
    } else {
      envContent += `\nYOUTUBE_REFRESH_TOKEN=${refreshToken}`;
    }
    await fs.writeFile(envPath, envContent);
    console.log('✅ Refresh token saved to .env');
  }
}

async function run() {
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error('❌ YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are not set in .env');
    process.exit(1);
  }

  const port = 8080;
  const redirectUri = `http://localhost:${port}`;
  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });

  console.log('\n🔐 YOUTUBE OAUTH SETUP\n');
  console.log(`Starting local server on port ${port}...`);
  console.log('\nOpen this URL in your browser:\n');
  console.log(authUrl);
  console.log('\nWaiting for Google to redirect back...\n');

  await new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, redirectUri);
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');

      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(`<h1>❌ Auth failed: ${error}</h1><p>You can close this tab.</p>`);
        server.close();
        reject(new Error(`OAuth error: ${error}`));
        return;
      }

      if (!code) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>Waiting...</h1>');
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>✅ Authorised! You can close this tab and return to the terminal.</h1>');
      server.close();

      try {
        const { tokens } = await oauth2Client.getToken(code);
        console.log('✅ Token received.');
        await saveToken(tokens.refresh_token);
        console.log('\n🎉 Done! You can now upload videos. Run: node scripts/upload.js hmrc-2026');
        resolve();
      } catch (e) {
        reject(e);
      }
    });

    server.listen(port, () => {
      console.log(`Server ready on ${redirectUri}`);
    });

    server.on('error', reject);
  });
}

run().catch(e => { console.error('❌', e.message); process.exit(1); });
