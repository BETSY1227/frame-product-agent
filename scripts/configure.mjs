import { saveSecret } from '../lib/secrets.mjs';
process.stdout.write('输入 Dify API Key（隐藏输入），然后回车：\n');
let value = '';
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', async chunk => {
  for (const char of chunk) {
    if (char === '\u0003') process.exit(1);
    if (char === '\r' || char === '\n') {
      process.stdin.pause();
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      try { await saveSecret(value); console.log('密钥已加密保存；不会写入网页。'); process.exit(0); }
      catch (error) { console.error(error.message); process.exit(1); }
    }
    if (char === '\u007f') value = value.slice(0, -1);
    else value += char;
  }
});
