import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

export async function verifyInstagramRecent(limit = 6) {
  const igId = process.env.INSTAGRAM_ACCOUNT_ID;
  const tok = process.env.INSTAGRAM_ACCESS_TOKEN;
  if (!igId || !tok) return { ok: false, error: 'IG credentials eksik', items: [] };

  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${igId}/media?fields=id,caption,media_type,permalink,timestamp&limit=${limit}&access_token=${tok}`, {
      signal: AbortSignal.timeout(20000)
    });
    const data = await res.json();
    if (!data.data) return { ok: false, error: JSON.stringify(data), items: [] };

    return {
      ok: true,
      items: data.data.map(m => ({
        id: m.id,
        type: m.media_type,
        url: m.permalink,
        time: m.timestamp,
        caption: (m.caption || '').replace(/\n/g, ' ').slice(0, 75)
      }))
    };
  } catch (e) {
    return { ok: false, error: `IG doğrulama ağ hatası: ${e.message}`, items: [] };
  }
}

export async function verifyYouTubeVideo(videoId) {
  if (!videoId) return { ok: false, error: 'videoId yok' };
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/shorts/${videoId}&format=json`, {
      signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json();
    return { ok: true, title: data.title, author: data.author_name, url: `https://youtube.com/shorts/${videoId}` };
  } catch (e) {
    return { ok: false, error: `YT doğrulama ağ hatası: ${e.message}` };
  }
}

export async function verifyPublishPair({ ytId, igMediaId }) {
  // Wait briefly for API propagation
  await new Promise(r => setTimeout(r, 8000));
  const yt = ytId ? await verifyYouTubeVideo(ytId) : { ok: false, error: 'YT yüklenmedi' };
  const igList = await verifyInstagramRecent(5);
  const igFound = igMediaId ? igList.items.find(x => x.id === String(igMediaId)) : null;
  return {
    ytVerified: yt.ok,
    igVerified: Boolean(igFound),
    yt,
    ig: igFound || { ok: false, error: igList.error || 'Son 5 Reels arasında bulunamadı' }
  };
}

// CLI standalone audit: node verify-uploads.mjs [ytVideoId]
if (process.argv[1] && process.argv[1].endsWith('verify-uploads.mjs')) {
  const ytId = process.argv[2];
  console.log('🔍 Instagram Reels (@tarihexe_) son yüklemeler kontrol ediliyor...');
  const ig = await verifyInstagramRecent(8);
  console.log(JSON.stringify(ig, null, 2));
  if (ytId) {
    console.log(`\n🔍 YouTube Shorts (${ytId}) kontrol ediliyor...`);
    console.log(JSON.stringify(await verifyYouTubeVideo(ytId), null, 2));
  }
}
