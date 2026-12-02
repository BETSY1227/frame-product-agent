import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../.secrets/', import.meta.url));
async function masterKey(create = false) {
  if (process.env.SECRET_MASTER_KEY) {
    const key = Buffer.from(process.env.SECRET_MASTER_KEY, 'base64');
    if (key.length !== 32) throw new Error('SECRET_MASTER_KEY 必须是 32 字节密钥的 Base64 编码');
    return key;
  }
  try { return await readFile(`${dir}/master.key`); }
  catch (error) {
    if (!create || error.code !== 'ENOENT') throw error;
    const key = randomBytes(32);
    await writeFile(`${dir}/master.key`, key, { mode: 0o600, flag: 'wx' });
    return key;
  }
}
export async function saveSecret(value) {
  const keyText = value.trim().replace(/^<|>$/g, '');
  if (!/^app-[a-zA-Z0-9_-]+$/.test(keyText)) throw new Error('请输入有效的 Dify App API Key');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const key = await masterKey(true);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(keyText, 'utf8'), cipher.final()]);
  await writeFile(`${dir}/dify.enc`, JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') }), { mode: 0o600 });
  await chmod(`${dir}/dify.enc`, 0o600);
}
export async function getSecret() {
  const encrypted = JSON.parse(await readFile(`${dir}/dify.enc`, 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', await masterKey(), Buffer.from(encrypted.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}
