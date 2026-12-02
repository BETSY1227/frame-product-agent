const $ = selector => document.querySelector(selector);
const isPreview = $('meta[name="frame-mode"]')?.content === 'preview';
const state = { file: null, preview: '', ratio: '1:1', count: 2, preparing: false, submitting: false, jobs: new Map(), streams: new Map(), selection: 0 };
const ratios = ['1:1', '3:4', '4:3', '2:3', '3:2', '16:9', '9:16'];
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const active = () => [...state.jobs.values()].some(job => job.status === 'running');
const formatSize = n => n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`;
const duration = n => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
function message(text = '') { $('#form-message').textContent = text; $('#form-message').hidden = !text; }
function toast(text) { $('#toast').textContent = text; $('#toast').hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => $('#toast').hidden = true, 3500); }
function sync() {
  const busy = active() || state.submitting;
  $('#generate').disabled = isPreview || !state.file || state.preparing || busy;
  $('#generate-label').textContent = state.preparing ? '处理照片中' : isPreview ? '本地版可生成' : busy ? '创作进行中' : '生成';
  $('#upload-button').disabled = state.preparing;
  $('#try-sample').disabled = state.preparing;
  $('#count-value').textContent = state.count;
  $('#count-minus').disabled = state.count <= 1;
  $('#count-plus').disabled = state.count >= 4;
  $('#ratio-value').textContent = state.ratio;
  document.body.classList.toggle('chat-mode', state.jobs.size > 0);
}
async function loadHeic() { return import('./vendor/heic-to.js'); }
async function decode(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch {
    const img = new Image(); const objectURL = URL.createObjectURL(blob);
    try { img.src = objectURL; await img.decode(); return img; }
    finally { URL.revokeObjectURL(objectURL); }
  }
}
async function compress(file) {
  if (file.size > 60 * 1024 * 1024) throw new Error('这张照片超过 60 MB，请选择较小的原图。');
  const isHeic = /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);
  if (!isHeic && !/^image\/(jpeg|png|webp|avif|gif)$/.test(file.type)) throw new Error('请选择 JPG、PNG、WebP、AVIF 或 HEIC 图片。');
  let source = file; let bitmap;
  try { bitmap = await decode(source); }
  catch (error) {
    if (!isHeic) throw new Error('无法读取这张照片，请换一张完整的图片。');
    message('正在浏览器中转换 HEIC 照片，原文件不会上传…');
    let timer;
    try {
      const { heicTo } = await loadHeic();
      source = await Promise.race([heicTo({ blob: file, type: 'image/jpeg', quality: .92 }), new Promise((_,reject) => { timer = setTimeout(() => reject(new Error('HEIC 转码超时')), 60000); })]);
    }
    catch { throw new Error('这张 HEIC 照片无法解码，请在相册中导出为 JPG 后再试。'); }
    finally { clearTimeout(timer); }
    if (Array.isArray(source)) source = source[0];
    bitmap = await decode(source);
  }
  const width = bitmap.width || bitmap.naturalWidth; const height = bitmap.height || bitmap.naturalHeight;
  let scale = Math.min(1, 2560 / Math.max(width, height));
  const canvas = document.createElement('canvas'); let output;
  try {
    for (let attempt = 0; attempt < 7; attempt++) {
      canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [.92, .84, .76, .66]) {
        output = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (output && output.size <= 3 * 1024 * 1024) return { file: new File([output], 'product.jpg', { type: 'image/jpeg' }), width: canvas.width, height: canvas.height };
      }
      scale *= .75;
    }
    throw new Error('图片压缩未完成，请换一张照片再试。');
  } finally { bitmap.close?.(); canvas.width = canvas.height = 1; }
}
async function selectFile(file) {
  if (!file || state.preparing) return;
  const selection = ++state.selection;
  state.preparing = true; sync(); message('正在浏览器中优化照片…');
  try {
    const prepared = await compress(file);
    if (selection !== state.selection) return;
    if (state.preview) URL.revokeObjectURL(state.preview);
    state.file = prepared.file; state.preview = URL.createObjectURL(state.file);
    $('#attachment-image').src = state.preview; $('#attachment-name').textContent = file.name || '商品照片';
    $('#attachment-info').textContent = `${formatSize(file.size)} → ${formatSize(state.file.size)} · ${prepared.width} × ${prepared.height} · 已就绪`;
    $('#attachment').hidden = false; $('#upload-button').hidden = true; message();
  } catch (error) { message(error.message || '照片处理失败，请重新选择。'); }
  finally { state.preparing = false; sync(); $('#file').value = ''; }
}
$('#upload-button').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', event => selectFile(event.target.files[0]));
$('#remove-image').addEventListener('click', () => {
  state.selection++; if (state.preview) URL.revokeObjectURL(state.preview);
  state.file = null; state.preview = ''; $('#attachment').hidden = true; $('#upload-button').hidden = false; message(); sync();
});
$('#try-sample').addEventListener('click', async () => {
  try { const response = await fetch('./sample.jpg'); if (!response.ok) throw new Error('示例商品照读取失败'); await selectFile(new File([await response.blob()], 'images.jpeg', { type: 'image/jpeg' })); if (!$('#prompt').value.trim()) $('#prompt').value = '暖调高级香水商业摄影，保留琥珀色方形瓶身和黑色球形瓶盖。'; $('#prompt').focus(); }
  catch (error) { message(error.message); }
});
for (const event of ['dragenter','dragover']) $('#composer').addEventListener(event, e => { e.preventDefault(); $('#dropzone').classList.add('dragging'); });
$('#composer').addEventListener('dragleave', e => { if (!$('#composer').contains(e.relatedTarget)) $('#dropzone').classList.remove('dragging'); });
$('#composer').addEventListener('drop', e => { e.preventDefault(); $('#dropzone').classList.remove('dragging'); if (e.dataTransfer.files.length > 1) toast('每次使用一张商品图，已选择第一张。'); selectFile(e.dataTransfer.files[0]); });
document.addEventListener('paste', e => { const item = [...(e.clipboardData?.items || [])].find(x => x.type.startsWith('image/')); if (item) { e.preventDefault(); selectFile(item.getAsFile()); } });
$('#ratio-options').innerHTML = ratios.map(ratio => { const [w,h] = ratio.split(':').map(Number); const factor = Math.min(27 / w, 22 / h); return `<button type="button" data-ratio="${ratio}" aria-pressed="${ratio === state.ratio}"><span class="ratio-icon"><span style="width:${w*factor}px;height:${h*factor}px"></span></span>${ratio}</button>`; }).join('');
$('#ratio-button').addEventListener('click', () => { const opened = $('#ratio-menu').hidden; $('#ratio-menu').hidden = !opened; $('#ratio-button').setAttribute('aria-expanded', String(opened)); });
function closeRatio() { $('#ratio-menu').hidden = true; $('#ratio-button').setAttribute('aria-expanded', 'false'); }
$('#ratio-options').addEventListener('click', e => { const button = e.target.closest('[data-ratio]'); if (!button) return; setRatio(button.dataset.ratio); closeRatio(); $('#ratio-button').focus(); });
function setRatio(ratio) { state.ratio = ratio; document.querySelectorAll('[data-ratio]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.ratio === ratio))); sync(); }
document.addEventListener('click', e => { if (!e.target.closest('.ratio-control')) closeRatio(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeRatio(); if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !$('#generate').disabled) { e.preventDefault(); $('#composer').requestSubmit(); } });
$('#count-minus').addEventListener('click', () => { state.count = Math.max(1, state.count-1); sync(); });
$('#count-plus').addEventListener('click', () => { state.count = Math.min(4, state.count+1); sync(); });
$('#suggestions').addEventListener('click', e => { const button = e.target.closest('[data-prompt]'); if (!button) return; $('#prompt').value = button.dataset.prompt; if (button.dataset.scene) $('#scene').value = button.dataset.scene; $('#prompt').focus(); });

const downloadIcon = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M10 2v10m-4-4 4 4 4-4M4 13v4h12v-4"/></svg>';
function renderJob(job) {
  state.jobs.set(job.id, job);
  let turn = document.getElementById(`job-${job.id}`);
  if (!turn) { turn = document.createElement('article'); turn.className = 'turn'; turn.id = `job-${job.id}`; $('#conversation').append(turn); }
  const startedAt = job.activity.findLast(item => item.text === '正在上传商品原图')?.time || job.createdAt;
  const elapsed = Math.floor(((job.finishedAt || Date.now()) - startedAt) / 1000);
  const info = `${job.ratio} · ${job.scene} · ${job.count} 张`;
  const header = `<div class="user-message"><img src="${esc(job.source)}" alt="本次商品原图" /><div><p>${esc(job.prompt || '为这张商品照，创作一组有质感的场景图。')}</p><small>${esc(info)}</small></div></div><div class="agent-message"><div class="agent-heading"><span class="agent-mark">✳</span><strong>FRAME</strong><small>创作伙伴</small><span class="elapsed" data-start="${startedAt}" ${job.status !== 'running' ? 'data-finished' : ''}>${duration(elapsed)}</span></div>`;
  let content = '';
  if (job.status === 'running') {
    const phases = ['上传原图','理解与构思','生成场景','保存图片'];
    content = `<div class="progress-card"><div class="progress-title"><span class="spinner" aria-hidden="true"></span>${['正在准备你的商品照','正在为商品构思新场景','正在把想象变成画面','正在整理你的作品'][Math.min(job.phase,3)]}</div><p class="progress-description">${job.images.length ? `已保存 ${job.images.length} 张，还有画面正在创作。` : (elapsed > 120 ? '这次创作比平时更久，仍在处理中；无需重复提交。' : '通常需要 1–2 分钟。你可以留在这里，等一个好画面。')}</p><div class="steps">${phases.map((name,index) => `<div class="step ${index < job.phase ? 'done' : index === job.phase ? 'active' : ''}">${index < job.phase ? '✓ ' : ''}${name}</div>`).join('')}</div><div class="live-detail">${esc(job.activity.at(-1)?.text || '任务已提交，正在连接…')}</div></div><div class="preview-skeletons" aria-hidden="true">${Array.from({length:Math.min(job.count,2)}, () => '<div class="preview-skeleton">✳</div>').join('')}</div>`;
  } else if (job.status === 'error') {
    content = `<div class="error-card"><p>${esc(job.error || '这次创作没有完成，请重试。')}</p><button type="button" class="subtle-button" data-reuse="${job.id}">恢复这次设置，重新尝试</button></div>`;
  } else {
    content = `<p class="result-caption">${job.status === 'partial' ? '部分画面已就绪，剩余图片可以单独重试。' : '你的商品，有了新的故事。'}<br />${job.images.length} 张场景图已就绪，点击图片放大看看。</p>`;
  }
  if (job.images.length) content += `<div class="image-wall">${job.images.map((image,index) => `<figure class="result-card"><button type="button" class="result-image-button" data-preview="${esc(image.url)}" aria-label="放大查看第 ${index+1} 张图片"><img src="${esc(image.url)}" alt="生成的商品场景图 ${index+1}" loading="lazy" /></button><figcaption><span>${esc(image.sceneLabel || `场景 ${String(index+1).padStart(2,'0')}`)}</span><a class="download-link" href="${esc(image.url)}?download=1" download="frame-${index+1}.png" aria-label="下载第 ${index+1} 张成图">${downloadIcon}下载成图</a></figcaption></figure>`).join('')}</div>`;
  if (job.images.some(image => image.adapted)) content += `<div class="image-note">已按 ${esc(job.ratio)} 适配画幅，使用柔化补边保留完整商品。${job.images.filter(image => image.originalUrl).map((image,index) => `<a href="${esc(image.originalUrl)}?download=1" download>模型原图 ${index+1}</a>`).join(' · ')}</div>`;
  if (job.status === 'completed') content += `<div class="result-footer"><span>已保存至本机 · 刷新页面也不会丢失</span><button type="button" class="subtle-button" data-reuse="${job.id}">沿用这组设置</button></div>`;
  if (['partial','error'].includes(job.status)) content += `<div class="result-footer"><span>已保存的图片会保留</span><button type="button" class="subtle-button" data-retry="${job.id}">仅重试未完成的 ${job.count - job.images.length} 张</button></div>`;
  if (job.warnings.length && job.status !== 'error') content += `<div class="warnings">${job.warnings.map(esc).join('<br />')}</div>`;
  if (job.status !== 'running' && job.activity.length) content += `<details class="process-details"><summary>查看创作过程</summary><ol>${job.activity.map(item => `<li>${esc(item.text)}</li>`).join('')}</ol></details>`;
  const opened = turn.querySelector('details')?.open;
  turn.innerHTML = header + content + '</div>';
  if (opened && turn.querySelector('details')) turn.querySelector('details').open = true;
  sync();
}
function subscribe(job) {
  if (job.status !== 'running' || state.streams.has(job.id)) return;
  const stream = new EventSource(`/api/jobs/${job.id}/events`); state.streams.set(job.id, stream);
  stream.onmessage = e => {
    const next = JSON.parse(e.data); renderJob(next);
    if (next.status !== 'running') { stream.close(); state.streams.delete(job.id); if (next.status === 'completed') toast(`${next.images.length} 张场景图已生成`); else if (next.status === 'partial') toast(`已完成 ${next.images.length}/${next.count} 张，可重试剩余图片`); }
  };
  stream.onerror = () => { const card = document.querySelector(`#job-${job.id} .live-detail`); if (card) card.textContent = '连接暂时中断，正在自动重连；无需重复提交。'; };
}
$('#composer').addEventListener('submit', async e => {
  e.preventDefault(); if (isPreview || !state.file || state.preparing || state.submitting || active()) return;
  state.submitting = true; sync(); message();
  const form = new FormData(); form.append('image', state.file); form.append('ratio', state.ratio); form.append('scene', $('#scene').value); form.append('count', String(state.count)); form.append('prompt', $('#prompt').value);
  try {
    const response = await fetch('/api/jobs', { method: 'POST', body: form });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '提交失败，请重试。');
    renderJob(result); subscribe(result); document.getElementById(`job-${result.id}`).scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    // Reconcile after an ambiguous network failure; never automatically create a paid duplicate.
    const recovered = await fetch('/api/jobs').then(r => r.ok ? r.json() : []).catch(() => []);
    for (const job of recovered) { renderJob(job); subscribe(job); }
    message(active() ? '请求已被接收，已恢复生成进度。' : (error.message || '网络连接中断，请刷新后确认任务状态。'));
  } finally { state.submitting = false; sync(); }
});
$('#conversation').addEventListener('click', async e => {
  const retry = e.target.closest('[data-retry]');
  if (retry) {
    if (active() || state.submitting) return;
    state.submitting = true; retry.disabled = true; sync(); message();
    try {
      const response = await fetch(`/api/jobs/${retry.dataset.retry}/retry`, { method:'POST' });
      const job = await response.json(); if (!response.ok) throw new Error(job.error || '重试失败');
      renderJob(job); subscribe(job);
    } catch (error) { message(error.message); }
    finally { state.submitting = false; retry.disabled = false; sync(); }
    return;
  }
  const preview = e.target.closest('[data-preview]');
  if (preview) { $('#lightbox-image').src = preview.dataset.preview; $('#lightbox-download').href = `${preview.dataset.preview}?download=1`; $('#lightbox').showModal(); return; }
  const reuse = e.target.closest('[data-reuse]');
  if (reuse) {
    const job = state.jobs.get(reuse.dataset.reuse); if (!job || state.preparing) return;
    try { const response = await fetch(job.source); if (!response.ok) throw new Error('原图读取失败'); await selectFile(new File([await response.blob()], job.originalName, { type: response.headers.get('content-type') })); setRatio(job.ratio); state.count = job.count; $('#scene').value = job.scene; $('#prompt').value = job.prompt; sync(); $('#composer').scrollIntoView({ behavior:'smooth', block:'center' }); }
    catch (error) { message(error.message); }
  }
});
$('#close-lightbox').addEventListener('click', () => $('#lightbox').close());
$('#lightbox').addEventListener('click', e => { if (e.target === $('#lightbox')) $('#lightbox').close(); });
setInterval(() => { document.querySelectorAll('.elapsed:not([data-finished])').forEach(el => { const seconds = Math.floor((Date.now() - Number(el.dataset.start))/1000); el.textContent = duration(seconds); const turn = el.closest('.turn'); const job = state.jobs.get(turn.id.slice(4)); if (seconds > 120 && job && !job.images.length) { const description = turn.querySelector('.progress-description'); if (description) description.textContent = '这次创作比平时更久，仍在处理中；无需重复提交。'; } }); }, 1000);
async function init() {
  if (isPreview) {
    $('#preview-notice').hidden = false;
    $('#connection').textContent = '页面预览';
    $('#connection').classList.add('offline');
    $('.composer-note span:last-child').textContent = '在线预览不上传照片，也不会调用生图服务';
    sync();
    return;
  }
  try {
    const [health, jobs] = await Promise.all([fetch('/api/health').then(r => r.json()), fetch('/api/jobs').then(r => r.json())]);
    $('#connection').textContent = health.configured ? '已就绪' : '待配置'; $('#connection').classList.toggle('offline', !health.configured);
    if (!health.configured) message('请先在本机配置 Dify 密钥：node scripts/configure.mjs');
    for (const job of jobs) { renderJob(job); subscribe(job); }
  } catch { $('#connection').textContent = '离线'; $('#connection').classList.add('offline'); message('暂时无法连接本地服务，请确认服务已启动后刷新。'); }
  sync();
}
init();
