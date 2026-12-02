import { getSecret } from './secrets.mjs';

const BASE = 'https://api.dify.ai/v1';
export async function dify(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${await getSecret()}` },
    signal: options.signal || AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const messages = { 401: 'Dify API Key 无效，请在本机重新配置。', 403: 'Dify 应用拒绝访问，请检查应用权限。', 429: 'Dify 请求频率或额度已达上限，请稍后重试。', 413: 'Dify 拒绝了图片大小，请换一张较小的图片。' };
    throw new Error(messages[response.status] || `Dify 请求失败（${response.status}）：${safeText(body.message || body.code || '服务暂时不可用')}`);
  }
  return response;
}
export function safeText(value) {
  return String(value || '').replace(/app-[a-zA-Z0-9_-]+/g, '[已隐藏密钥]').replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]').slice(0, 1200);
}
export async function* events(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      if (done && pending) { lines.push(pending); pending = ''; }
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        yield JSON.parse(data);
      }
      if (done) break;
    }
  } finally { reader.releaseLock(); }
}
export function imageURLs(value) {
  const urls = new Set();
  const add = s => {
    const url = String(s).replace(/&amp;/g, '&');
    if (/^https:\/\//i.test(url)) urls.add(url);
  };
  const walk = item => {
    if (!item) return;
    if (typeof item === 'string') {
      for (const m of item.matchAll(/!\[[^\]]*\]\(\s*(https:\/\/[^\s)]+)(?:\s+[^)]*)?\)/g)) add(m[1]);
      for (const m of item.matchAll(/https:\/\/[^\s<>"'\\)\]]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s<>"'\\)\]]*)?/gi)) add(m[0]);
      if (/^\s*[\[{]/.test(item)) { try { walk(JSON.parse(item)); } catch {} }
    } else if (Array.isArray(item)) item.forEach(walk);
    else if (typeof item === 'object') {
      if (item.url && (item.type === 'image' || String(item.mime_type).startsWith('image/'))) add(item.url);
      for (const [key, val] of Object.entries(item)) {
        if (/^(image_url|imageUrl|image)$/i.test(key) && typeof val === 'string') add(val);
        walk(val);
      }
    }
  };
  walk(value);
  const unique = new Map();
  for (const raw of urls) {
    const url = new URL(raw);
    // Dify emits different signed URLs for the same file in several events.
    const identity = url.hostname === 'upload.dify.ai' ? `${url.origin}${url.pathname}` : raw;
    unique.set(identity, raw);
  }
  return [...unique.values()];
}
