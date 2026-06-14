# Image2 Local Tool

Local image generator for `gpt-image-2`, with LAN sharing and macOS background service support.
It also includes a localhost-reviewed image-to-editable-PPTX queue powered by `knight-imagetopptx-skill`.

## LAN quick start

1. Copy `.env.example` to `.env`.
2. Set `OPENAI_API_KEY`.
3. Set a private `APP_ACCESS_CODE`.
4. Start the local server:

```bash
npm run dev
```

The default LAN entry is:

```text
http://192.168.31.241:3001
```

Colleagues on the same Wi-Fi only need to open that URL and enter the shared access code. The API key stays on this Mac.

## Image to PPT queue

Open the `图片转 PPT` tab after login. LAN users can upload one PNG/JPEG/WebP image, add a title and notes, then submit the job into a review queue.

Only localhost can start Codex runs:

1. Open the same app from this Mac, for example `http://localhost:3001`.
2. Go to `图片转 PPT`.
3. Click `审核并运行` on a pending job.
4. After completion, colleagues can download the generated `.pptx` and evidence artifacts from the job card.

Jobs are stored under:

```text
ppt-jobs/
```

Each job keeps the original upload, Codex logs, `job.json`, and generated artifacts. The directory is ignored by Git.

Relevant `.env` options:

```text
CODEX_BIN=/Applications/Codex.app/Contents/Resources/codex
KNIGHT_IMAGE_TO_PPTX_SKILL=/Users/a682/.codex/skills/knight-imagetopptx-skill/SKILL.md
PPT_MAX_UPLOAD_MB=50
PPT_RUNTIME_DIR=.ppt-runtime
PPT_PYTHON=.ppt-runtime/venv/bin/python
PPT_PYCACHE_DIR=.ppt-runtime/pycache
```

The app intentionally does not let LAN users trigger Codex directly. This keeps uploaded content from automatically driving local agent execution.

Before running PPT jobs for the first time, create the reusable Python runtime:

```bash
npm run ppt:setup
npm run service:restart
```

This installs the PPT helper dependencies once into `.ppt-runtime/` and reuses them for later jobs. The server checks this runtime before starting Codex, writes `ppt-runtime-preflight.json` into each job's artifacts, and fails fast if `Pillow`, `python-pptx`, the Python cache directory, Codex, or the knight skill is unavailable.

Check service health:

```text
http://192.168.31.241:3001/api/health
```

If macOS Firewall is enabled, allow incoming connections for Node.js when prompted.

## Background service on macOS

Install the user-level LaunchAgent:

```bash
npm run service:install
```

Restart it after changing `.env` or updating code:

```bash
npm run service:restart
```

Remove it:

```bash
npm run service:uninstall
```

The service starts on login and restarts automatically after crashes. Logs are written to:

```text
logs/launchd.out.log
logs/launchd.err.log
```

## Proxy

On macOS or Linux, if this network requires the proxy running on `127.0.0.1:7890`, start manually with:

```bash
npm run dev:proxy
```

For the background service, put proxy variables in `.env`:

```text
HTTPS_PROXY=http://127.0.0.1:7890
HTTP_PROXY=http://127.0.0.1:7890
```

Then restart:

```bash
npm run service:restart
```

## Windows clone mode

If someone still wants to run it on their own Windows machine:

```powershell
git clone https://github.com/liu8lxz-lab/2kimage.git
cd 2kimage
Copy-Item .env.example .env
notepad .env
npm run dev
```

For Windows proxy:

```powershell
$env:HTTPS_PROXY="http://127.0.0.1:7890"
$env:HTTP_PROXY="http://127.0.0.1:7890"
npm run dev
```

## Features

- Text to image
- Image to image with one or more reference images
- Single-image to editable PPTX review queue
- Preset, ratio-based, and custom sizes
- `png`, `jpeg`, and `webp` output
- Access-code protected LAN usage
- Local generated file history under `outputs/`
- Local PPT job history under `ppt-jobs/`

## Notes

- Do not commit `.env`.
- Generated images are saved in `outputs/` and are intentionally ignored by Git.
- PPT jobs and generated PPTX artifacts are saved in `ppt-jobs/` and are intentionally ignored by Git.
- PPT runtime dependencies are installed in `.ppt-runtime/` and are intentionally ignored by Git.
- Service logs are saved in `logs/` and are intentionally ignored by Git.
- Node.js 20 or newer is required.
