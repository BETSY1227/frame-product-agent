import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

// The desktop application's signed Node cannot load third-party native modules.
// Prefer the bundled standalone Node only when launched from that application.
const standalone = `${homedir()}/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`;
const binary = process.execPath.includes('/ChatGPT.app/') && existsSync(standalone) ? standalone : process.execPath;
const child = spawn(binary, ['--use-env-proxy', fileURLToPath(new URL('../server.mjs', import.meta.url))], { stdio:'inherit', env:process.env });
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error(`无法启动：${error.message}`); process.exit(1); });
child.on('exit', code => process.exit(code || 0));
