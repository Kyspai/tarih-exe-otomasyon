import { geoMercator, geoPath, geoGraticule } from 'd3-geo';
import { feature } from 'topojson-client';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let cachedCountries = null;

function loadCountries() {
  if (cachedCountries) return cachedCountries;
  const atlasPath = path.join(__dirname, 'node_modules', 'world-atlas', 'countries-110m.json');
  const topo = JSON.parse(fs.readFileSync(atlasPath, 'utf8'));
  cachedCountries = feature(topo, topo.objects.countries);
  return cachedCountries;
}

// Generates a real geographic cartographic SVG centered on [lon, lat] using d3-geo + world-atlas (100% offline!)
export function buildRealMapSvg(mapCoords = {}) {
  try {
    const lat = Number.isFinite(Number(mapCoords?.lat)) ? Number(mapCoords.lat) : 41.0;
    const lon = Number.isFinite(Number(mapCoords?.lon)) ? Number(mapCoords.lon) : 29.0;
    const zoom = Math.max(2, Math.min(10, Number(mapCoords?.zoom) || 4.5));

    const width = 916;
    const height = 908;
    const projection = geoMercator()
      .center([lon, lat])
      .scale(zoom * 260)
      .translate([width / 2, height / 2]);

    const pathGen = geoPath(projection);
    const countries = loadCountries();
    const graticule = geoGraticule().step([5, 5])();
    const gratPath = pathGen(graticule) || '';

    let landPaths = '';
    for (const f of countries.features) {
      const d = pathGen(f);
      if (!d) continue;
      landPaths += `<path d="${d}" fill="#C9B48B" stroke="#5A4228" stroke-width="2.2" stroke-linejoin="round"/>`;
    }

    const pt = projection([lon, lat]) || [width / 2, height / 2];
    const px = pt[0].toFixed(1);
    const py = pt[1].toFixed(1);

    return `<g transform="translate(82, 326)">
      <rect x="0" y="0" width="${width}" height="${height}" fill="#1E3B4D"/>
      <path d="${gratPath}" fill="none" stroke="rgba(255,245,220,0.12)" stroke-width="1.4" stroke-dasharray="6 6"/>
      ${landPaths}
      <!-- Exact Real-World Coordinate Target Pin -->
      <circle cx="${px}" cy="${py}" r="42" fill="rgba(166,44,34,0.28)" stroke="#FFD95A" stroke-width="3"/>
      <circle cx="${px}" cy="${py}" r="14" fill="#A62C22" stroke="#FFFDF7" stroke-width="4"/>
    </g>`;
  } catch (e) {
    console.warn('⚠️ [Map] d3-geo harita oluşturulamadı, yedek harita kullanılacak:', e.message);
    return '';
  }
}

// Fetches up to 4 DISTINCT 100% Public Domain historical paintings/engravings from Wikimedia Commons (Hybrid Vox Documentary!)
export async function fetchMultipleWikimediaArts(queries = [], maxCount = 4) {
  const cleanQueries = (Array.isArray(queries) ? queries : [queries])
    .map(q => String(q || '').trim())
    .filter(q => q.length >= 3);
  if (cleanQueries.length === 0) return [];

  const usedTitles = new Set();
  const results = [];

  async function searchOne(q) {
    try {
      const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q + ' filetype:bitmap')}&gsrlimit=8&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1080&format=json&origin=*`;
      const res = await fetch(apiUrl, {
        headers: { 'User-Agent': 'tarih-exe-documentary/1.0 (https://kyspai.github.io/tarih-exe-site/)' },
        signal: AbortSignal.timeout(14000)
      });
      if (!res.ok) return null;
      const data = await res.json();
      const pages = Object.values(data?.query?.pages || {});
      const candidates = pages
        .map(p => ({ title: p.title || '', info: p.imageinfo?.[0] }))
        .filter(x => x.info && /^image\/(jpeg|png)$/i.test(x.info.mime || '') && (x.info.width || 0) >= 550 && (x.info.height || 0) >= 380)
        .filter(x => !/flag|coat_of_arms|logo|icon|symbol|diagram|blank_map|signature|stamp|coin/i.test(x.title))
        .filter(x => !usedTitles.has(x.title))
        .sort((a, b) => {
          const aPaint = /painting|battle|portrait|siege|crossing|engraving|fresco|miniature|sultan|emperor|war/i.test(a.title) ? 1 : 0;
          const bPaint = /painting|battle|portrait|siege|crossing|engraving|fresco|miniature|sultan|emperor|war/i.test(b.title) ? 1 : 0;
          return bPaint - aPaint;
        });

      for (const c of candidates.slice(0, 3)) {
        const imgUrl = c.info.thumburl || c.info.url;
        if (!imgUrl) continue;
        try {
          const imgRes = await fetch(imgUrl, {
            headers: { 'User-Agent': 'tarih-exe-documentary/1.0 (https://kyspai.github.io/tarih-exe-site/)' },
            signal: AbortSignal.timeout(14000)
          });
          if (!imgRes.ok) continue;
          const buf = Buffer.from(await imgRes.arrayBuffer());
          if (buf.length < 15000 || buf.length > 5 * 1024 * 1024) continue;
          usedTitles.add(c.title);
          const mime = c.info.mime || 'image/jpeg';
          console.log(`🖼️ [Wikimedia #${results.length + 1}] ${c.title} (${(buf.length / 1024).toFixed(0)} KB)`);
          return `data:${mime};base64,${buf.toString('base64')}`;
        } catch {}
      }
    } catch (e) {
      console.warn(`⚠️ [Wikimedia] Arama hatası (${q}):`, e.message);
    }
    return null;
  }

  for (const q of cleanQueries) {
    if (results.length >= maxCount) break;
    const uri = await searchOne(q);
    if (uri) results.push(uri);
  }
  return results;
}

// Legacy single-image wrapper
export async function fetchWikimediaArtDataUri(query) {
  const arr = await fetchMultipleWikimediaArts([query], 1);
  return arr[0] || null;
}
