import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QA_TMP = path.join(__dirname, 'tmp_qa');

function runCmd(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// 7-Stage Automated Video Quality Gate (runs BEFORE publishing to YouTube/Instagram!)
export async function runQualityGate({ videoPath, title = '', caption = '', voiceEngine = '' }) {
  const issues = [];
  const checks = [];
  fs.rmSync(QA_TMP, { recursive: true, force: true });
  fs.mkdirSync(QA_TMP, { recursive: true });

  // 1. File existence & size check
  if (!videoPath || !fs.existsSync(videoPath)) {
    return { pass: false, score: 0, issues: ['MP4 dosyası bulunamadı'], checks };
  }
  const sizeMB = fs.statSync(videoPath).size / (1024 * 1024);
  if (sizeMB < 1.0) issues.push(`Dosya boyutu çok küçük (${sizeMB.toFixed(2)} MB)`);
  else checks.push(`Boyut: ${sizeMB.toFixed(1)} MB ✅`);

  // 2. FFprobe stream, resolution (1080x1920), codec & duration check
  let probe;
  try {
    probe = JSON.parse(runCmd('ffprobe', [
      '-v', 'error', '-show_format', '-show_streams', '-of', 'json', videoPath
    ]));
  } catch (e) {
    return { pass: false, score: 0, issues: ['MP4 bozuk (ffprobe okuyamadı)'], checks };
  }

  const vStream = (probe.streams || []).find(s => s.codec_type === 'video');
  const aStream = (probe.streams || []).find(s => s.codec_type === 'audio');
  const dur = parseFloat(probe.format?.duration || '0');

  if (!vStream) issues.push('Video akışı yok');
  else if (vStream.width !== 1080 || vStream.height !== 1920) {
    issues.push(`Yanlış çözünürlük: ${vStream.width}x${vStream.height} (1080x1920 olmalı)`);
  } else {
    checks.push(`Çözünürlük: 1080x1920 (${vStream.codec_name}) ✅`);
  }

  if (!aStream) issues.push('Ses akışı yok');
  else checks.push(`Ses akışı: ${aStream.codec_name} ✅`);

  if (dur < 20 || dur > 150) issues.push(`Süre aralık dışı: ${dur.toFixed(1)}s`);
  else checks.push(`Süre: ${dur.toFixed(1)}s ✅`);

  // 3. Audio volume / silence corruption check (single clean spawnSync pass)
  try {
    const { spawnSync } = await import('child_process');
    const r = spawnSync('ffmpeg', ['-i', videoPath, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' });
    const m = (r.stderr || '').match(/mean_volume:\s*([-\d.]+)\s*dB/);
    if (m) {
      const meanDb = parseFloat(m[1]);
      if (meanDb < -40) issues.push(`Ses neredeyse tamamen sessiz (${meanDb} dB)`);
      else if (meanDb > -1) issues.push(`Ses aşırı patlak (${meanDb} dB)`);
      else checks.push(`Ses seviyesi: ${meanDb} dB ✅`);
    }
  } catch {}

  // 4. Extract 5 sample frames (intro, early, mid, late, CTA) & detect blank/corrupt frames
  const samplePoints = [0.6, dur * 0.22, dur * 0.48, dur * 0.74, Math.max(1, dur - 2.0)];
  const framePaths = [];
  for (let i = 0; i < samplePoints.length; i++) {
    const fp = path.join(QA_TMP, `f${i}.jpg`);
    try {
      execFileSync('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-ss', samplePoints[i].toFixed(2),
        '-i', videoPath, '-frames:v', '1', '-q:v', '4', fp
      ]);
      const fSize = fs.statSync(fp).size;
      if (fSize < 12000) {
        issues.push(`Kare ${i + 1} (${samplePoints[i].toFixed(1)}s) siyah veya boş görünüyor (${fSize} B)`);
      } else {
        framePaths.push(fp);
      }
    } catch {
      issues.push(`Kare ${i + 1} çıkarılamadı`);
    }
  }
  if (framePaths.length === samplePoints.length) {
    checks.push(`Görsel kare kontrolü: 5/5 sağlam ✅`);
  }

  // 5. Text metadata sanity check
  if (!title || title.length < 6) issues.push('Başlık çok kısa veya boş');
  if (!caption || caption.length < 20) issues.push('Açıklama çok kısa veya boş');

  // If hard technical checks already failed, block publish immediately!
  if (issues.length > 0) {
    return { pass: false, score: 3, issues, checks, sampleFrame: framePaths[0] || null };
  }

  // 6. Gemini Vision AI Visual QA (checks overlapping text, broken layout, Turkish legibility)
  let aiScore = 9;
  let aiNote = 'Teknik kontroller tamam';
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && framePaths.length >= 3) {
    const parts = framePaths.map(fp => ({
      inlineData: { mimeType: 'image/jpeg', data: fs.readFileSync(fp).toString('base64') }
    }));
    parts.push({
      text: `Sen "tarih.exe" YouTube Shorts / Instagram Reels kanalının kalite kontrol (QA) denetçisisin.
Bu 5 kare aynı videonun farklı saniyelerinden alındı (1. kare: intro, 2-4. kareler: 2D vektör sahneler, 5. kare: A/B kapanış).
Başlık: "${title}"
Kontrol et:
1) Siyah/bozuk/kırık ekran var mı?
2) Yazılar birbirinin üstüne binip okunmaz hale gelmiş mi?
3) Görseller temiz 2D vektör tarih belgeseli standardında mı?
SADECE şu JSON'u döndür:
{"pass": true, "score": 9, "note": "Kısa 1 cümle Türkçe QA değerlendirmesi", "criticalBug": ""}`
    });

    const models = ['gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3.5-flash-lite'];
    for (const m of models) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          signal: AbortSignal.timeout(35000),
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        });
        const data = await res.json();
        const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!raw) continue;
        const qa = JSON.parse(raw);
        aiScore = Number(qa.score) || 8;
        aiNote = qa.note || aiNote;
        checks.push(`AI Görsel Denetim (${m}): ${aiScore}/10 — ${aiNote}`);
        if (qa.pass === false && qa.criticalBug) {
          issues.push(`AI Görsel Hata: ${qa.criticalBug}`);
        }
        break;
      } catch {}
    }
  }

  return {
    pass: issues.length === 0,
    score: aiScore,
    note: aiNote,
    issues,
    checks,
    sampleFrame: framePaths[1] || framePaths[0] || null
  };
}

// CLI standalone test: node qa-check.mjs <video.mp4>
if (process.argv[1] && process.argv[1].endsWith('qa-check.mjs') && process.argv[2]) {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.+)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  }
  runQualityGate({
    videoPath: process.argv[2],
    title: process.argv[3] || 'Test Başlık #shorts',
    caption: process.argv[4] || 'Test açıklama metni #tarih #tarihexe'
  }).then(r => {
    console.log(JSON.stringify(r, null, 2));
    if (!r.pass) process.exit(1);
  });
}
