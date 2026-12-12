import puppeteer from 'puppeteer-core';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { execFileSync, spawn, spawnSync } from 'child_process';
import dns from 'dns';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { buildRealMapSvg, fetchMultipleWikimediaArts, generateCinematicArts } from './visual-assets.mjs';

try { dns.setDefaultResultOrder('ipv4first'); } catch {}
try { if (typeof net.setDefaultAutoSelectFamily === 'function') net.setDefaultAutoSelectFamily(false); } catch {}

import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RENDER_DIR = __dirname;
const ROOT = path.resolve(RENDER_DIR, '..');
const VIDEOS_DIR = path.join(ROOT, 'bolumler');
fs.mkdirSync(VIDEOS_DIR, { recursive: true });
const TEMPLATE_URL = 'file:///' + path.join(RENDER_DIR, 'universal-template.html').replace(/\\/g, '/');

function resolveChromePath() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium'
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('Chrome/Chromium bulunamadı! CHROME_PATH ayarlayın.');
}
const CHROME_PATH = resolveChromePath();
const VOICE_CFG = JSON.parse(fs.readFileSync(path.join(RENDER_DIR, 'voice-config.json'), 'utf8'));

// Load .env
const ENV_PATH = path.join(RENDER_DIR, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

const ARGS = process.argv.slice(2);
const EXACT_SYNC = ARGS.includes('--exact-sync');
const scriptFlagIdx = ARGS.indexOf('--script');
const SCRIPT_FILE = scriptFlagIdx !== -1 ? ARGS[scriptFlagIdx + 1] : null;
const TOPIC = ARGS.filter((a, i) => a !== '--exact-sync' && a !== '--script' && (scriptFlagIdx === -1 || i !== scriptFlagIdx + 1)).join(' ').trim();
if (!TOPIC && !SCRIPT_FILE) {
  console.error('Kullanım: node generate-episode.mjs "Konu" [--exact-sync] [--script dosya.json]');
  process.exit(1);
}

const SLUG = (TOPIC || path.basename(SCRIPT_FILE, '.json')).toLowerCase()
  .replace(/ğ/g,'g').replace(/ü/g,'u').replace(/ş/g,'s').replace(/ı/g,'i').replace(/ö/g,'o').replace(/ç/g,'c')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'yeni-bolum';

const TMP_DIR = path.join(RENDER_DIR, `tmp_gen_${SLUG}`);
const OUT_VIDEO = path.join(VIDEOS_DIR, `${SLUG}.mp4`);
const OUT_META = path.join(VIDEOS_DIR, `${SLUG}.json`);
fs.mkdirSync(TMP_DIR, { recursive: true });

function runFFmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
}

function getDuration(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', filePath
  ], { encoding: 'utf8' });
  return parseFloat(out.trim());
}

// 1. Generate 7-sentence structured documentary script via Gemini Text API
async function generateScriptJSON(topic) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY eksik');

  const prompt = `Sen "tarih.exe" adlı viral (100K+ izlenme hedefli), 25-32 saniyelik karanlık sinematik dikey tarih belgeseli kanalının baş senaristisin.
VİRAL HOOK, MERAK DÜĞÜMÜ, TERS KÖŞE & GERÇEK LOOP KURALLARI (v15 - 10K-100K HEDEFİ, ZORUNLU):
1. Cümle 1 (İLK 0.5 SN MERAK DÜĞÜMÜ / OPEN LOOP, SONUCU ASLA BAŞTAN SÖYLEME!): ASLA "1518'de...", "Tarihte...", "Bir gün..." gibi ansiklopedi girişi yapma VE olayı özetleme! İzleyicinin beynine cevabı son 5 saniyeye kadar saklanacak bir GİZEM, TUHAF DETAY veya TERS HÜKÜM at (kafanda 3 aday kur, yabancı birini 0.5 saniyede durduracak en çarpıcı olanı seç):
   - Gizli Detay: "Fatih'in o gece verdiği tuhaf emir olmasaydı İstanbul düşmeyecekti."
   - Ters Hüküm: "Herkes bu savaşı kılıçla kazandı sanıyor, gerçek tamamen farklı."
   - Şok Sahne: "Savaş sabahı komutan ordusuna kendi gemilerini yakma emri verdi."
   - Kıyas ve Gerilim: "Yüz bin kişiye karşı tek bir garip plan bütün tarihi çevirdi."
2. "AI YAZMIŞ" İŞARETLERİ YASAK: ASLA uzun tire (—), "delilik mi deha mı", "tarihin akışını değiştirdi", "X ile Y arasındaki fark", "kimsenin hesaba katmadığı tek bir detay vardı" gibi yapay AI klişeleri kullanma! Belirsiz sıfatlar ("büyük risk", "çok zor") yerine SOMUT SAYI/DETAY yaz ("13 gün susuz çöl", "2 saatte biten savaş").
3. Cümle 4 (MİCRO-HOOK VE GİZLİ MEKANİZMA): Klişe kullanmadan, somut bir ayrıntı veya gizli mekanizmayla gerilimi zirveye taşı, büyük cevabı Cümle 6'ya kadar sakla!
4. Cümle 6 (22. SANİYEDE BÜYÜK TERS KÖŞE / CEVAP!): 1. cümlede açtığın merak düğümünü TAM BURADA patlat! İzleyici "oha gerçekten mi" desin.
5. Cümle 7 (KUTUPLAŞTIRICI TARTIŞMA + GERÇEK KESİNTİSİZ LOOP!): ASLA ucuz dilencilik ("1 için X, 2 için Y, sadece rakamı yorumlara yaz!" veya "A mı, B mi?") yapma! İzleyiciyi ikiye bölen, yorumda taraf savunmaya iten keskin bir tarihsel yargı veya ahlaki ikilem sor VE son yan cümlesi dilbilgisi açısından DOĞRUDAN Cümle 1'e bağlanacak şekilde bitir (Örn: "Sence bu haklı bir zorunluluk muydu yoksa saf ihanet mi? Yorumda savun, çünkü..." -> ardından Cümle 1 kesintisiz devam eder!).
6. HIZ VE DİL (GERÇEK 25-32 SN HEDEFİ, ZORUNLU): Her cümle AŞIRI KISA ve VURUCU olsun (**6-8 kelime**, TAM OLARAK 7 cümle = toplam ~45-54 kelime = **25-32 saniye**, ASLA 35 saniyeyi geçme!). Her cümle ayrı bir sahne açar. Cümleler içinde ASLA "MÖ" veya "MS" kısaltması yazma, mutlaka "Milattan Önce" / "Milattan Sonra" diye açık yaz! Türkçe yazım hatası ASLA yapma.
7. TUTARLILIK VE KAPAK-BAŞLIK KURALI: Ekranda görünen metinler (hookStamp, diagramTitle, optionATitle, optionBTitle) ilgili cümledeki anlamla %100 tutarlı olsun; optionATitle ve optionBTitle, Cümle 7'deki iki kutuplu görüşü net yansıtsın; hookStamp, youtubeTitle'ı tekrar etmesin.
Konu: "${topic}"

SADECE geçerli bir JSON döndür (markdown kod bloğu olmadan). Tam olarak şu alanları doldur (Türkçe, akıcı, vurucu, tarihsel olarak doğru, sıfır yazım hatası):
{
  "year": "Olayın yılı (ekran rozeti için kısa, örn. MÖ 333 veya 1517)",
  "shortTitle": "Kısa büyük harf başlık (maks 24 karakter)",
  "hookStamp": "2-3 kelimelik büyük harf damga (örn. GİZLİ EMİR)",
  "aiImagePrompts": [
    "Ultra-dramatic 9:16 historical cinematic scene in English illustrating Sentence 1 opening hook (e.g. 'Ottoman sultan standing on misty night hilltop overlooking burning wooden ships carried over hills toward Constantinople walls, glowing torches, dramatic storm clouds')",
    "Ultra-dramatic 9:16 historical cinematic scene in English illustrating Sentence 4/6 climax twist (e.g. 'Close-up cinematic shot of ancient war map and glowing iron chain across dark harbor water under fiery crimson sky, soldiers marching in shadows')"
  ],
  "hookSvg": "0.00 saniyede Cümle 1'de sorulan açılış sorusunu görsel olarak canlandıran, SADECE <g>, <path>, <rect>, <circle>, <ellipse>, <polygon>, <line> etiketlerinden oluşan çarpıcı 2D vektör SVG sahnesi (0..700 x 0..420 koordinat aralığında, renk paleti: #2A1D12, #5A4530, #9E825E, #D4A843, #A62C22, #2E596E, #FAF6EE; <svg>, <text>, <script> kullanma!)",
  "location": "Şehir veya bölge adı (büyük harf)",
  "mapCoords": { "lat": 45.2, "lon": 6.8, "zoom": 4.5 },
  "wikimediaQueries": [
    "Wikimedia Commons'ta 1. kare (açılış sahnesi) için 3-5 kelimelik İngilizce kamu malı tablo araması",
    "Wikimedia Commons'ta 2. kare (ana lider portresi) için 3-5 kelimelik İngilizce kamu malı tablo araması",
    "Wikimedia Commons'ta 4. kare (savaş/taktik/olay gravürü) için 3-5 kelimelik İngilizce kamu malı tablo araması",
    "Wikimedia Commons'ta 6. kare (doruk anı/karar tablosu) için 3-5 kelimelik İngilizce kamu malı tablo araması"
  ],
  "timelineEvent": "Kısa zaman çizelgesi başlığı (büyük harf, maks 26 krk)",
  "characterName": "Ana tarihi karakter adı (büyük harf)",
  "characterArchetype": "SADECE şu 10 karakterden konuya tam uyanı seç (video boyunca bu karakter SABİT kalır): ottoman_young | ottoman_elder | roman_general | mongol_khan | medieval_king | knight_commander | renaissance_genius | modern_officer | modern_scientist | plague_doctor",
  "rivalName": "Rakip lider veya güç adı (büyük harf, maks 20 krk)",
  "rivalArchetype": "Yukarıdaki 10 karakterden ana karakterden FARKLI ve rakibe tam uyanı seç (video boyunca SABİT kalır)",
  "weather": "embers veya snow veya dust",
  "musicMood": "SADECE şu 4 atmosferden konuya EN UYGUN TEK BİRİNİ seç (video boyunca yalnızca bu tek fon müziği çalar): epic (savaş, fetih, imparatorluk, büyük zafer) | tension (kriz, ikilem, geri sayım, casusluk, deha, şifre) | dark (veba, gizem, felaket, karanlık sır, ihanet) | emotional (insani trajedi, ateşkes, fedakârlık, dokunaklı hikâye)",
  "decreeQuote": "Cümle 4'te anlatılan emir/ferman/belgenin BİREBİR aynı anlamdaki ve aynı olumlu/olumsuz kutuptaki kısa özeti (maks 28 karakter, Cümle 4 ile ASLA çelişme!)",
  "diagramTitle": "Teknik kesit başlığı (büyük harf, maks 20 karakter)",
  "diagramSvg": "Cümle 4'te anlatılan ana nesneyi/mekanizmayı/planı sıfırdan çizen, SADECE <g>, <path>, <rect>, <circle>, <ellipse>, <polygon>, <line> etiketlerinden oluşan temiz 2D vektör SVG içeriği (0..700 x 0..420 koordinat aralığında, renk paleti: #2A1D12, #5A4530, #9E825E, #D4A843, #A62C22, #2E596E, #FAF6EE; <svg>, <text>, <script> kullanma; ev çizme, sadece bu konuya özgü görsel çiz!)",
  "diagramLabels": ["etiket 1 (2-3 kelime)", "etiket 2 (2-3 kelime)", "etiket 3 (2-3 kelime)"],
  "compareTitle": "Kısa karşılaştırma sorusu?",
  "compareLeftLabel": "SOL TARAF (büyük harf, maks 16 krk)",
  "compareLeftVal": "Net sayı (örn. 9.000)",
  "compareRightLabel": "SAĞ TARAF (büyük harf, maks 16 krk)",
  "compareRightVal": "Net sayı (örn. 100.000)",
  "crisisBanner": "Gece/kriz başlığı (büyük harf, maks 18 karakter)",
  "riskCards": ["1. KISA RİSK", "2. KISA RİSK", "3. KISA RİSK"],
  "scaleLeft": "SOL SEÇENEK (1-2 kelime)",
  "scaleRight": "SAĞ SEÇENEK (1-2 kelime)",
  "decisionVariant": "SADECE şu 4 varyasyondan konuya en uygun olanı seç (sürekli scale seçme!): crossroads | chess | hourglass | scale",
  "revealStamp": "Sonuç damgası (büyük harf + ✓)",
  "optionATitle": "1. GÖRÜŞ (büyük harf, maks 20 krk)",
  "optionASub": "Kısa savunma (maks 28 krk)",
  "optionBTitle": "2. GÖRÜŞ (büyük harf, maks 20 krk)",
  "optionBSub": "Kısa savunma (maks 28 krk)",
  "highlightWords": ["altın vurgulanacak 6-8 anahtar kelime (küçük harf)"],
  "youtubeTitle": "Kısa ve vurucu Türkçe YouTube başlığı: ÜNLÜ LİDER veya GİZEM EN BAŞTA olsun, ters köşeyi ASLA bozma, toplam maks 52 karakter, sonuna KESİNLİKLE #shorts EKLEME (hookStamp'ı tekrar etme!)",
  "youtubeTags": ["konuya özel 10-12 adet Türkçe YouTube SEO etiketi", "tarih", "tarih shorts", "belgesel", "animasyon", "tarihexe"],
  "socialCaption": "1 cümlelik merak uyandıran özet + yorumda tartışma başlatan kutuplaştırıcı tek soru + konuya özel 7-9 hashtag (#tarih #tarihexe #senneyapardın dahil)",
  "sentences": [
    "Cümle 1 (0.00s Open Loop Hook): Sonucu söylemeden izleyiciyi 0.5 saniyede durduran gizli detay, tuhaf emir veya ters hüküm (6-8 kelime)",
    "Cümle 2 (İmkânsız Engel): Başroldeki ünlü liderin önündeki kesin ölüm veya yenilgi durumu, somut sayıyla (6-8 kelime)",
    "Cümle 3 (Taktik Harita): Herkesin beklediğinin tam tersi yapılan cesur hamle (6-8 kelime)",
    "Cümle 4 (Micro-Hook / Gizli Mekanizma): Klişe kullanmadan gerilimi tırmandıran somut teknik/taktik detay, büyük cevabı hâlâ sakla (6-8 kelime)",
    "Cümle 5 (Canlı Veri): İki taraf arasındaki çarpıcı sayısal güç uçurumu (6-8 kelime)",
    "Cümle 6 (22. Saniye Plot Twist / Büyük Cevap): 1. cümledeki merak düğümünü patlatan şok edici gerçek sonuç (6-8 kelime)",
    "Cümle 7 (Kutuplaştırıcı Yargı + Gerçek Loop Köprüsü): İzleyiciyi ikiye bölen ahlaki/tarihsel ikilem + Cümle 1'e dilbilgisiyle doğrudan bağlanan son yan cümle (örn. 'Sence bu haklı mıydı yoksa ihanet mi? Yorumda savun, çünkü...', 6-9 kelime)"
  ]
}`;

  const textModels = ['gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-3.1-flash-lite-preview'];
  for (let round = 1; round <= 3; round++) {
    for (const m of textModels) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            signal: AbortSignal.timeout(45000),
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' }
            })
          });
          const data = await res.json();
          const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.sentences) && parsed.sentences.length >= 5) return parsed;
          }
          if (res.status === 503 || res.status === 429) {
            console.log(`[Script] ${m} meşgul (${res.status}), 5s bekleniyor...`);
            await new Promise(r => setTimeout(r, 5000));
            continue;
          }
          console.log(`[Script] ${m} geçersiz yanıt (${res.status}), sıradaki modele geçiliyor...`);
          break;
        } catch (e) {
          console.log(`[Script] ${m} zaman aşımı/ağ hatası (deneme ${attempt}): ${e.message}`);
          if (attempt < 2) await new Promise(r => setTimeout(r, 2500));
        }
      }
    }
    if (round < 3) {
      const waitMs = round * 20000;
      console.log(`[Script] Tüm modeller geçici 503/429 verdi (tur ${round}/3) — ${waitMs / 1000}s sonra tekrar deneniyor...`);
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
  throw new Error('Gemini senaryo üretilemedi (tüm metin modelleri meşgul)');
}

// Hardware-exact Acoustic Pause Alignment using FFmpeg silencedetect (0.001s precision, zero API calls!)
function detectSilenceGaps(wavPath, noiseDb = -32, minDur = 0.14) {
  const res = spawnSync('ffmpeg', ['-i', wavPath, '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-'], { encoding: 'utf8' });
  const stderr = res.stderr || '';
  const gaps = [];
  let curStart = null;
  for (const line of stderr.split(/\r?\n/)) {
    const ms = line.match(/silence_start:\s*([0-9.]+)/);
    if (ms) { curStart = parseFloat(ms[1]); continue; }
    const me = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (me && curStart !== null) {
      gaps.push({ start: curStart, end: parseFloat(me[1]), dur: parseFloat(me[2]) });
      curStart = null;
    }
  }
  return gaps;
}

function alignByAcousticPauses(voFullPath, sentences, totalDuration) {
  const N = sentences.length;
  const need = N - 1;
  // Detect inter-sentence pauses (try strict threshold first, then slightly softer)
  let allGaps = detectSilenceGaps(voFullPath, -32, 0.15);
  let innerGaps = allGaps.filter(g => g.start > 0.6 && g.end < totalDuration - 0.15);
  if (innerGaps.length < need) {
    allGaps = detectSilenceGaps(voFullPath, -29, 0.11);
    innerGaps = allGaps.filter(g => g.start > 0.6 && g.end < totalDuration - 0.15);
  }
  if (innerGaps.length < need) return null;

  // Tail speech end (excluding the final apad silence for tight seamless loop)
  const tailGap = allGaps.find(g => g.end >= totalDuration - 0.15 && g.start > totalDuration - 1.0);
  const finalSpeechEnd = tailGap ? tailGap.start : Math.max(1, totalDuration - 0.16);

  let chosen = innerGaps;
  if (innerGaps.length > need) {
    // Dynamic Programming: select the exact N-1 real silence pauses closest to cumulative text weights (favoring longer sentence pauses)
    const weights = sentences.map(s => Math.max(12, s.length) + 10);
    const totalW = weights.reduce((a, b) => a + b, 0);
    const targetTimes = [];
    let acc = 0;
    for (let i = 0; i < need; i++) {
      acc += weights[i];
      targetTimes.push((acc / totalW) * finalSpeechEnd);
    }
    const M = innerGaps.length;
    const INF = 1e9;
    const dp = Array.from({ length: need }, () => new Array(M).fill(INF));
    const prev = Array.from({ length: need }, () => new Array(M).fill(-1));
    for (let j = 0; j < M; j++) {
      const mid = (innerGaps[j].start + innerGaps[j].end) / 2;
      const bonus = Math.min(0.6, innerGaps[j].dur * 1.4);
      dp[0][j] = Math.abs(mid - targetTimes[0]) - bonus;
    }
    for (let i = 1; i < need; i++) {
      for (let j = i; j < M; j++) {
        const mid = (innerGaps[j].start + innerGaps[j].end) / 2;
        const bonus = Math.min(0.6, innerGaps[j].dur * 1.4);
        const cost = Math.abs(mid - targetTimes[i]) - bonus;
        for (let k = i - 1; k < j; k++) {
          if (dp[i - 1][k] + cost < dp[i][j]) {
            dp[i][j] = dp[i - 1][k] + cost;
            prev[i][j] = k;
          }
        }
      }
    }
    let bestJ = need - 1;
    for (let j = need; j < M; j++) if (dp[need - 1][j] < dp[need - 1][bestJ]) bestJ = j;
    const idxs = new Array(need);
    for (let i = need - 1; i >= 0; i--) { idxs[i] = bestJ; bestJ = prev[i][bestJ]; }
    chosen = idxs.map(idx => innerGaps[idx]);
  }

  const timeline = [];
  for (let i = 0; i < N; i++) {
    const start = i === 0 ? 0 : chosen[i - 1].end;
    const speechEnd = i === N - 1 ? finalSpeechEnd : chosen[i].start;
    const segEnd = i === N - 1 ? totalDuration : chosen[i].end;
    timeline.push({
      sceneIndex: i,
      text: sentences[i],
      words: sentences[i].split(/\s+/),
      start,
      duration: Math.max(0.4, segEnd - start),
      speechDur: Math.max(0.35, speechEnd - start)
    });
  }
  console.log(`✅ [Sync] FFmpeg Akustik Sessizlik Kilidi başarılı! (${innerGaps.length} boşluktan ${need} cümle sınırı 0.001s hassasiyetle kilitlendi)`);
  return timeline;
}

// Multimodal Audio Forced Alignment via Gemini (backup if acoustic pauses are merged)
async function alignAudioWithGemini(voFullPath, sentences, totalDuration) {
  // Primary: Hardware-exact FFmpeg acoustic silence alignment (zero drift!)
  const acoustic = alignByAcousticPauses(voFullPath, sentences, totalDuration);
  if (acoustic) return acoustic;

  const apiKey = process.env.GEMINI_API_KEY;
  const alignMp3 = path.join(TMP_DIR, 'align_16k.mp3');
  runFFmpeg(['-i', voFullPath, '-ac', '1', '-ar', '16000', '-b:a', '48k', alignMp3]);
  const audioB64 = fs.readFileSync(alignMp3).toString('base64');

  const numbered = sentences.map((s, i) => `${i}: "${s}"`).join('\n');
  const prompt = `Bu Türkçe ses kaydının toplam süresi ${totalDuration.toFixed(2)} saniyedir.
Ses kaydını dikkatlice dinle ve aşağıdaki ${sentences.length} cümlenin her birinin kayıtta TAM OLARAK hangi saniyede başlayıp hangi saniyede bittiğini 0.05 saniye hassasiyetle tespit et.

Cümleler:
${numbered}

SADECE şu formatta geçerli bir JSON dizisi döndür (tam olarak ${sentences.length} eleman, artan sırada, ondalık saniye cinsinden):
[{"index":0,"start":0.00,"end":4.85},{"index":1,"start":4.95,"end":10.20}, ...]`;

  const alignModels = ['gemini-3-flash-preview', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-3.1-flash-lite-preview'];
  for (const m of alignModels) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{
            parts: [
              { inlineData: { mimeType: 'audio/mp3', data: audioB64 } },
              { text: prompt }
            ]
          }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length === sentences.length) {
        const timeline = [];
        for (let i = 0; i < sentences.length; i++) {
          const item = parsed[i];
          const prevEnd = i === 0 ? 0 : timeline[i - 1].start + timeline[i - 1].duration;
          const start = i === 0 ? 0 : Math.max(prevEnd, Math.min(totalDuration - 0.5, Number(item.start) || prevEnd));
          let speechEnd = Math.max(start + 0.6, Math.min(totalDuration, Number(item.end) || (start + 3)));
          const nextStart = i < sentences.length - 1 ? Math.max(speechEnd, Number(parsed[i + 1]?.start) || speechEnd) : totalDuration;
          const segEnd = i === sentences.length - 1 ? totalDuration : Math.min(totalDuration, nextStart);
          timeline.push({
            sceneIndex: i,
            text: sentences[i],
            words: sentences[i].split(/\s+/),
            start,
            duration: Math.max(0.5, segEnd - start),
            speechDur: Math.max(0.4, speechEnd - start)
          });
        }
        console.log(`✅ [Sync] Gemini Audio Forced Alignment başarılı (${m}) — ${sentences.length} cümle birebir sese oturtuldu!`);
        return timeline;
      }
    } catch (e) {
      console.log(`[Sync] ${m} hizalama hatası, sıradakine geçiliyor:`, e.message);
    }
  }

  // Pause-aware proportional fallback (accounts for real inter-sentence breath pauses + exact 0.25s tail pad)
  console.log('[Sync] Uyarı: Duraklama ağırlıklı orantılı yedek zamanlama kullanılıyor.');
  const speechTotal = Math.max(2, totalDuration - 0.25);
  const weights = sentences.map(s => Math.max(12, s.length) + 10);
  const totalW = weights.reduce((a, b) => a + b, 0);
  const timeline = [];
  let cursor = 0;
  sentences.forEach((text, i) => {
    const dur = (weights[i] / totalW) * speechTotal + (i === sentences.length - 1 ? 0.25 : 0);
    timeline.push({ sceneIndex: i, text, words: text.split(/\s+/), start: cursor, duration: dur, speechDur: Math.max(0.4, dur - 0.25) });
    cursor += dur;
  });
  return timeline;
}

// 2. STRICT SINGLE-VOICE ENGINE:
// Priority 1: Google Cloud TTS (Chirp 3 HD Sadaltager — 1M chars/mo FREE, no 10/day limit!) if GOOGLE_CLOUD_TTS_KEY is set.
// Priority 2: Google AI Studio Gemini TTS (Sadaltager) in a SINGLE API request for the ENTIRE video (20 videos/day free!).
// Priority 3: Uniform Neural fallback (never mixes two voices in one video!).
async function synthesizeFullVideoAudio(sentences) {
  const cloudKey = process.env.GOOGLE_CLOUD_TTS_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  const voFull = path.join(TMP_DIR, 'vo_full.wav');

  // --- PRIORITY 1: Google Cloud TTS (Chirp 3 HD — per-sentence exact sync, 1M chars/mo free!) ---
  if (cloudKey) {
    console.log(`[TTS] Google Cloud Chirp 3 HD (${VOICE_CFG.voiceName}) kullanılıyor...`);
    const wavs = [];
    const timeline = [];
    let cursor = 0;
    let cloudOk = true;

    for (let i = 0; i < sentences.length; i++) {
      const text = sentences[i];
      const pause = i === sentences.length - 1 ? 0.75 : 0.22;
      const res = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${cloudKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode: 'tr-TR', name: `tr-TR-Chirp3-HD-${VOICE_CFG.voiceName}` },
          audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate: VOICE_CFG.tempo || 1.10 }
        })
      });
      const data = await res.json();
      if (!data.audioContent) {
        console.log('[TTS] Google Cloud TTS hatası:', JSON.stringify(data).slice(0, 200));
        cloudOk = false;
        break;
      }
      const rawWav = path.join(TMP_DIR, `c${i}_raw.wav`);
      const wav = path.join(TMP_DIR, `s${i}.wav`);
      fs.writeFileSync(rawWav, Buffer.from(data.audioContent, 'base64'));
      runFFmpeg([
        '-i', rawWav,
        '-af', `silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,apad=pad_dur=${pause}`,
        '-ar', '48000', '-ac', '2', wav
      ]);
      const dur = getDuration(wav);
      timeline.push({ sceneIndex: i, text, words: text.split(/\s+/), start: cursor, duration: dur, speechDur: Math.max(0.4, dur - pause) });
      wavs.push(wav);
      cursor += dur;
    }

    if (cloudOk && wavs.length === sentences.length) {
      const voList = path.join(TMP_DIR, 'vo.txt');
      fs.writeFileSync(voList, wavs.map(w => `file '${w.replace(/\\/g, '/')}'`).join('\n'), 'utf8');
      runFFmpeg(['-f', 'concat', '-safe', '0', '-i', voList, '-c', 'copy', voFull]);
      return { voFull, timeline, totalDuration: cursor, usedEngine: `Google Cloud Chirp 3 HD (${VOICE_CFG.voiceName})` };
    }
  }

  // --- PRIORITY 1.5: Exact Per-Sentence Google Gemini TTS (--exact-sync = 0.00s drift, 100% single voice!) ---
  if (EXACT_SYNC && geminiKey) {
    console.log(`[TTS] Exact-Sync modu: ${sentences.length} cümle ayrı ayrı %100 ${VOICE_CFG.voiceName} ile üretiliyor...`);
    const wavs = [];
    const timeline = [];
    let cursor = 0;
    let allOk = true;
    const models = VOICE_CFG.models || ['gemini-2.5-flash-preview-tts', 'gemini-3.1-flash-tts-preview'];

    for (let i = 0; i < sentences.length; i++) {
      const text = sentences[i];
      const pause = i === sentences.length - 1 ? 0.75 : 0.22;
      const wav = path.join(TMP_DIR, `ex_${i}.wav`);
      let gotWav = fs.existsSync(wav) && fs.statSync(wav).size > 8000;

      if (!gotWav) {
        for (const model of models) {
          for (let attempt = 1; attempt <= 4; attempt++) {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
              body: JSON.stringify({
                contents: [{ parts: [{ text: `${VOICE_CFG.stylePrompt}\n"${text}"` }] }],
                generationConfig: {
                  responseModalities: ['AUDIO'],
                  speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE_CFG.voiceName } } }
                }
              })
            });
            const data = await res.json();
            if (res.status === 429) {
              const m = JSON.stringify(data).match(/"retryDelay"\s*:\s*"(\d+)s"/);
              const waitSec = m ? parseInt(m[1], 10) : 25;
              if (waitSec > 120) break;
              console.log(`[TTS] ${model} RPM limiti (cümle ${i + 1}/${sentences.length}), ${waitSec + 3}s bekleniyor...`);
              await new Promise(r => setTimeout(r, (waitSec + 3) * 1000));
              continue;
            }
            const inlineData = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
            if (inlineData?.data) {
              const pcm = path.join(TMP_DIR, `ex_${i}.pcm`);
              const rawWav = path.join(TMP_DIR, `ex_${i}_raw.wav`);
              fs.writeFileSync(pcm, Buffer.from(inlineData.data, 'base64'));
              runFFmpeg(['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', pcm, rawWav]);
              runFFmpeg([
                '-i', rawWav,
                '-af', `silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,atempo=${VOICE_CFG.tempo || 1.10},apad=pad_dur=${pause}`,
                '-ar', '48000', '-ac', '2', wav
              ]);
              gotWav = true;
              console.log(`✅ [TTS] Cümle ${i + 1}/${sentences.length} (${model} / ${VOICE_CFG.voiceName})`);
              await new Promise(r => setTimeout(r, 1400));
              break;
            }
            break;
          }
          if (gotWav) break;
        }
      } else {
        console.log(`[TTS] Cache cümle ${i + 1}/${sentences.length}`);
      }

      if (!gotWav) { allOk = false; break; }
      const dur = getDuration(wav);
      timeline.push({ sceneIndex: i, text, words: text.split(/\s+/), start: cursor, duration: dur, speechDur: Math.max(0.4, dur - pause) });
      wavs.push(wav);
      cursor += dur;
    }

    if (allOk && wavs.length === sentences.length) {
      const voList = path.join(TMP_DIR, 'vo.txt');
      fs.writeFileSync(voList, wavs.map(w => `file '${w.replace(/\\/g, '/')}'`).join('\n'), 'utf8');
      runFFmpeg(['-f', 'concat', '-safe', '0', '-i', voList, '-c', 'copy', voFull]);
      return { voFull, timeline, totalDuration: cursor, usedEngine: `Google Gemini TTS Exact-Sync (${VOICE_CFG.voiceName})` };
    }
    console.log('[TTS] Exact-Sync kotası yetmedi — Tek Ses Garantisi ile devam ediliyor...');
  }

  // --- PRIORITY 2: AI Studio Gemini TTS — SINGLE REQUEST for ALL sentences (10x quota efficiency: 20 videos/day!) ---
  if (geminiKey) {
    // Separate sentences with blank lines so Sadaltager leaves crisp, unambiguous inter-sentence pauses for 0.001s acoustic sync
    const fullScript = sentences.join('\n\n');
    const models = VOICE_CFG.models || ['gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];
    for (const model of models) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
            signal: AbortSignal.timeout(90000),
            body: JSON.stringify({
              contents: [{ parts: [{ text: `${VOICE_CFG.stylePrompt}\n"${fullScript}"` }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE_CFG.voiceName } } }
              }
            })
          });
          const data = await res.json();
          if (res.status === 429) {
            const m = JSON.stringify(data).match(/"retryDelay"\s*:\s*"(\d+)s"/);
            const waitSec = m ? parseInt(m[1], 10) : 25;
            if (waitSec > 120) break;
            console.log(`[TTS] ${model} RPM limiti, ${waitSec + 3}s bekleniyor...`);
            await new Promise(r => setTimeout(r, (waitSec + 3) * 1000));
            continue;
          }
          const inlineData = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (inlineData?.data) {
            const pcm = path.join(TMP_DIR, 'full_single.pcm');
            const rawWav = path.join(TMP_DIR, 'full_single_raw.wav');
            fs.writeFileSync(pcm, Buffer.from(inlineData.data, 'base64'));
            runFFmpeg(['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', pcm, rawWav]);
            runFFmpeg([
              '-i', rawWav,
              '-af', `silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,atempo=${VOICE_CFG.tempo || 1.12},apad=pad_dur=0.16`,
              '-ar', '48000', '-ac', '2', voFull
            ]);
            const totalDuration = getDuration(voFull);
            console.log(`✅ [TTS] Tüm video TEK 1 istekte üretildi! (${model} / ${VOICE_CFG.voiceName}, ${totalDuration.toFixed(1)}s)`);
            const timeline = await alignAudioWithGemini(voFull, sentences, totalDuration);
            return { voFull, timeline, totalDuration, usedEngine: `Google Gemini TTS 1-İstek + AudioSync (${VOICE_CFG.voiceName})` };
          }
          break;
        } catch (e) {
          console.log(`[TTS] ${model} ağ/zaman aşımı hatası (deneme ${attempt}): ${e.message}`);
          if (attempt < 3) await new Promise(r => setTimeout(r, 3000));
        }
      }
    }
    console.log('[TTS] AI Studio günlük kotası dolu — Tek Ses Garantisi ile tüm video nöral tek sesle üretiliyor...');
  }

  // --- PRIORITY 3: Uniform Single-Voice Neural Fallback ---
  const tts = new MsEdgeTTS();
  await tts.setMetadata('tr-TR-AhmetNeural', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
  const wavs = [];
  const timeline = [];
  let cursor = 0;
  for (let i = 0; i < sentences.length; i++) {
    const text = sentences[i];
    const pause = i === sentences.length - 1 ? 0.75 : 0.22;
    const segDir = path.join(TMP_DIR, `fb_${i}`);
    fs.mkdirSync(segDir, { recursive: true });
    await tts.toFile(segDir, text, { rate: '+12%', pitch: '-2Hz' });
    const wav = path.join(TMP_DIR, `s${i}.wav`);
    runFFmpeg([
      '-i', path.join(segDir, 'audio.mp3'),
      '-af', `silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_silence=0.02:start_threshold=-42dB,areverse,apad=pad_dur=${pause}`,
      '-ar', '48000', '-ac', '2', wav
    ]);
    const dur = getDuration(wav);
    timeline.push({ sceneIndex: i, text, words: text.split(/\s+/), start: cursor, duration: dur, speechDur: Math.max(0.4, dur - pause) });
    wavs.push(wav);
    cursor += dur;
  }
  const voList = path.join(TMP_DIR, 'vo.txt');
  fs.writeFileSync(voList, wavs.map(w => `file '${w.replace(/\\/g, '/')}'`).join('\n'), 'utf8');
  runFFmpeg(['-f', 'concat', '-safe', '0', '-i', voList, '-c', 'copy', voFull]);
  return { voFull, timeline, totalDuration: cursor, usedEngine: 'Nöral Tek Ses (tr-TR-AhmetNeural)' };
}

async function main() {
  console.log(`[1/4] Senaryo üretiliyor: ${TOPIC}`);
  const ep = SCRIPT_FILE
    ? JSON.parse(fs.readFileSync(SCRIPT_FILE, 'utf8'))
    : await generateScriptJSON(TOPIC);

  // Sanitize bespoke vector SVGs (hookSvg & diagramSvg)
  function sanitizeSvg(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<\/?(svg|foreignObject|image|iframe|object|embed|style|text)[^>]*>/gi, '')
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .trim();
    return /<(path|rect|circle|ellipse|polygon|polyline|line|g)\b/i.test(cleaned) ? cleaned : '';
  }
  ep.hookSvg = sanitizeSvg(ep.hookSvg);
  ep.diagramSvg = sanitizeSvg(ep.diagramSvg);

  // Build real geographic cartographic map (d3-geo + world-atlas), generate 2 AI 9:16 cinematic keyframes (v14!), & fetch 4 Wikimedia paintings
  ep.realMapSvg = buildRealMapSvg(ep.mapCoords);
  const wikiQueries = Array.isArray(ep.wikimediaQueries) && ep.wikimediaQueries.length
    ? ep.wikimediaQueries
    : [ep.wikimediaQuery || TOPIC];
  const aiPrompts = Array.isArray(ep.aiImagePrompts) && ep.aiImagePrompts.length
    ? ep.aiImagePrompts
    : [
        `Dramatic 9:16 historical cinema scene of ${TOPIC}, epic dark atmosphere, volumetric torchlight, no text`,
        `Intense 9:16 historical battle climax of ${TOPIC}, glowing embers and shadows, dramatic oil painting realism, no text`
      ];
  const [aiImages, wikiImages] = await Promise.all([
    generateCinematicArts(aiPrompts, process.env.GEMINI_API_KEY, 2),
    fetchMultipleWikimediaArts(wikiQueries, 4)
  ]);
  ep.aiImages = aiImages;
  ep.historicalImages = wikiImages;
  ep.historicalImage = aiImages[0] || wikiImages[0] || null;
  console.log(`🏛️ [v14 Sinematik] AI 9:16 Kare: ${aiImages.filter(Boolean).length}/2 | Wikimedia Tablo: ${wikiImages.length}/4`);

  // Enforce decisionVariant diversity (prevent Gemini from defaulting to 'scale' on every video!)
  const nonScaleVariants = ['crossroads', 'chess', 'hourglass'];
  const validDecisionVariants = ['crossroads', 'chess', 'hourglass', 'scale'];
  let topicHash = 0;
  for (const ch of String(TOPIC || '')) topicHash = (topicHash * 31 + ch.charCodeAt(0)) >>> 0;
  if (!validDecisionVariants.includes(ep.decisionVariant) || ep.decisionVariant === 'scale') {
    ep.decisionVariant = nonScaleVariants[topicHash % nonScaleVariants.length];
  }
  console.log(`🎯 [Visuals] Karar: ${ep.decisionVariant} | Hook SVG: ${ep.hookSvg ? ep.hookSvg.length + ' krk' : 'Karakter yedek'} | Diyagram SVG: ${ep.diagramSvg ? ep.diagramSvg.length + ' krk' : 'Konu-özel yedek'}`);

  // Speech normalization: expand "MÖ" -> "Milattan Önce", "MS" -> "Milattan Sonra", "yy." -> "yüzyıl" (Unicode-safe for Turkish Ö!) without breaking the seamless loop
  const maxSentences = SCRIPT_FILE ? 13 : 7;
  const sentences = ep.sentences.slice(0, maxSentences).map(s =>
    String(s || '')
      .replace(/(^|[\s([{"'])M\.?\s*[Öö]\.?(?=\s|\d|[.,!?;:\])}"']|$)/g, '$1Milattan Önce')
      .replace(/(^|[\s([{"'])M\.?\s*S\.?(?=\s|\d|[.,!?;:\])}"']|$)/g, '$1Milattan Sonra')
      .replace(/(^|[\s([{"'])yy\.?(?=\s|[.,!?;:\])}"']|$)/gi, '$1yüzyıl')
      .replace(/\s+/g, ' ')
      .trim()
  );
  ep.sentences = sentences;

  console.log(`[2/4] Seslendirme üretiliyor (${sentences.length} cümle — 25-33s Altın Tempo + Tek Ses Garantisi)...`);
  const { voFull, timeline, totalDuration: cursor, usedEngine } = await synthesizeFullVideoAudio(sentences);

  const INTRO_DUR = 0; // ZERO intro — opens immediately at 0.00s with animated Hook Question stage!
  const fullDur = cursor;

  console.log(`[3/4] Ses miksajı yapılıyor (${fullDur.toFixed(1)}s — 0.00s introsuz animasyonlu hook + shake/impact SFX)...`);

  // Compute exact camera-shake impact timestamps matching universal-template.html (7-scene, 9-scene, or 13-scene mode)
  const shakeTimes = [];
  const shakeOffsets = sentences.length <= 7
    ? { 0: 0.38, 2: 1.15, 5: 0.45 }
    : sentences.length <= 9
    ? { 0: 0.38, 2: 1.15, 3: 1.45 }
    : { 0: 0.38, 3: 1.15, 4: 1.45, 11: 0.85 };
  for (const [idxStr, off] of Object.entries(shakeOffsets)) {
    const sc = timeline[Number(idxStr)];
    if (sc && sc.start + off < fullDur - 0.15) shakeTimes.push(sc.start + off);
  }

  // Build subtle cinema-grade SFX track (warm sub-bass thud on camera shakes + soft transition click, never overwhelming!)
  const cleanSfxParts = ['0'];
  for (const st of shakeTimes) {
    const t0 = st.toFixed(2), t1 = (st + 0.34).toFixed(2);
    // Warm sub-bass impact thud (92Hz -> 36Hz pitch drop with clean exponential decay)
    cleanSfxParts.push(`+ 0.24*sin(2*PI*(92-56*(t-${t0}))*(t-${t0}))*exp(-7.5*(t-${t0}))*between(t,${t0},${t1})`);
  }
  for (const item of timeline) {
    if (item.start < 0.85) continue; // skip overlap with intro
    const ts = item.start.toFixed(2), te = (item.start + 0.16).toFixed(2);
    // Soft organic low whoosh/click on scene cut (subtle, non-intrusive)
    cleanSfxParts.push(`+ 0.08*sin(2*PI*(180-90*(t-${ts}))*(t-${ts}))*exp(-24*(t-${ts}))*between(t,${ts},${te})`);
  }

  const sfxParts = [
    `(0.052*sin(2*PI*73.4*t) + 0.03*sin(2*PI*110*t))`,
    ...cleanSfxParts.slice(1)
  ];
  const bgPath = path.join(TMP_DIR, 'bg.wav');
  const musicDir = path.join(RENDER_DIR, 'music');
  const musicFiles = fs.existsSync(musicDir) ? fs.readdirSync(musicDir).filter(f => /\.(mp3|wav)$/i.test(f)) : [];
  const mixed = path.join(TMP_DIR, 'mixed.wav');

  // Topic-aware single-track mood selector (analyzes ep.musicMood + topic/script keywords)
  function pickMoodTrack(epObj, topicStr, files) {
    const valid = ['epic', 'tension', 'dark', 'emotional'];
    let mood = String(epObj.musicMood || '').toLowerCase().trim();
    if (!valid.includes(mood)) {
      const hay = `${topicStr} ${epObj.shortTitle || ''} ${(epObj.sentences || []).join(' ')}`.toLowerCase();
      if (/veba|salgın|lanet|gizem|ölüm|karanlık|cadı|zehir|suikast|ihanet/.test(hay)) mood = 'dark';
      else if (/noel|ateşkes|barış|aşk|trajedi|fedakâr|kayıp|mektup|anne|çocuk/.test(hay)) mood = 'emotional';
      else if (/şifre|enigma|nükleer|füze|kriz|turing|casus|ikilem|karar|saat|saniye|komplo/.test(hay)) mood = 'tension';
      else mood = 'epic';
    }
    const exact = files.find(f => f.toLowerCase().startsWith(mood + '.'));
    return { mood, file: exact || files[0] };
  }

  let selectedMusicMood = 'synth';
  let selectedMusicFile = null;

  if (musicFiles.length > 0) {
    const picked = pickMoodTrack(ep, TOPIC, musicFiles);
    selectedMusicMood = picked.mood;
    selectedMusicFile = picked.file;
    const chosenMusic = path.join(musicDir, picked.file);
    console.log(`🎵 [Music] Konu analizi -> "${picked.mood}" atmosferi seçildi (tek fon müziği): ${picked.file}`);
    runFFmpeg(['-f', 'lavfi', '-i', `aevalsrc='${cleanSfxParts.join(' ')}':s=48000:d=${fullDur.toFixed(3)}`, '-ac', '2', bgPath]);
    runFFmpeg([
      '-i', voFull, '-stream_loop', '-1', '-i', chosenMusic, '-i', bgPath,
      '-filter_complex', `[0:a]volume=1.0[vo];[1:a]atrim=0:${fullDur.toFixed(3)},highpass=f=60,lowpass=f=3200,afade=t=in:st=0:d=0.15,afade=t=out:st=${(fullDur-0.18).toFixed(2)}:d=0.18,volume=0.16[mus];[2:a]volume=0.50[sfx];[vo][mus][sfx]amix=inputs=3:normalize=0:duration=first:dropout_transition=0,alimiter=limit=0.95,loudnorm=I=-14:TP=-1.0:LRA=7[out]`,
      '-map', '[out]', '-ar', '48000', '-ac', '2', mixed
    ]);
  } else {
    runFFmpeg(['-f', 'lavfi', '-i', `aevalsrc='${sfxParts.join(' ')}':s=48000:d=${fullDur.toFixed(3)}`, '-af', `afade=t=in:st=0:d=0.06,afade=t=out:st=${(fullDur-0.4).toFixed(2)}:d=0.4`, '-ac', '2', bgPath]);
    runFFmpeg(['-i', voFull, '-i', bgPath, '-filter_complex', `[0:a]volume=1.0[vo];[1:a]volume=0.50[bg];[vo][bg]amix=inputs=2:normalize=0:duration=first:dropout_transition=0,alimiter=limit=0.95,loudnorm=I=-14:TP=-1.0:LRA=7[out]`, '-map', '[out]', '-ar', '48000', '-ac', '2', mixed]);
  }

  console.log(`[4/4] 2D Vektör video render alınıyor...`);
  const fps = 30;
  const totalFrames = Math.ceil(fullDur * fps);
  const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ['--no-sandbox', '--window-size=1080,1920'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
  await page.goto(TEMPLATE_URL, { waitUntil: 'load' });
  await page.evaluate((e) => { window.__EP__ = e; }, ep);

  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(fps),
    '-i', 'pipe:0', '-i', mixed,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', OUT_VIDEO
  ], { stdio: ['pipe', 'inherit', 'inherit'] });

  const ffDone = new Promise((res, rej) => ff.on('close', c => c === 0 ? res() : rej(new Error(`ffmpeg ${c}`))));

  for (let f = 0; f < totalFrames; f++) {
    const globalT = f / fps;
    if (globalT < INTRO_DUR) {
      await page.evaluate((it, idur) => {
        window.renderIntroFrame(null, it, idur);
      }, globalT, INTRO_DUR);
    } else {
      let sc = timeline[timeline.length - 1];
      for (const item of timeline) {
        if (globalT >= item.start && globalT < item.start + item.duration) { sc = item; break; }
      }
      const localT = Math.max(0, globalT - sc.start);
      await page.evaluate((si, lt, dur, words, sdur, gt, tdur) => {
        window.renderEpisodeFrame(null, si, lt, dur, words, sdur, gt, tdur);
      }, sc.sceneIndex, localT, sc.duration, sc.words, sc.speechDur, globalT, cursor);
    }

    const buf = await page.screenshot({ type: 'jpeg', quality: 95 });
    if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
  }

  ff.stdin.end();
  await ffDone;
  await browser.close();

  const metaOut = {
    topic: TOPIC,
    videoPath: OUT_VIDEO,
    duration: fullDur.toFixed(1),
    voiceEngine: usedEngine,
    shortTitle: ep.shortTitle,
    youtubeTitle: (ep.youtubeTitle || ep.shortTitle || '').replace(/\s*#shorts\b/gi, '').trim(),
    youtubeTags: Array.isArray(ep.youtubeTags) && ep.youtubeTags.length ? ep.youtubeTags : ['tarih', 'shorts', 'belgesel', 'animasyon', 'tarihexe'],
    socialCaption: ep.socialCaption
  };
  fs.writeFileSync(OUT_META, JSON.stringify(metaOut, null, 2), 'utf8');
  console.log(`DONE_JSON:${JSON.stringify(metaOut)}`);
}

main().catch(err => { console.error(err); process.exit(1); });
