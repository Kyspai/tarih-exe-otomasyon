import { execFileSync } from 'child_process';
import dns from 'dns';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Prevent Node 22 Happy Eyeballs IPv6 ETIMEDOUT on GitHub Actions Ubuntu runners
try { dns.setDefaultResultOrder('ipv4first'); } catch {}
try { if (typeof net.setDefaultAutoSelectFamily === 'function') net.setDefaultAutoSelectFamily(false); } catch {}
import { uploadToYouTube } from './upload-youtube.mjs';
import { uploadToInstagramReels } from './upload-instagram.mjs';
import { uploadToTikTok } from './upload-tiktok.mjs';
import { runQualityGate } from './qa-check.mjs';
import { verifyPublishPair } from './verify-uploads.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDER_DIR = __dirname;
const ROOT = path.resolve(RENDER_DIR, '..');
const QUEUE_PATH = path.join(ROOT, 'otomatik-konu-kuyrugu.json');
const ENV_PATH = path.join(RENDER_DIR, '.env');

// Load local .env if present (in GitHub Actions, env vars come directly from Secrets)
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

// Auto-refill queue via Gemini when all prepared topics are finished (infinite autonomous publishing!)
async function refillQueueIfNeeded(queue) {
  if (queue.nextIndex < queue.topics.length) return queue;

  console.log('♻️ [AUTO-DAILY] Hazır konu kuyruğu bitti! Gemini ile 10 yeni özgün tarih konusu üretiliyor...');
  const apiKey = process.env.GEMINI_API_KEY;
  const prompt = `Sen "tarih.exe" adlı viral Türkçe tarih animasyon kanalının içerik yönetmenisin.
Daha önce işlenen şu konularla ASLA tekrara düşme:
${queue.topics.map((t, i) => `${i + 1}. ${t}`).join('\n')}

3'LÜ VİRAL FORMAT DÖNÜŞÜMÜ (ZORUNLU — ağırlık Osmanlı/Türk + en ünlü dünya liderleri):
- %35 Lider VS Kıyaslama (Örn: "Fatih mi, Yavuz mu? Kimin Hamlesi Daha İmkânsızdı?", "Timur mu, Cengiz Han mı?")
- %40 Şok Karar / Gizli Gerçek (Örn: "Atatürk ve 57. Alay Emri (1915)", "IV. Murad ve Bağdat Yemini (1638)")
- %25 Tarihin En Büyük İhanet & Tuzakları (Örn: "Brütüs ve Sezar İhaneti (MÖ 44)", "300 Spartalı Geçit Tuzağı (MÖ 480)")
10 YENİ konu üret ve SADECE geçerli bir JSON dizisi döndür:
["Konu 1 (Yıl)", "Konu 2 (Yıl)", ...]`;

  const models = ['gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
  for (const m of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) continue;
      const newTopics = JSON.parse(raw);
      if (Array.isArray(newTopics) && newTopics.length >= 5) {
        queue.topics.push(...newTopics.map(String));
        fs.writeFileSync(QUEUE_PATH, JSON.stringify(queue, null, 2), 'utf8');
        console.log(`✅ [AUTO-DAILY] Kuyruğa ${newTopics.length} yeni tarih konusu eklendi!`);
        return queue;
      }
    } catch (e) {
      console.log(`[AUTO-DAILY] Kuyruk yenileme denemesi (${m}) hata:`, e.message);
    }
  }
  // Safe fallback wrap-around if API temporarily unavailable
  queue.nextIndex = 0;
  return queue;
}

async function fetchWithRetry(url, options, label = 'fetch', attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fetch(url, options);
    } catch (e) {
      lastErr = e;
      console.warn(`⚠️ [${label}] Deneme ${i}/${attempts} başarısız: ${e.message}`);
      if (i < attempts) await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
  throw lastErr;
}

async function notifyTelegram(text, videoPath = null, videoCaption = '') {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_OWNER_ID;
  if (!token || !chatId) return;

  const api = `https://api.telegram.org/bot${token}`;
  try {
    await fetchWithRetry(`${api}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown' })
    }, 'Telegram sendMessage', 3);
  } catch (e) {
    console.error('⚠️ [Telegram] Özet mesajı gönderilemedi (yayın akışı devam ediyor):', e.message);
  }

  if (videoPath && fs.existsSync(videoPath)) {
    try {
      const videoBytes = fs.readFileSync(videoPath);
      await fetchWithRetry(`${api}/sendVideo`, {
        method: 'POST',
        body: (() => {
          const form = new FormData();
          form.append('chat_id', String(chatId));
          // Attach the exact ready-to-copy TikTok caption directly onto the MP4 video message!
          form.append('caption', (videoCaption || '📱 TikTok için hazır MP4!').slice(0, 1020));
          form.append('video', new Blob([videoBytes], { type: 'video/mp4' }), path.basename(videoPath));
          return form;
        })()
      }, 'Telegram sendVideo', 3);
    } catch (e) {
      console.error('⚠️ [Telegram] Video gönderilemedi (yayın akışı devam ediyor):', e.message);
    }
  }
}

async function main() {
  if (!fs.existsSync(QUEUE_PATH)) {
    fs.writeFileSync(QUEUE_PATH, JSON.stringify({ nextIndex: 0, topics: ['1518 Strazburg Dans Vebası'] }, null, 2), 'utf8');
  }

  let queue = JSON.parse(fs.readFileSync(QUEUE_PATH, 'utf8'));
  const manualTopic = process.argv.slice(2).join(' ').trim();
  if (!manualTopic) {
    queue = await refillQueueIfNeeded(queue);
  }

  let topic = manualTopic || queue.topics[queue.nextIndex];
  const RESERVE_DIR = path.join(RENDER_DIR, 'pre-rendered');
  const RESERVE_MP4 = path.join(RESERVE_DIR, 'ready.mp4');
  const RESERVE_META = path.join(RESERVE_DIR, 'ready.json');
  let usedReserve = false;
  let info;

  if (!manualTopic && fs.existsSync(RESERVE_MP4) && fs.existsSync(RESERVE_META)) {
    usedReserve = true;
    info = JSON.parse(fs.readFileSync(RESERVE_META, 'utf8'));
    info.videoPath = RESERVE_MP4;
    if (info.topic) topic = info.topic;
    console.log(`\n🔒 [AUTO-DAILY] Onaylı kilitli yedek video bulundu, doğrudan yayınlanıyor: ${topic}`);
  } else {
    console.log(`\n🚀 [AUTO-DAILY] Günün videosu üretiliyor: ${topic}`);
    // 1. Generate video using our 2D vector v5 engine (0.00s animated hook + 0.001s acoustic silence sync + Sadaltager + mood music)
    const out = execFileSync('node', [path.join(RENDER_DIR, 'generate-episode.mjs'), topic], {
      cwd: RENDER_DIR,
      encoding: 'utf8'
    });
    const m = out.match(/DONE_JSON:(.+)/);
    if (!m) throw new Error('Video çıktısı alınamadı');
    info = JSON.parse(m[1].trim());
  }

  const rawYtTitle = info.youtubeTitle || info.shortTitle || topic;
  const ytTitle = String(rawYtTitle).replace(/\s*#shorts\b/gi, '').replace(/\s{2,}/g, ' ').trim();
  const ytTags = Array.isArray(info.youtubeTags) && info.youtubeTags.length ? info.youtubeTags : ['tarih', 'shorts', 'belgesel', 'animasyon', 'tarihexe'];
  const caption = info.socialCaption || `${topic}\n\nSen olsan ne yapardın? Yorumlara yaz! 👇\n#tarih #shorts #tarihexe`;

  // 1.5. AUTOMATED QUALITY GATE — Blocks publishing if video/audio/layout is broken!
  console.log('🛡️ [QA] Otomatik Kalite Kontrol Kapısı çalışıyor...');
  const qa = await runQualityGate({
    videoPath: info.videoPath,
    title: ytTitle,
    caption,
    voiceEngine: info.voiceEngine
  });
  console.log('[QA] Sonuç:', JSON.stringify(qa));

  if (!qa.pass) {
    const failMsg = [
      `🚨 *QA KALİTE KAPISI YAYINI DURDURDU!*`,
      `🎬 *Konu:* ${topic}`,
      `❌ *Tespit Edilen Sorunlar:*\n${qa.issues.map(x => `• ${x}`).join('\n')}`,
      `\n_Bozuk video YouTube ve Instagram'a YÜKLENMEDİ!_`
    ].join('\n');
    await notifyTelegram(failMsg);
    throw new Error(`QA başarısız: ${qa.issues.join(' | ')}`);
  }

  // 2. Auto-upload to YouTube Shorts
  console.log('[AUTO-DAILY] YouTube Shorts yükleniyor...');
  const yt = await uploadToYouTube({ videoPath: info.videoPath, title: ytTitle, description: caption, tags: ytTags });

  // 3. Auto-upload to Instagram Reels
  console.log('[AUTO-DAILY] Instagram Reels yükleniyor...');
  const ig = await uploadToInstagramReels({ videoPath: info.videoPath, caption, title: ytTitle });

  // 4. Optional TikTok API upload (only if Upload-Post key is configured; otherwise delivered via Telegram with caption)
  let ttLine = '📱 Telegram\'a MP4 + hazır açıklama gönderildi';
  if (process.env.UPLOAD_POST_API_KEY && process.env.UPLOAD_POST_USER) {
    console.log('[AUTO-DAILY] TikTok yükleniyor...');
    const tt = await uploadToTikTok({ videoPath: info.videoPath, caption });
    ttLine = tt.ok ? `Yayında (${tt.url})` : `⚠️ ${tt.reason}`;
  }

  // 5. Advance queue index ONLY if at least one platform (YouTube or Instagram) succeeded
  const anyPublished = Boolean(yt.ok || ig.ok);
  if (!manualTopic && anyPublished) {
    queue.nextIndex += 1;
    fs.writeFileSync(QUEUE_PATH, JSON.stringify(queue, null, 2), 'utf8');
  } else if (!anyPublished) {
    console.error('⚠️ [AUTO-DAILY] Ne YouTube ne Instagram yüklemesi başarılı oldu; queue.nextIndex ilerletilmedi!');
  }

  // 5.5. Verify both platforms actually went live!
  console.log('🔍 [VERIFY] YouTube ve Instagram canlı yayın doğrulaması yapılıyor...');
  const ver = await verifyPublishPair({ ytId: yt.ok ? yt.id : null, igMediaId: ig.ok ? ig.id : null });

  // 6. Send summary + MP4 (with ready-to-copy TikTok caption attached directly to the video!)
  const report = [
    `${(ver.ytVerified && ver.igVerified) ? '✅' : '⚠️'} *tarih.exe Bulut Yayını Tamamlandı!*`,
    `🎬 *Konu:* ${topic} (${info.duration}s)`,
    `🛡️ *QA Kontrolü:* GEÇTİ (${qa.score}/10 — ${qa.note || 'Sorunsuz'})`,
    `🔍 *Canlı Doğrulama:* YouTube ${ver.ytVerified ? '✅' : '❌'} | Instagram ${ver.igVerified ? '✅' : '❌'}`,
    `🎙️ *Ses:* ${info.voiceEngine}`,
    `▶️ *YouTube Shorts:* ${yt.ok ? yt.url : '⚠️ ' + yt.reason}`,
    `📸 *Instagram Reels:* ${ig.ok ? (ver.ig?.url || 'Yayında (ID: ' + ig.id + ')') : '⚠️ ' + ig.reason}`,
    `🎵 *TikTok:* ${ttLine}`
  ].join('\n');

  console.log('\n' + report);
  await notifyTelegram(report, info.videoPath, caption);

  // Clean up one-shot locked reserve video ONLY after at least one platform published successfully!
  if (usedReserve && anyPublished) {
    try { fs.rmSync(RESERVE_MP4, { force: true }); } catch {}
    try { fs.rmSync(RESERVE_META, { force: true }); } catch {}
    console.log('🧹 [AUTO-DAILY] Kilitli yedek video temizlendi; yarından itibaren normal günlük otomatik üretime dönülecek.');
  } else if (usedReserve && !anyPublished) {
    console.warn('🔒 [AUTO-DAILY] Yayın başarısız olduğu için kilitli yedek video (pre-rendered) SİLİNMEDİ.');
  }

  if (!anyPublished) {
    process.exitCode = 1;
  }
}

main().catch(async err => {
  console.error('❌ [AUTO-DAILY] Hata:', err);
  await notifyTelegram(`❌ Bulut otomatik video üretiminde hata: ${err.message}`);
  process.exit(1);
});
