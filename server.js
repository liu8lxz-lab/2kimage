import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "public");
const outputDir = path.join(__dirname, "outputs");

loadEnv(path.join(__dirname, ".env"));

const model = process.env.IMAGE_MODEL || "gpt-image-2";
const defaultPort = Number(process.env.PORT || process.env.APP_PORT || 3001);
const hasExplicitPort = Boolean(process.env.PORT || process.env.APP_PORT);

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"]
]);

const allowedFormats = new Set(["png", "jpeg", "webp"]);
const allowedQualities = new Set(["auto", "low", "medium", "high"]);
const openAIStreamPartialImages = 2;
const tenMinutesMs = 10 * 60 * 1000;

await mkdir(outputDir, { recursive: true });

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/config") {
      return sendJson(res, 200, {
        ok: true,
        model,
        hasApiKey: Boolean(process.env.OPENAI_API_KEY),
        maxUploadMb: 50
      });
    }

    if (req.method === "GET" && url.pathname === "/api/history") {
      return sendJson(res, 200, {
        ok: true,
        images: await listRecentImages(10)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/generate") {
      const body = await readJson(req);
      const payload = buildImagePayload(body);
      const result = await callOpenAI("/v1/images/generations", { json: payload });
      return sendJson(res, 200, await persistImages(result, payload.output_format || "png"));
    }

    if (req.method === "POST" && url.pathname === "/api/edit") {
      const parsed = await readMultipart(req);
      const request = buildEditRequest(parsed);
      const result = await callOpenAI("/v1/images/edits", { multipart: request });
      return sendJson(res, 200, await persistImages(result, request.outputFormat));
    }

    if (req.method === "GET" || req.method === "HEAD") {
      return serveStatic(url.pathname, res, req.method === "HEAD");
    }

    sendJson(res, 405, { ok: false, error: "Method not allowed" });
  } catch (error) {
    const status = Number(error.status || 500);
    sendJson(res, status, {
      ok: false,
      error: error.message || "Unexpected server error",
      requestId: error.requestId || null
    });
  }
});

server.requestTimeout = tenMinutesMs;
server.headersTimeout = tenMinutesMs + 5000;
server.keepAliveTimeout = 65000;
server.setTimeout(tenMinutesMs);

start(defaultPort);

function start(port) {
  server.listen(port, "0.0.0.0", () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`Image2 local tool running at http://localhost:${actualPort}`);
  });

  server.once("error", (error) => {
    if (error.code === "EADDRINUSE" && !hasExplicitPort && port < defaultPort + 20) {
      start(port + 1);
      return;
    }

    throw error;
  });
}

function loadEnv(envPath) {
  if (!existsSync(envPath)) {
    return;
  }

  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const index = line.indexOf("=");
    if (index === -1) {
      continue;
    }

    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

async function serveStatic(pathname, res, headOnly = false) {
  const cleanPath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const root = cleanPath.startsWith("/outputs/") ? __dirname : publicDir;
  const filePath = path.normalize(path.join(root, cleanPath));
  const allowedRoot = cleanPath.startsWith("/outputs/") ? outputDir : publicDir;

  if (!filePath.startsWith(allowedRoot)) {
    return sendText(res, 403, "Forbidden");
  }

  try {
    const file = await readFile(filePath);
    const type = mimeTypes.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(headOnly ? undefined : file);
  } catch {
    sendText(res, 404, "Not found");
  }
}

async function listRecentImages(limit) {
  const entries = await readdir(outputDir, { withFileTypes: true });
  const images = [];

  for (const entry of entries) {
    if (!entry.isFile() || !isOutputImage(entry.name)) {
      continue;
    }

    const filePath = path.join(outputDir, entry.name);
    const fileStat = await stat(filePath);
    images.push({
      url: `/outputs/${encodeURIComponent(entry.name)}`,
      fileName: entry.name,
      createdAt: fileStat.mtime.toISOString(),
      size: fileStat.size
    });
  }

  return images
    .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
    .slice(0, limit);
}

function isOutputImage(fileName) {
  return [".png", ".jpg", ".jpeg", ".webp"].includes(path.extname(fileName).toLowerCase());
}

async function readJson(req) {
  const raw = await readRequestBuffer(req, 2 * 1024 * 1024);
  if (!raw.length) {
    return {};
  }
  return JSON.parse(raw.toString("utf8"));
}

async function readMultipart(req) {
  const type = req.headers["content-type"] || "";
  const match = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!match) {
    throw httpError(400, "Missing multipart boundary");
  }

  const body = await readRequestBuffer(req, 80 * 1024 * 1024);
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  const parts = [];
  let cursor = body.indexOf(boundary);

  while (cursor !== -1) {
    cursor += boundary.length;
    if (body[cursor] === 45 && body[cursor + 1] === 45) {
      break;
    }
    if (body[cursor] === 13 && body[cursor + 1] === 10) {
      cursor += 2;
    }

    const headerEnd = body.indexOf("\r\n\r\n", cursor, "latin1");
    if (headerEnd === -1) {
      break;
    }

    const nextBoundary = body.indexOf(boundary, headerEnd + 4);
    if (nextBoundary === -1) {
      break;
    }

    const headers = body.slice(cursor, headerEnd).toString("latin1");
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] || "";
    const name = disposition.match(/name="([^"]+)"/i)?.[1];
    const filename = disposition.match(/filename="([^"]*)"/i)?.[1];
    const contentType = headers.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim() || "application/octet-stream";
    const contentEnd = body[nextBoundary - 2] === 13 && body[nextBoundary - 1] === 10
      ? nextBoundary - 2
      : nextBoundary;
    const data = body.slice(headerEnd + 4, contentEnd);

    if (name) {
      parts.push({
        name,
        filename,
        contentType,
        data,
        value: filename ? undefined : data.toString("utf8")
      });
    }

    cursor = nextBoundary;
  }

  return parts;
}

async function readRequestBuffer(req, limit) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw httpError(413, "Request body is too large");
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

function buildImagePayload(body) {
  const prompt = String(body.prompt || "").trim();
  if (!prompt) {
    throw httpError(400, "Prompt is required");
  }

  const outputFormat = normalizeOutputFormat(body.output_format);
  const payload = {
    model,
    prompt,
    size: normalizeSize(body.size),
    quality: normalizeQuality(body.quality),
    n: normalizeCount(body.n),
    output_format: outputFormat,
    stream: true,
    partial_images: openAIStreamPartialImages
  };

  const compression = normalizeCompression(body.output_compression, outputFormat);
  if (compression !== null) {
    payload.output_compression = compression;
  }

  return compactObject(payload);
}

function buildEditRequest(parts) {
  const prompt = getField(parts, "prompt").trim();
  if (!prompt) {
    throw httpError(400, "Prompt is required");
  }

  const images = parts.filter((part) => part.filename && part.name === "images");
  if (!images.length) {
    throw httpError(400, "At least one reference image is required");
  }

  const outputFormat = normalizeOutputFormat(getField(parts, "output_format"));
  const fields = {
    model,
    prompt,
    size: normalizeSize(getField(parts, "size")),
    quality: normalizeQuality(getField(parts, "quality")),
    n: String(normalizeCount(getField(parts, "n"))),
    output_format: outputFormat,
    stream: "true",
    partial_images: String(openAIStreamPartialImages)
  };

  const compression = normalizeCompression(getField(parts, "output_compression"), outputFormat);
  if (compression !== null) {
    fields.output_compression = String(compression);
  }

  return {
    fields,
    files: images.map((image) => ({
      fieldName: "image[]",
      fileName: image.filename || "reference.png",
      contentType: image.contentType || "application/octet-stream",
      data: image.data
    })),
    outputFormat
  };
}

async function callOpenAI(endpoint, options) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw httpError(500, "OPENAI_API_KEY is not configured. Copy .env.example to .env and add your key.");
  }

  if (getProxyUrl()) {
    return callOpenAIWithCurl(endpoint, options, apiKey);
  }

  let response;
  try {
    response = await fetch(`https://api.openai.com${endpoint}`, {
      method: "POST",
      ...buildFetchRequestOptions(options),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...buildFetchHeaders(options)
      }
    });
  } catch (error) {
    const detail = error.cause?.code || error.cause?.message || error.message || "network error";
    throw httpError(
      502,
      `OpenAI network request failed: ${detail}. If this network requires a local proxy, start with npm run dev:proxy.`
    );
  }

  const requestId = response.headers.get("x-request-id");
  const contentType = response.headers.get("content-type") || "";
  let data;

  try {
    data = response.ok && contentType.includes("text/event-stream")
      ? await readImageStream(response, endpoint)
      : contentType.includes("application/json")
        ? await response.json()
        : await response.text();
  } catch (error) {
    if (error.status) {
      throw error;
    }

    const detail = error.cause?.code || error.cause?.message || error.message || "stream error";
    throw httpError(
      502,
      `OpenAI stream failed: ${detail}. If this happens on 2K or high quality, retry once after confirming the proxy is stable.`
    );
  }

  if (!response.ok) {
    const message = typeof data === "object" && data?.error?.message
      ? data.error.message
      : `OpenAI request failed with HTTP ${response.status}`;
    const error = httpError(response.status, message);
    error.requestId = requestId;
    throw error;
  }

  return data;
}

function buildFetchRequestOptions(options) {
  if (options.json) {
    return {
      body: JSON.stringify(options.json)
    };
  }

  if (options.multipart) {
    return {
      body: toFormData(options.multipart)
    };
  }

  return {};
}

function buildFetchHeaders(options) {
  if (options.json) {
    return {
      "Content-Type": "application/json"
    };
  }

  return {};
}

function toFormData(request) {
  const form = new FormData();

  for (const [key, value] of Object.entries(request.fields)) {
    form.append(key, value);
  }

  for (const file of request.files) {
    const blob = new Blob([file.data], { type: file.contentType });
    form.append(file.fieldName, blob, file.fileName);
  }

  return form;
}

async function callOpenAIWithCurl(endpoint, options, apiKey) {
  const tempDir = options.multipart
    ? await mkdtemp(path.join(tmpdir(), "image2-openai-"))
    : null;

  try {
    const config = options.multipart
      ? await buildCurlMultipartConfig(endpoint, options.multipart, apiKey, tempDir)
      : buildCurlJsonConfig(endpoint, options.json, apiKey);
    const bodyText = await runCurl(config, endpoint);
    return bodyText.includes("event:")
      ? parseImageStreamText(bodyText, endpoint)
      : parseJsonBody(bodyText);
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}

function buildCurlJsonConfig(endpoint, body, apiKey) {
  return [
    `url = ${curlQuote(`https://api.openai.com${endpoint}`)}`,
    "request = POST",
    "no-buffer",
    "silent",
    "show-error",
    `max-time = ${Math.round(tenMinutesMs / 1000)}`,
    `header = ${curlQuote(`Authorization: Bearer ${apiKey}`)}`,
    `header = ${curlQuote("Content-Type: application/json")}`,
    `data = ${curlQuote(JSON.stringify(body))}`,
    `write-out = ${curlQuote("\n__IMAGE2_CURL_HTTP_CODE__:%{http_code}")}`
  ].join("\n");
}

async function buildCurlMultipartConfig(endpoint, request, apiKey, tempDir) {
  const lines = [
    `url = ${curlQuote(`https://api.openai.com${endpoint}`)}`,
    "request = POST",
    "no-buffer",
    "silent",
    "show-error",
    `max-time = ${Math.round(tenMinutesMs / 1000)}`,
    `header = ${curlQuote(`Authorization: Bearer ${apiKey}`)}`
  ];

  let index = 0;
  for (const [key, value] of Object.entries(request.fields)) {
    const fieldPath = path.join(tempDir, `field-${index}.txt`);
    await writeFile(fieldPath, value);
    lines.push(`form = ${curlQuote(`${key}=<${fieldPath}`)}`);
    index += 1;
  }

  for (const file of request.files) {
    const extension = path.extname(file.fileName) || ".img";
    const filePath = path.join(tempDir, `upload-${index}${extension}`);
    await writeFile(filePath, file.data);
    lines.push(`form = ${curlQuote(`${file.fieldName}=@${filePath};filename=${file.fileName};type=${file.contentType}`)}`);
    index += 1;
  }

  lines.push(`write-out = ${curlQuote("\n__IMAGE2_CURL_HTTP_CODE__:%{http_code}")}`);
  return lines.join("\n");
}

async function runCurl(config, endpoint) {
  const attempts = buildCurlAttempts();
  let lastError = "";

  for (const attempt of attempts) {
    const result = await runCurlAttempt(config, endpoint, attempt);
    if (result.ok) {
      return result.bodyText;
    }

    lastError = result.errorText;
    if (!result.retryable) {
      break;
    }
  }

  throw httpError(502, `OpenAI network request failed through curl: ${lastError || "curl transport failed"}.`);
}

function buildCurlAttempts() {
  const proxyUrl = getProxyUrl();
  const proxyAddress = proxyUrl.replace(/^https?:\/\//i, "");
  return [
    {
      name: "http1.1",
      args: ["--http1.1", "--proxy", proxyUrl, "--config", "-"]
    },
    {
      name: "http1.1-proxy1.0",
      args: ["--http1.1", "--proxy1.0", proxyAddress, "--config", "-"]
    }
  ];
}

async function runCurlAttempt(config, endpoint, attempt) {
  const child = spawn("curl", attempt.args, {
    stdio: ["pipe", "pipe", "pipe"]
  });
  const stdout = [];
  const stderr = [];
  let outputSize = 0;

  child.stdout.on("data", (chunk) => {
    outputSize += chunk.length;
    if (outputSize > 120 * 1024 * 1024) {
      child.kill();
      return;
    }
    stdout.push(chunk);
  });
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  child.stdin.end(config);

  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  const bodyWithStatus = Buffer.concat(stdout).toString("utf8");
  const errorText = Buffer.concat(stderr).toString("utf8").trim();
  const { bodyText, status } = splitCurlBodyAndStatus(bodyWithStatus);

  if (code !== 0) {
    if (bodyText.includes("event:")) {
      try {
        parseImageStreamText(bodyText, endpoint);
        return {
          ok: true,
          bodyText,
          errorText: "",
          retryable: false
        };
      } catch {
        // Preserve the original curl transport error when the partial stream has no final image.
      }
    }

    return {
      ok: false,
      bodyText,
      errorText: `${attempt.name}: ${errorText || `curl exited with ${code}`}`,
      retryable: (status === null || status === 0) && !bodyText.includes("event:")
    };
  }

  if (status === null) {
    return {
      ok: false,
      bodyText,
      errorText: `${attempt.name}: OpenAI curl response did not include an HTTP status.`,
      retryable: !bodyText.includes("event:")
    };
  }

  if (status < 200 || status >= 300) {
    const data = parseJsonBody(bodyText);
    const message = typeof data === "object" && data?.error?.message
      ? data.error.message
      : `OpenAI request failed with HTTP ${status}`;
    return {
      ok: false,
      bodyText,
      errorText: `${attempt.name}: ${message}`,
      retryable: false
    };
  }

  return {
    ok: true,
    bodyText,
    errorText: "",
    retryable: false
  };
}

function splitCurlBodyAndStatus(bodyWithStatus) {
  const marker = "\n__IMAGE2_CURL_HTTP_CODE__:";
  const markerIndex = bodyWithStatus.lastIndexOf(marker);
  if (markerIndex === -1) {
    return {
      bodyText: bodyWithStatus,
      status: null
    };
  }

  return {
    bodyText: bodyWithStatus.slice(0, markerIndex),
    status: Number(bodyWithStatus.slice(markerIndex + marker.length).trim())
  };
}

function parseImageStreamText(bodyText, endpoint) {
  const finalImages = [];
  const completedType = endpoint.includes("/images/edits")
    ? "image_edit.completed"
    : "image_generation.completed";
  consumeSseBuffer(`${bodyText.replace(/\r\n/g, "\n")}\n\n`, completedType, finalImages);

  if (!finalImages.length) {
    throw httpError(502, "OpenAI image stream finished without a completed image.");
  }

  return {
    data: finalImages
  };
}

function parseJsonBody(bodyText) {
  try {
    return JSON.parse(bodyText);
  } catch {
    return bodyText;
  }
}

function getProxyUrl() {
  return process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY || "";
}

function curlQuote(value) {
  return `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

async function readImageStream(response, endpoint) {
  if (!response.body) {
    throw httpError(502, "OpenAI returned an empty image stream.");
  }

  const completedType = endpoint.includes("/images/edits")
    ? "image_edit.completed"
    : "image_generation.completed";
  const decoder = new TextDecoder();
  const finalImages = [];
  let buffer = "";

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");
    buffer = consumeSseBuffer(buffer, completedType, finalImages);
  }

  buffer += decoder.decode();
  buffer = buffer.replace(/\r\n/g, "\n");
  consumeSseBuffer(`${buffer}\n\n`, completedType, finalImages);

  if (!finalImages.length) {
    throw httpError(502, "OpenAI image stream finished without a completed image.");
  }

  return {
    data: finalImages
  };
}

function consumeSseBuffer(buffer, completedType, finalImages) {
  let boundaryIndex = buffer.indexOf("\n\n");

  while (boundaryIndex !== -1) {
    const rawEvent = buffer.slice(0, boundaryIndex);
    buffer = buffer.slice(boundaryIndex + 2);
    handleSseEvent(rawEvent, completedType, finalImages);
    boundaryIndex = buffer.indexOf("\n\n");
  }

  return buffer;
}

function handleSseEvent(rawEvent, completedType, finalImages) {
  const event = parseSseEvent(rawEvent);
  if (!event) {
    return;
  }

  const type = event.data?.type || event.type;
  if (event.data?.error) {
    throw httpError(502, event.data.error.message || "OpenAI image stream returned an error.");
  }

  if (type === completedType && event.data?.b64_json) {
    finalImages.push({
      b64_json: event.data.b64_json,
      revised_prompt: event.data.revised_prompt || null
    });
  }
}

function parseSseEvent(rawEvent) {
  const lines = rawEvent.split("\n");
  const dataLines = [];
  let type = "";

  for (const line of lines) {
    if (line.startsWith("event:")) {
      type = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }

  if (!dataLines.length) {
    return null;
  }

  const dataText = dataLines.join("\n");
  if (dataText === "[DONE]") {
    return null;
  }

  return {
    type,
    data: JSON.parse(dataText)
  };
}

async function persistImages(result, outputFormat) {
  const images = Array.isArray(result?.data) ? result.data : [];
  const saved = [];
  const ext = outputFormat === "jpeg" ? "jpg" : outputFormat;

  for (let index = 0; index < images.length; index += 1) {
    const b64 = images[index]?.b64_json;
    if (!b64) {
      continue;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `${stamp}-${index + 1}.${ext}`;
    const filePath = path.join(outputDir, fileName);
    await writeFile(filePath, Buffer.from(b64, "base64"));
    saved.push({
      url: `/outputs/${fileName}`,
      fileName,
      revisedPrompt: images[index]?.revised_prompt || null
    });
  }

  return {
    ok: true,
    images: saved
  };
}

function normalizeSize(value) {
  const size = String(value || "2048x2048").trim().toLowerCase();
  if (size === "auto") {
    return "auto";
  }

  const match = size.match(/^(\d{2,4})x(\d{2,4})$/);
  if (!match) {
    throw httpError(400, "Size must be auto or WIDTHxHEIGHT");
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  const pixels = width * height;
  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);

  if (width % 16 !== 0 || height % 16 !== 0) {
    throw httpError(400, "Width and height must both be divisible by 16");
  }
  if (longEdge > 3840) {
    throw httpError(400, "Maximum edge length is 3840px");
  }
  if (longEdge / shortEdge > 3) {
    throw httpError(400, "Aspect ratio must not exceed 3:1");
  }
  if (pixels < 655360 || pixels > 8294400) {
    throw httpError(400, "Total pixels must be between 655,360 and 8,294,400");
  }

  return `${width}x${height}`;
}

function normalizeQuality(value) {
  const quality = String(value || "high").trim().toLowerCase();
  if (!allowedQualities.has(quality)) {
    throw httpError(400, "Invalid quality");
  }
  return quality;
}

function normalizeOutputFormat(value) {
  const format = String(value || "png").trim().toLowerCase();
  if (!allowedFormats.has(format)) {
    throw httpError(400, "Invalid output format");
  }
  return format;
}

function normalizeCompression(value, outputFormat) {
  if (outputFormat === "png" || value === undefined || value === null || value === "") {
    return null;
  }

  const compression = Number(value);
  if (!Number.isInteger(compression) || compression < 0 || compression > 100) {
    throw httpError(400, "Compression must be an integer from 0 to 100");
  }

  return compression;
}

function normalizeCount(value) {
  const count = Number(value || 1);
  if (!Number.isInteger(count) || count < 1 || count > 10) {
    throw httpError(400, "Image count must be between 1 and 10");
  }
  return count;
}

function getField(parts, name) {
  return parts.find((part) => part.name === name && part.value !== undefined)?.value || "";
}

function compactObject(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== null && entry !== ""));
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}
