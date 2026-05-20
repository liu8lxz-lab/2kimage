# Image2 Local Tool

Local image generator for `gpt-image-2`.

## Run

1. Copy `.env.example` to `.env`.
2. Set `OPENAI_API_KEY`.
3. Start the local server:

```bash
npm run dev
```

The app uses port `3001` by default. If that port is busy and `PORT` is not explicitly set, it will try the next available port.

On macOS or Linux, if the local network requires the proxy running on `127.0.0.1:7892`, start with:

```bash
npm run dev:proxy
```

On Windows PowerShell, set proxy environment variables before starting:

```powershell
$env:HTTPS_PROXY="http://127.0.0.1:7892"
$env:HTTP_PROXY="http://127.0.0.1:7892"
npm run dev
```

## Windows quick start

```powershell
git clone https://github.com/liu8lxz-lab/2kimage.git
cd 2kimage
Copy-Item .env.example .env
notepad .env
npm run dev
```

Then open:

```text
http://localhost:3001
```

Check configuration:

```text
http://localhost:3001/api/config
```

`hasApiKey` should be `true`.

## Features

- Text to image
- Image to image with one or more reference images
- Preset, ratio-based, and custom sizes
- `png`, `jpeg`, and `webp` output
- Local generated file history under `outputs/`

## Notes

- Do not commit `.env`.
- Generated images are saved in `outputs/` and are intentionally ignored by Git.
- Node.js 20 or newer is required.
