import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import sharp from 'sharp';

export async function fitImage(bytes, ratio) {
  const [rw, rh] = ratio.split(':').map(Number);
  const metadata = await sharp(bytes).metadata();
  const unit = Math.max(1, Math.floor(Math.min(2048, Math.max(metadata.width, metadata.height)) / Math.max(rw,rh)));
  const width = rw * unit; const height = rh * unit;
  const adapted = Math.abs(metadata.width / metadata.height - rw / rh) > .01;
  let output;
  if (adapted) {
    // Preserve the entire product; use a soft extension instead of cropping it.
    const background = await sharp(bytes).resize(width, height, { fit:'cover' }).blur(35).png().toBuffer();
    const foreground = await sharp(bytes).resize(width, height, { fit:'inside' }).png().toBuffer();
    output = await sharp(background).composite([{ input: foreground, gravity:'centre' }]).png().toBuffer();
  } else output = await sharp(bytes).resize(width, height, { fit:'fill' }).png().toBuffer();
  return { bytes:output, mime:'image/png', ext:'png', width, height, adapted };
}

function isPublic(address) {
  if (isIP(address) === 6) return /^2[0-9a-f]{3}:/i.test(address);
  const [a, b] = address.split('.').map(Number);
  return isIP(address) === 4 && a !== 0 && a !== 10 && a !== 127 && a < 224 && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || b === 0)) && !(a === 100 && b >= 64 && b <= 127) && !(a === 198 && (b === 18 || b === 19));
}
export function imageType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mime: 'image/png', ext: 'png' };
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return { mime: 'image/gif', ext: 'gif' };
  return null;
}
export async function downloadImage(raw, redirects = 0) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || redirects > 4) throw new Error('图片地址不安全或重定向过多');
  // This exact trusted Dify storage host works with local VPN fake-IP DNS.
  // Never attach the app key, and validate every redirect through this function.
  if (url.hostname === 'upload.dify.ai') {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60000) });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('图片重定向缺少地址');
      return downloadImage(new URL(location, url).href, redirects + 1);
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`下载图片失败（${response.status}）`); }
    let length = 0; const chunks = [];
    for await (const chunk of response.body) { length += chunk.length; if (length > 30 * 1024 * 1024) throw new Error('生成图片超过 30 MB'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks); const type = imageType(bytes);
    if (!type) throw new Error('生成服务返回的内容不是有效图片');
    return { bytes, ...type };
  }
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(a => !isPublic(a.address))) throw new Error('禁止访问本机或内网图片地址');
  const pinned = addresses.find(a => a.family === 4) || addresses[0];
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: (_host, options, cb) => options.all ? cb(null, [pinned]) : cb(null, pinned.address, pinned.family), headers: { Accept: 'image/*' } }, res => {
      if ([301,302,303,307,308].includes(res.statusCode)) {
        res.resume();
        if (!res.headers.location) return reject(new Error('图片重定向缺少地址'));
        downloadImage(new URL(res.headers.location, url).href, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`下载图片失败（${res.statusCode}）`)); return; }
      const chunks = []; let length = 0;
      res.on('data', chunk => { length += chunk.length; if (length > 30 * 1024 * 1024) req.destroy(new Error('生成图片超过 30 MB')); else chunks.push(chunk); });
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(chunks); const type = imageType(bytes);
        if (!type) reject(new Error('生成服务返回的内容不是有效图片'));
        else resolve({ bytes, ...type });
      });
    });
    const timeout = setTimeout(() => req.destroy(new Error('下载图片超时')), 60000);
    req.on('close', () => clearTimeout(timeout));
    req.on('error', reject);
  });
}
