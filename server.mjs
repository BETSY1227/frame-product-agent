import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dify, events, imageURLs, safeText } from './lib/dify.mjs';
import { getSecret } from './lib/secrets.mjs';
import { downloadImage, imageType, fitImage } from './lib/images.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dataRoot = `${root}.data`;
const port = Number(process.env.PORT || 3000);
const ratios = ['1:1','3:4','4:3','2:3','3:2','16:9','9:16'];
const scenes = ['两种都要','纯商品展示场景','人机交互场景'];
const jobs = new Map();
const listeners = new Map();
const terminal = job => ['completed','partial','error'].includes(job.status);
const publicJob = job => {
  const { owner, upstream, answer, ...visible } = job;
  return visible;
};
await mkdir(dataRoot, { recursive: true, mode: 0o700 });
for (const name of await readdir(dataRoot)) {
  if (!/^[\da-f-]{36}$/.test(name)) continue;
  try {
    const job = JSON.parse(await readFile(`${dataRoot}/${name}/job.json`, 'utf8'));
    if (!terminal(job)) { job.status = 'error'; job.error = '本地服务已重启，任务连接中断。请重新生成。'; }
    if (job.status === 'completed' && job.images.length < job.count) job.status = 'partial';
    jobs.set(job.id, job);
  } catch {}
}
async function persist(job) {
  const filename = `${dataRoot}/${job.id}/job.json`;
  await writeFile(`${filename}.tmp`, JSON.stringify(job, null, 2), { mode: 0o600 });
  await rename(`${filename}.tmp`, filename);
}
function emit(job) {
  const frame = `data: ${JSON.stringify(publicJob(job))}\n\n`;
  for (const response of listeners.get(job.id) || []) {
    response.write(frame);
    if (terminal(job)) response.end();
  }
}
function progress(job, phase, detail) {
  job.phase = Math.max(job.phase, phase);
  if (job.activity.at(-1)?.text !== detail) job.activity.push({ text: safeText(detail), time: Date.now() });
  job.activity = job.activity.slice(-60);
  emit(job);
}
async function run(job, bytes, mime) {
  try {
    progress(job, 0, '正在上传商品原图');
    const upload = new FormData();
    upload.append('file', new Blob([bytes], { type: mime }), job.originalName);
    upload.append('user', job.owner);
    const uploaded = await (await dify('/files/upload', { method: 'POST', body: upload })).json();
    progress(job, 1, '图片上传成功，正在启动创作');
    const reference = { type: 'image', transfer_method: 'local_file', upload_file_id: uploaded.id };
    // The connected Chatflow returned one unique image for count=2 in live QA.
    // Ask for one image per call, with explicit scene allocation, at concurrency 2.
    job.upstream ||= { runs: [] };
    job.upstream.runs ||= [];
    const generateOne = async index => {
      const scene = job.scene === '两种都要' && job.count > 1 ? (index < Math.ceil(job.count / 2) ? '纯商品展示场景' : '人机交互场景') : job.scene;
      const detail = text => progress(job, job.phase, `第 ${index + 1}/${job.count} 张 · ${text}`);
      const request = {
        inputs: { picture: reference, ratio: job.ratio, scene, count: 1 },
        files: [reference],
        // Supply creative context only. Direct generation commands here can
        // distract the Chatflow's recognition and structured-prompt nodes.
        query: `商品摄影参考信息\n商品图片：本条消息附件与 picture 变量中的同一张商品原图。\n画幅：${job.ratio}\n场景：${scene}\n数量：1\n创意偏好：${job.prompt || '有质感的商业摄影，保留商品原本的形状、材质和包装。'}`,
        response_mode: 'streaming', user: job.owner, auto_generate_name: false,
      };
      const result = { index, scene, answer: '' }; job.upstream.runs.push(result);
      const response = await dify('/chat-messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(10 * 60 * 1000) });
      const files = []; let finished = false;
      for await (const event of events(response)) {
        const data = event.data || {};
        if (event.task_id) result.taskId = event.task_id;
        if (event.conversation_id) result.conversationId = event.conversation_id;
        if (event.workflow_run_id) result.workflowRunId = event.workflow_run_id;
        if (event.event === 'error') throw new Error(safeText(event.message || 'Dify 生成失败'));
        if (event.event === 'workflow_paused' || event.event === 'human_input_required') throw new Error('Dify 工作流需要人工输入，请在 Dify 调整为可直接生成的流程。');
        if (event.event === 'node_started') {
          if (/tool|http-request|iteration/i.test(data.node_type || '')) job.phase = Math.max(job.phase, 2);
          detail(`正在执行：${data.title || '创作节点'}`);
        }
        if (event.event === 'node_finished') {
          if (data.title === '看图识商品') result.recognition = data.outputs;
          detail(`${data.status === 'failed' ? '节点异常' : '已完成'}：${data.title || '创作节点'}`);
        }
        if (event.event === 'message' || event.event === 'agent_message') result.answer = safeTextFull(result.answer + (event.answer || ''));
        if (event.event === 'message_replace') result.answer = safeTextFull(event.answer || '');
        if (event.event === 'message_file' && event.type === 'image') files.push(event);
        if (event.event === 'workflow_finished') {
          finished = true; result.status = data.status; result.outputs = data.outputs; files.push(data.outputs);
          if (['failed','stopped'].includes(data.status)) throw new Error(safeText(data.error || 'Dify 工作流未能完成'));
        }
        if (event.event === 'message_end') result.messageId = event.message_id;
      }
      if (!finished) throw new Error('连接意外结束，未收到工作流完成事件。');
      const urls = imageURLs([result.answer, files]);
      if (!urls.length) {
        const explanation = result.answer.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        throw new Error(explanation && explanation.length < 600 ? `Dify：${safeText(explanation)}` : 'Dify 已结束，但没有返回图片。请检查应用的图片生成节点和最终回复配置。');
      }
      detail('画面已生成，正在保存图片');
      const original = await downloadImage(urls[0]);
      const picture = await fitImage(original.bytes, job.ratio);
      const name = `image-${index + 1}.${picture.ext}`;
      await writeFile(`${dataRoot}/${job.id}/${name}`, picture.bytes, { mode: 0o600 });
      const originalName = `original-${index + 1}.${original.ext}`;
      await writeFile(`${dataRoot}/${job.id}/${originalName}`, original.bytes, { mode: 0o600 });
      job.images.push({ name, index, sceneLabel: scene === '纯商品展示场景' ? '纯商品展示' : scene === '人机交互场景' ? '人机交互' : '融合场景', url: `/api/assets/${job.id}/${name}`, originalUrl: `/api/assets/${job.id}/${originalName}`, mime: picture.mime, bytes: picture.bytes.length, width:picture.width, height:picture.height, adapted:picture.adapted });
      job.images.sort((a,b) => a.index - b.index);
      detail(`图片已保存（${job.images.length}/${job.count}）`);
      if (result.status === 'partial-succeeded') job.warnings.push(`第 ${index+1} 张的 Dify 工作流部分完成，请检查图片。`);
    };
    const missing = Array.from({ length: job.count }, (_, i) => i).filter(i => !job.images.some(image => image.index === i));
    let next = 0;
    const worker = async () => {
      while (next < missing.length) {
        const index = missing[next++];
        try { await generateOne(index); }
        catch (error) { job.warnings.push(`第 ${index + 1} 张生成失败：${safeText(error.name === 'TimeoutError' ? '等待超过 10 分钟' : error.message)}`); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(job.count, 2) }, worker));
    progress(job, 3, '正在整理生成结果');
    if (!job.images.length) throw new Error(job.warnings.join('；') || '生成图片无法下载，请重新生成。');
    if (job.images.length !== job.count) job.warnings.push(`本次请求 ${job.count} 张，Dify 实际返回并成功保存 ${job.images.length} 张。`);
    job.status = job.images.length === job.count ? 'completed' : 'partial'; job.phase = 4; job.finishedAt = Date.now();
    await persist(job); emit(job);
    console.log(`生成完成 ${job.id}：${job.images.length} 张，${Math.round((job.finishedAt - job.createdAt) / 1000)} 秒`);
  } catch (error) {
    job.status = 'error'; job.finishedAt = Date.now();
    job.error = error.name === 'TimeoutError' ? '生成超过 10 分钟，连接已结束。请检查 Dify 运行日志后重试。' : safeText(error.message === 'fetch failed' ? '无法连接 Dify，请检查本机网络后重试。' : error.message);
    await persist(job); emit(job); console.error(`生成失败 ${job.id}：${job.error}`);
  }
}
function safeTextFull(value) { return String(value).replace(/app-[a-zA-Z0-9_-]+/g, '[已隐藏密钥]').slice(0, 200000); }
function json(res, code, body) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); }
async function body(req, limit) {
  const chunks = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > limit) throw Object.assign(new Error('图片必须在浏览器压缩至 3 MB 以内'), { status: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const staticFiles = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['public/favicon.svg', 'image/svg+xml']],
  ['/vendor/heic-to.js', ['node_modules/heic-to/dist/csp/heic-to.js', 'text/javascript; charset=utf-8']],
  ['/sample.jpg', ['images.jpeg', 'image/jpeg']],
]);
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    if (![ `localhost:${port}`, `127.0.0.1:${port}` ].includes(req.headers.host)) return json(res, 403, { error: '仅允许本机访问' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: '禁止跨站请求' });
    if (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: '请求来源不匹配' });
    let owner = /(?:^|;\s*)frame_session=([\da-f-]{36})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (!owner) { owner = randomUUID(); res.setHeader('Set-Cookie', `frame_session=${owner}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`); }
    if (req.method === 'GET' && staticFiles.has(url.pathname)) {
      const [file, type] = staticFiles.get(url.pathname);
      const bytes = await readFile(`${root}${file}`);
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(bytes); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      let configured = true; try { await getSecret(); } catch { configured = false; }
      return json(res, 200, { configured });
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs') return json(res, 200, [...jobs.values()].filter(j => j.owner === owner).sort((a,b) => a.createdAt - b.createdAt).map(publicJob));
    if (req.method === 'POST' && url.pathname === '/api/jobs') {
      if ([...jobs.values()].some(j => j.owner === owner && !terminal(j))) return json(res, 409, { error: '已有一组图片正在生成，请等待完成。' });
      if ([...jobs.values()].filter(j => !terminal(j)).length >= 4) return json(res, 429, { error: '本地生成任务已满，请稍后再试。' });
      const buffer = await body(req, 3 * 1024 * 1024 + 24000);
      let form;
      try { form = await new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': req.headers['content-type'] || '' }, body: buffer }).formData(); }
      catch { return json(res, 400, { error: '上传格式不正确，请重新选择图片。' }); }
      const file = form.get('image'); const ratio = form.get('ratio'); const scene = form.get('scene'); const count = Number(form.get('count'));
      const prompt = String(form.get('prompt') || '').trim();
      if (!ratios.includes(ratio) || !scenes.includes(scene) || !Number.isInteger(count) || count < 1 || count > 4 || prompt.length > 2000) return json(res, 400, { error: '生成参数无效，请检查尺寸、场景和数量。' });
      if (!file || typeof file.arrayBuffer !== 'function' || file.size === 0 || file.size > 3 * 1024 * 1024) return json(res, 400, { error: '请上传一张 3 MB 以内的图片。' });
      const bytes = Buffer.from(await file.arrayBuffer()); const type = imageType(bytes);
      if (!type) return json(res, 400, { error: '图片格式不支持，请上传 JPG、PNG 或 WebP。' });
      try { await getSecret(); } catch { return json(res, 503, { error: '请先在本机配置 Dify 密钥：node scripts/configure.mjs' }); }
      const id = randomUUID();
      const job = { id, owner, ratio, scene, count, prompt, originalName: `product.${type.ext}`, source: `/api/assets/${id}/source.${type.ext}`, createdAt: Date.now(), status: 'running', phase: 0, images: [], warnings: [], activity: [], answer: '' };
      await mkdir(`${dataRoot}/${id}`, { mode: 0o700 });
      await writeFile(`${dataRoot}/${id}/source.${type.ext}`, bytes, { mode: 0o600 });
      jobs.set(id, job); await persist(job); json(res, 202, publicJob(job));
      void run(job, bytes, type.mime).catch(() => console.error('任务保存失败，请检查磁盘空间。'));
      return;
    }
    const retryMatch = /^\/api\/jobs\/([\da-f-]{36})\/retry$/.exec(url.pathname);
    if (req.method === 'POST' && retryMatch) {
      const job = jobs.get(retryMatch[1]);
      if (!job || job.owner !== owner) return json(res, 404, { error: '任务不存在' });
      if (!terminal(job) || job.images.length >= job.count || [...jobs.values()].some(j => j.owner === owner && !terminal(j))) return json(res, 409, { error: '当前任务无需补图或仍在生成中。' });
      if ([...jobs.values()].filter(j => !terminal(j)).length >= 4) return json(res, 429, { error: '本地生成任务已满，请稍后再试。' });
      const bytes = await readFile(`${dataRoot}/${job.id}/${job.source.split('/').at(-1)}`);
      job.status = 'running'; job.phase = 0; job.warnings = []; delete job.error; delete job.finishedAt;
      await persist(job); json(res, 202, publicJob(job));
      void run(job, bytes, imageType(bytes).mime).catch(() => console.error('任务保存失败，请检查磁盘空间。'));
      return;
    }
    const eventMatch = /^\/api\/jobs\/([\da-f-]{36})\/events$/.exec(url.pathname);
    if (req.method === 'GET' && eventMatch) {
      const job = jobs.get(eventMatch[1]);
      if (!job || job.owner !== owner) return json(res, 404, { error: '任务不存在' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`data: ${JSON.stringify(publicJob(job))}\n\n`);
      if (terminal(job)) return res.end();
      if (!listeners.has(job.id)) listeners.set(job.id, new Set());
      listeners.get(job.id).add(res);
      const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
      res.on('close', () => { clearInterval(heartbeat); listeners.get(job.id)?.delete(res); });
      return;
    }
    const assetMatch = /^\/api\/assets\/([\da-f-]{36})\/(source\.(?:jpg|png|webp|gif)|(?:image|original)-\d+\.(?:jpg|png|webp|gif))$/.exec(url.pathname);
    if (req.method === 'GET' && assetMatch) {
      const job = jobs.get(assetMatch[1]);
      if (!job || job.owner !== owner) return json(res, 404, { error: '图片不存在' });
      const bytes = await readFile(`${dataRoot}/${job.id}/${assetMatch[2]}`);
      res.setHeader('Content-Type', imageType(bytes)?.mime || 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      if (url.searchParams.has('download')) res.setHeader('Content-Disposition', `attachment; filename="frame-${assetMatch[2]}"`);
      res.end(bytes); return;
    }
    json(res, 404, { error: '页面不存在' });
  } catch (error) { if (!res.headersSent) json(res, error.status || (error.code === 'ENOENT' ? 404 : 500), { error: error.status ? error.message : '请求未完成，请稍后重试。' }); else res.end(); }
});
server.requestTimeout = 60000;
server.listen(port, '127.0.0.1', () => console.log(`FRAME 商品图工作台：http://localhost:${port}`));
