import { google } from 'googleapis';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CREDS_PATH = path.join(__dirname, 'youtube-client-secret.json');
const TOKEN_PATH = path.join(__dirname, 'youtube-token.json');

export async function uploadToYouTube({ videoPath, title, description, tags = ['tarih', 'shorts', 'belgesel', 'animasyon', 'tarihexe'], privacyStatus = 'public' }) {
  const credsRaw = process.env.YOUTUBE_CLIENT_SECRET_JSON || (fs.existsSync(CREDS_PATH) ? fs.readFileSync(CREDS_PATH, 'utf8') : null);
  const tokenRaw = process.env.YOUTUBE_TOKEN_JSON || (fs.existsSync(TOKEN_PATH) ? fs.readFileSync(TOKEN_PATH, 'utf8') : null);

  if (!credsRaw || !tokenRaw) {
    return { ok: false, reason: 'YouTube OAuth kurulu değil (YOUTUBE_CLIENT_SECRET_JSON / YOUTUBE_TOKEN_JSON eksik)' };
  }

  const creds = JSON.parse(credsRaw);
  const { client_id, client_secret } = creds.installed || creds.web;
  const oauth2Client = new google.auth.OAuth2(client_id, client_secret, 'http://localhost:3456/oauth2callback');
  oauth2Client.setCredentials(JSON.parse(tokenRaw));

  const fullDescription = description.includes('incompetech.com')
    ? description
    : `${description}\n\n🎵 Müzik: Kevin MacLeod (incompetech.com) — CC BY 4.0`;

  const cleanTitle = String(title || '')
    .replace(/\s*#shorts\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 98);

  try {
    const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
    const res = await youtube.videos.insert({
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title: cleanTitle,
          description: fullDescription,
          tags,
          categoryId: '24',
          defaultLanguage: 'tr',
          defaultAudioLanguage: 'tr'
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: false
        }
      },
      media: {
        body: fs.createReadStream(videoPath)
      }
    });

    const id = res.data.id;
    return { ok: true, id, url: `https://youtube.com/shorts/${id}` };
  } catch (err) {
    const msg = err?.response?.data?.error_description || err?.response?.data?.error || err?.message || String(err);
    return { ok: false, reason: `YouTube API hatası (${msg})` };
  }
}
