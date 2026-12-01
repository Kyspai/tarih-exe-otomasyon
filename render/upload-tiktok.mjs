import fs from 'fs';
import path from 'path';

// Publishes vertical MP4 directly to TikTok (Public) via TikTok-approved Upload-Post API
export async function uploadToTikTok({ videoPath, caption }) {
  const apiKey = process.env.UPLOAD_POST_API_KEY;
  const profileUser = process.env.UPLOAD_POST_USER;

  if (!apiKey || !profileUser) {
    return { ok: false, reason: 'TikTok bağlantısı ayarlı değil (UPLOAD_POST_API_KEY / UPLOAD_POST_USER eksik)' };
  }

  const form = new FormData();
  form.append('user', profileUser);
  form.append('title', caption.slice(0, 2100));
  form.append('platform[]', 'tiktok');
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), path.basename(videoPath));

  const res = await fetch('https://api.upload-post.com/api/upload', {
    method: 'POST',
    headers: { 'Authorization': `Apikey ${apiKey}` },
    body: form
  });

  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { raw: text }; }

  if (!res.ok || data.success === false) {
    return { ok: false, reason: `Upload-Post TikTok hatası (${res.status}): ${text.slice(0, 220)}` };
  }

  const ttRes = data?.results?.tiktok || data;
  return { ok: true, id: ttRes?.publish_id || ttRes?.id || 'published', url: ttRes?.url || 'TikTok Yayında' };
}
