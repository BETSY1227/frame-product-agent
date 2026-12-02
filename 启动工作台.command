#!/bin/zsh
cd "${0:A:h}"
task_node="$(command -v node)"
if [[ -z "$task_node" ]]; then
  task_node="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
fi
if [[ ! -x "$task_node" ]]; then
  print '请先安装 Node.js 24，再运行此文件。'
  read '?按回车关闭'
  exit 1
fi
"$task_node" scripts/start.mjs
read '?服务已停止，按回车关闭'
