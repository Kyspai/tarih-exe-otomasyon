import fs from 'fs';
import path from 'path';

// Uploads local MP4 to a direct static HTTPS host with 4-host fallback (works on BOTH home PC and GitHub Actions datacenter IPs!)
async function uploadTempMp4(videoPath) {
  const bytes = fs.readFileSync(videoPath);
  const name = path.basename(videoPath);
  const errors = [];

  // 1. uguu.se (fast, datacenter-friendly, direct static .mp4 URL, auto-expires in 3h)
  try {
    const form = new FormData();
    form.append('files[]', new Blob([bytes], { type: 'video/mp4' }), name);
    const res = await fetch('https://uguu.se/upload?output=text', {
      method: 'POST',
      headers: { 'User-Agent': 'tarih-exe-publisher/2.0' },
      body: form
    });
    const url = (await res.text()).trim();
    if (res.ok && url.startsWith('https://')) return url;
    errors.push(`uguu(${res.status}): ${url.slice(0, 80)}`);
  } catch (e) { errors.push(`uguu: ${e.message}`); }

  // 2. 0x0.st (direct static HTTPS URL, datacenter-friendly)
  try {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'video/mp4' }), name);
    const res = await fetch('https://0x0.st', {
      method: 'POST',
      headers: { 'User-Agent': 'tarih-exe-publisher/2.0' },
      body: form
    });
    const url = (await res.text()).trim();
    if (res.ok && url.startsWith('https://')) return url;
    errors.push(`0x0(${res.status}): ${url.slice(0, 80)}`);
  } catch (e) { errors.push(`0x0: ${e.message}`); }

  // 3. litterbox.catbox.moe (1h temporary direct static .mp4 URL)
  try {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('time', '1h');
    form.append('fileToUpload', new Blob([bytes], { type: 'video/mp4' }), name);
    const res = await fetch('https://litterbox.catbox.moe/resources/internals/api.php', { method: 'POST', body: form });
    const url = (await res.text()).trim();
    if (res.ok && url.startsWith('https://')) return url;
    errors.push(`litterbox(${res.status}): ${url.slice(0, 80)}`);
  } catch (e) { errors.push(`litterbox: ${e.message}`); }

  // 4. catbox.moe (works great from residential IPs)
  try {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([bytes], { type: 'video/mp4' }), name);
    const res = await fetch('https://catbox.moe/user/api.php', { method: 'POST', body: form });
    const url = (await res.text()).trim();
    if (res.ok && url.startsWith('https://')) return url;
    errors.push(`catbox(${res.status}): ${url.slice(0, 80)}`);
  } catch (e) { errors.push(`catbox: ${e.message}`); }

  throw new Error(`Geçici MP4 host hatası: ${errors.join(' | ')}`);
}

// Publishes local MP4 directly to Instagram Reels via official Meta Instagram Graph API
// Priority 1: Official Meta Resumable Direct Binary Upload (rupload.facebook.com — ZERO third-party host dependency!)
// Priority 2: 4-host static URL fallback if resumable upload ever returns an error.
export async function uploadToInstagramReels({ videoPath, caption }) {
  const igUserId = process.env.INSTAGRAM_ACCOUNT_ID;
  const igToken = process.env.INSTAGRAM_ACCESS_TOKEN;

  if (!igUserId || !igToken) {
    return { ok: false, reason: 'Instagram bağlantısı ayarlı değil (.env içinde INSTAGRAM_ACCOUNT_ID / INSTAGRAM_ACCESS_TOKEN eksik)' };
  }

  // Sanitize caption for Instagram Reels (never send YouTube's #shorts tag to Instagram!)
  const igCaption = String(caption || '')
    .replace(/#shorts\b/gi, '#reels')
    .replace(/(#reels\b[\s\S]*?)#reels\b/gi, '$1')
    .trim();

  const bytes = fs.readFileSync(videoPath);
  let containerId = null;
  let directUrl = 'resumable-direct';

  // --- PRIORITY 1: Official Meta Resumable Direct Upload (100% datacenter-safe, no uguu/0x0/catbox needed!) ---
  try {
    const initRes = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        media_type: 'REELS',
        upload_type: 'resumable',
        caption: igCaption,
        share_to_feed: true,
        access_token: igToken
      })
    });
    const initData = await initRes.json();
    if (initData.id) {
      const uploadUri = initData.uri || `https://rupload.facebook.com/ig-api-upload/v21.0/${initData.id}`;
      const upRes = await fetch(uploadUri, {
        method: 'POST',
        headers: {
          'Authorization': `OAuth ${igToken}`,
          'offset': '0',
          'file_size': String(bytes.length),
          'Content-Type': 'application/octet-stream'
        },
        signal: AbortSignal.timeout(120000),
        body: bytes
      });
      const upData = await upRes.json().catch(() => ({}));
      if (upRes.ok && (upData.success !== false)) {
        containerId = initData.id;
        console.log(`✅ [IG] Meta Resumable doğrudan MP4 yükleme başarılı (container: ${containerId})`);
      } else {
        console.warn(`⚠️ [IG] Resumable binary upload hatası (${upRes.status}):`, JSON.stringify(upData).slice(0, 160));
      }
    } else {
      console.warn('⚠️ [IG] Resumable init hatası:', JSON.stringify(initData).slice(0, 160));
    }
  } catch (e) {
    console.warn('⚠️ [IG] Resumable upload ağ hatası, yedek hostlara geçiliyor:', e.message);
  }

  // --- PRIORITY 2: Fallback via temp static MP4 hosts ---
  if (!containerId) {
    try {
      directUrl = await uploadTempMp4(videoPath);
    } catch (e) {
      return { ok: false, reason: e.message };
    }
    const createRes = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        media_type: 'REELS',
        video_url: directUrl,
        caption: igCaption,
        share_to_feed: true,
        access_token: igToken
      })
    });
    const createData = await createRes.json();
    if (!createData.id) {
      return { ok: false, reason: `Container hatası: ${JSON.stringify(createData)}` };
    }
    containerId = createData.id;
  }

  // 3. Poll until Meta finishes processing
  for (let i = 0; i < 36; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const stRes = await fetch(`https://graph.facebook.com/v21.0/${containerId}?fields=status_code,status&access_token=${igToken}`, {
      signal: AbortSignal.timeout(20000)
    });
    const st = await stRes.json();
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') {
      return { ok: false, reason: `Meta işleme hatası (${directUrl}): ${JSON.stringify(st)}` };
    }
  }

  // 4. Publish Reel
  const pubRes = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ creation_id: containerId, access_token: igToken })
  });
  const pubData = await pubRes.json();
  if (!pubData.id) return { ok: false, reason: `Yayınlama hatası: ${JSON.stringify(pubData)}` };

  return { ok: true, id: pubData.id, mediaUrl: directUrl };
}
