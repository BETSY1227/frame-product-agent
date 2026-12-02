# FRAME · 商品图 Agent

本地商品图工作台：一个创意输入框、商品图上传、参数选择和 Chat 图片流。使用自己的界面和服务端代理，没有 Dify iframe。

## 在线预览

[打开 GitHub Pages 预览](https://betsy1227.github.io/frame-product-agent/)

预览版可选择照片、在浏览器中压缩，以及调整画幅、场景、数量和创意输入。照片不会上传，生图按钮明确标注“本地版可生成”。完整生图、进度与图片下载请按下面的说明启动本地版。

GitHub Pages 只承载静态文件，不能运行本项目的 Node 后端。`.github/workflows/pages.yml` 在每次推送 `main` 后自动执行 `pnpm run build:pages` 并部署 `dist/`。构建仅复制页面、示例照片和 HEIC 转码库，不会发布服务端、密钥、生成历史或验收图片。Pages 发布源设为 **GitHub Actions**，不需要配置 Dify Secret。

本地预览构建：`pnpm install --frozen-lockfile` 后执行 `pnpm run build:pages`，使用任意静态服务器打开 `dist/`。本地工作台继续使用 `public/` 与原来的启动方式。

## 启动

当前电脑已安装依赖并配置好加密密钥。双击本目录的 `启动工作台.command`，或在本目录执行：

```sh
node scripts/start.mjs
```

打开 [本地工作台](http://localhost:3000)。保持启动窗口运行，按 Ctrl+C 停止。服务只监听本机，不会发布到公网。

新电脑需要 Node.js 24、pnpm，再运行 `pnpm install --frozen-lockfile` 和 `node scripts/configure.mjs`。配置命令隐藏密钥输入。启动器会兼容 Codex 附带的独立 Node，避免 macOS 应用内 Node 的原生模块签名限制。

## 使用与验收

1. 上传 `images.jpeg`，或在初始页面点击“用这张商品照试试”。支持拖拽、粘贴，以及 JPG / PNG / WebP / AVIF / HEIC。照片先在浏览器解码、纠正方向、压缩为不超过 3 MiB 的 JPEG，最大长边 2560 px；原文件不上传。
2. 选择 1:1、3:4、4:3、2:3、3:2、16:9、9:16，选择三种场景之一，以及 1–4 张（默认 2）。创意输入可留空，也可以写出商品名称、材质和希望的风格。
3. 点击“生成”，查看真实节点进度和本轮耗时。请求提交后刷新页面，应恢复同一任务，不会再次调用生成接口。
4. 完成后检查图片墙，点击图片放大，逐张下载成图。失败会显示原因，部分成功时可“仅重试未完成的图片”，成功图片保持不变。
5. 选择超过 3 MB 的照片，查看压缩前后大小。浏览器 Network 中的上传文件应小于 3 MiB；请求只发往本地服务，不包含 Dify API Key。

浏览器会话由 HttpOnly、SameSite=Strict Cookie 标识；历史与图片只对相同 Cookie 可见。换浏览器、清除 Cookie，或将 localhost 换为 127.0.0.1，会进入不同的本地会话。任务与图片保存在 `.data/`；重启服务器后，已完成结果仍可读取，未完成任务会明确标记为中断。任务没有自动再次收费重试。

## Dify 接入

根据 [Dify Chatflow 官方说明](https://docs.dify.ai/en/api-reference/guides/chatflow) 接入：

- `GET /parameters`：联调时读取实际应用字段，确认 `picture`、`ratio`、`scene`、`count`。参见 [应用参数接口](https://docs.dify.ai/en/api-reference/applications/get-app-parameters)。
- `POST /files/upload`：服务端使用 multipart 上传压缩后的图。上传和生成使用同一 `user`。参见 [文件上传接口](https://docs.dify.ai/en/api-reference/files/upload-file)。
- `POST /chat-messages`：`inputs.picture` 与 `files` 同时使用同一 `local_file` 文件引用，分别供自定义图片变量和 `sys.files` 读取；`response_mode=streaming`。监听工作流与节点事件，等 `workflow_finished` 后保存图片。参见 [发送聊天消息](https://docs.dify.ai/en/api-reference/chat-messages/send-chat-message) 和 [SSE 流说明](https://docs.dify.ai/en/api-reference/guides/streaming)。

这次联调发现当前发布的 Chatflow 有三个实际行为，页面已针对性处理：

- `count=2` 仍可能只返回一张图。因此服务端按单张调用，最多同时运行 2 张。选“两种都要”且数量大于 1 时，前半部分为纯商品，后半部分为交互场景；奇数时纯商品多一张。数量为 1 时，直接传入“两种都要”，生成融合场景。生成 4 张会分两批；此次单轮真实生成最长约 3 分钟，耗时可能超过两分钟。
- 仅给自定义 `picture` 传图时，识图分支可能拿不到消息附件，返回“没有明确的商品主体”。现在同时填充 `picture` 和消息 `files`；修正后的实际调用已通过识图步骤。服务端仍保留失败原因和按张重试，不自动隐藏或反复重试模型错误。另一次实测遇到上游 `prompts is a required property` 结构化输出错误；请求已改为只传创意背景，仍无法替代 Dify 节点自身的 schema 校验与稳定性设置。
- 生图节点有时没有遵守 `ratio`。服务端保持整个商品画面，以柔化背景补边适配所选比例；成图最大长边 2048 px，不裁掉商品。发生适配时界面明确标注，并同时提供模型原始图片下载。若希望模型直接按比例构图，仍需在 Dify 生图节点正确绑定 `ratio`。

## 密钥保护

浏览器只调用自己的 `/api/*` 接口，Dify Bearer Key 只在服务端解密并使用。密钥采用 AES-256-GCM 存入 `.secrets/dify.enc`；随机主密钥单独存入 `.secrets/master.key`。目录权限 700、文件权限 600，均在 `.gitignore` 中，不被静态路由提供。

本地文件加密用于避免明文落盘；同时取得密文和主密钥的人仍能解密。未来部署时可通过 `SECRET_MASTER_KEY` 环境变量注入 32 字节主密钥的 Base64 值，将其放入独立的密钥管理系统；需要使用同一主密钥重新执行配置。不要把 API Key 或解密材料放进前端变量。

本机服务还限制 Host、同源 POST、上传大小与文件头，使用严格 CSP；下载器只接受生成结果中的 HTTPS 图片，普通外部域名会验证并固定公网 IP，Dify 官方存储使用精确域名信任且不附带 App Key。外部重定向重新校验。

## 目录

- `public/`：页面、交互、浏览器压缩与样式。
- `server.mjs`：本地接口、任务持久化、SSE、Dify 调度。
- `lib/dify.mjs`：服务端鉴权、SSE 解码、结果提取与去重。
- `lib/images.mjs`：安全下载和比例适配。
- `lib/secrets.mjs`：密钥加密与解密。
- `scripts/configure.mjs`：隐藏输入配置密钥。
- `scripts/start.mjs`：本地启动器。
- `.data/`、`.secrets/`：运行时私有数据，不提交版本库。

依赖：Sharp 0.34.5；HEIC 使用 [heic-to](https://github.com/hoppergee/heic-to) 1.4.2 的 CSP 构建，按需从本机加载，不把照片交给第三方转换服务。未编写自动化测试；验收通过浏览器手动操作、真实 Dify 调用和静态检查完成。
