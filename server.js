import { spawn } from "node:child_process";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "public");
const outputDir = path.join(__dirname, "outputs");
const pptJobDir = path.join(__dirname, "ppt-jobs");
const diagramJobDir = path.join(__dirname, "diagram-jobs");

loadEnv(path.join(__dirname, ".env"));

const model = process.env.IMAGE_MODEL || "gpt-image-2";
const host = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || process.env.APP_PORT || 3001);
const lanUrl = process.env.LAN_URL || `http://192.168.31.241:${port}`;
const accessCode = process.env.APP_ACCESS_CODE || "";
const authSecret = process.env.APP_AUTH_SECRET || process.env.OPENAI_API_KEY || "image2-local-tool";
const authCookieName = "image2_auth";
const authMaxAgeSeconds = 7 * 24 * 60 * 60;
const startedAt = new Date();
const codexBin = process.env.CODEX_BIN || "/Applications/Codex.app/Contents/Resources/codex";
const knightSkillPath = process.env.KNIGHT_IMAGE_TO_PPTX_SKILL || "/Users/a682/.codex/skills/knight-imagetopptx-skill/SKILL.md";
const imagegenSkillPath = process.env.IMAGEGEN_SKILL || "/Users/a682/.codex/skills/.system/imagegen/SKILL.md";
const maxPptUploadBytes = Number(process.env.PPT_MAX_UPLOAD_MB || 50) * 1024 * 1024;
const maxDiagramInputChars = Number(process.env.DIAGRAM_MAX_INPUT_CHARS || 60000);
const diagramCodexModel = process.env.DIAGRAM_CODEX_MODEL || "";
const diagramImageRetryCount = Math.max(1, Number(process.env.DIAGRAM_IMAGE_RETRY_COUNT || 4));
const diagramImageRetryBaseMs = Math.max(1000, Number(process.env.DIAGRAM_IMAGE_RETRY_BASE_MS || 5000));
const diagramImageApiStream = parseBooleanEnv(process.env.DIAGRAM_IMAGE_API_STREAM, true);
const pptRuntimeDir = resolveProjectPath(process.env.PPT_RUNTIME_DIR || ".ppt-runtime");
const pptPythonPath = resolveProjectPath(process.env.PPT_PYTHON || path.join(pptRuntimeDir, "venv", "bin", "python"));
const pptPycacheDir = resolveProjectPath(process.env.PPT_PYCACHE_DIR || path.join(pptRuntimeDir, "pycache"));
const pptRuntimeCacheMs = 30 * 1000;
const imageJobMaxAgeMs = 2 * 60 * 60 * 1000;
let activePptJobId = null;
let activeDiagramJobId = null;
let pptRuntimeCache = null;
const imageJobs = new Map();

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".log", "text/plain; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"]
]);

const allowedFormats = new Set(["png", "jpeg", "webp"]);
const allowedQualities = new Set(["auto", "low", "medium", "high"]);
const allowedPptImageTypes = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"]
]);
const allowedDiagramTypes = new Map([
  ["technical-roadmap", "技术路线图"],
  ["scientific-hypothesis", "科学假说图"]
]);
const allowedDiagramRenderModes = new Map([
  ["image_gen", "Codex image_gen"],
  ["api", "OpenAI Images API"]
]);
const downloadableArtifactExtensions = new Set([".pptx", ".png", ".jpg", ".jpeg", ".webp", ".json", ".md", ".txt", ".log"]);
const openAIStreamPartialImages = 2;
const tenMinutesMs = 10 * 60 * 1000;

await mkdir(outputDir, { recursive: true });
await mkdir(pptJobDir, { recursive: true });
await mkdir(diagramJobDir, { recursive: true });
await markInterruptedPptJobs();
await markInterruptedDiagramJobs();

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/config") {
      const pptRuntime = await getPptRuntimeStatus();
      return sendJson(res, 200, {
        ok: true,
        model,
        lanUrl,
        hasApiKey: Boolean(process.env.OPENAI_API_KEY),
        usesProxy: Boolean(getProxyUrl()),
        requiresAuth: Boolean(accessCode),
        authenticated: isAuthorized(req),
        maxUploadMb: 50,
        canRunPptJobs: isLocalRequest(req),
        pptJobsEnabled: existsSync(knightSkillPath),
        pptRuntime: toPptRuntimeClient(pptRuntime, isLocalRequest(req)),
        maxPptUploadMb: Math.round(maxPptUploadBytes / 1024 / 1024),
        canRunDiagramJobs: isLocalRequest(req),
        diagramJobsEnabled: isDiagramRunnerReady(),
        diagramImageGenEnabled: isDiagramImageGenReady(),
        diagramApiEnabled: isDiagramApiReady(),
        maxDiagramInputChars
      });
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      const pptRuntime = await getPptRuntimeStatus();
      return sendJson(res, 200, {
        ok: true,
        model,
        host,
        port,
        lanUrl,
        startedAt: startedAt.toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        hasApiKey: Boolean(process.env.OPENAI_API_KEY),
        usesProxy: Boolean(getProxyUrl()),
        requiresAuth: Boolean(accessCode),
        canRunPptJobs: isLocalRequest(req),
        pptJobsEnabled: existsSync(knightSkillPath),
        pptRuntime: toPptRuntimeClient(pptRuntime, isLocalRequest(req)),
        activePptJobId,
        canRunDiagramJobs: isLocalRequest(req),
        diagramJobsEnabled: isDiagramRunnerReady(),
        diagramImageGenEnabled: isDiagramImageGenReady(),
        diagramApiEnabled: isDiagramApiReady(),
        activeDiagramJobId,
        maxDiagramInputChars
      });
    }

    if (req.method === "POST" && url.pathname === "/api/login") {
      const body = await readJson(req);
      if (!accessCode) {
        if (isLocalRequest(req)) {
          return sendJson(res, 200, { ok: true, authenticated: true });
        }

        throw httpError(403, "APP_ACCESS_CODE is not configured. LAN access is locked until an access code is set.");
      }

      if (String(body.code || "") !== accessCode) {
        throw httpError(401, "Invalid access code");
      }

      setAuthCookie(res);
      return sendJson(res, 200, { ok: true, authenticated: true });
    }

    if (req.method === "GET" && url.pathname === "/api/history") {
      requireAuth(req);
      return sendJson(res, 200, {
        ok: true,
        images: await listRecentImages(10)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/generate/jobs") {
      requireAuth(req);
      const body = await readJson(req);
      const payload = buildImagePayload(body);
      const job = createImageJob("generate", async () => {
        const result = await callOpenAI("/v1/images/generations", { json: payload });
        return persistImages(result, payload.output_format || "png", {
          mode: "generate",
          prompt: payload.prompt,
          size: payload.size,
          quality: payload.quality,
          outputFormat: payload.output_format || "png"
        });
      });
      return sendJson(res, 202, {
        ok: true,
        job: toImageJobClient(job)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/edit/jobs") {
      requireAuth(req);
      const parsed = await readMultipart(req);
      const request = buildEditRequest(parsed);
      const job = createImageJob("edit", async () => {
        const result = await callOpenAI("/v1/images/edits", { multipart: request });
        return persistImages(result, request.outputFormat, {
          mode: "edit",
          prompt: request.fields.prompt,
          size: request.fields.size,
          quality: request.fields.quality,
          outputFormat: request.outputFormat
        });
      });
      return sendJson(res, 202, {
        ok: true,
        job: toImageJobClient(job)
      });
    }

    const imageJobId = matchImageJobRoute(url.pathname);
    if (req.method === "GET" && imageJobId) {
      requireAuth(req);
      const job = imageJobs.get(imageJobId);
      if (!job) {
        throw httpError(404, "Image job not found or expired");
      }
      return sendJson(res, 200, {
        ok: true,
        job: toImageJobClient(job)
      });
    }

    if (req.method === "POST" && url.pathname === "/api/ppt/jobs") {
      requireAuth(req);
      const parsed = await readMultipart(req, 80 * 1024 * 1024);
      return sendJson(res, 201, {
        ok: true,
        job: await createPptJob(parsed)
      });
    }

    if (req.method === "GET" && url.pathname === "/api/ppt/jobs") {
      requireAuth(req);
      return sendJson(res, 200, {
        ok: true,
        jobs: await listPptJobs()
      });
    }

    if (req.method === "GET" && url.pathname === "/api/ppt/preflight") {
      requireAuth(req);
      const pptRuntime = await getPptRuntimeStatus({ force: true });
      return sendJson(res, 200, {
        ok: true,
        pptRuntime: toPptRuntimeClient(pptRuntime, isLocalRequest(req))
      });
    }

    const pptJobRoute = matchPptJobRoute(url.pathname);
    if (pptJobRoute) {
      requireAuth(req);
      return await handlePptJobRoute(req, res, pptJobRoute);
    }

    if (req.method === "POST" && url.pathname === "/api/diagram/jobs") {
      requireAuth(req);
      const body = await readJson(req);
      return sendJson(res, 201, {
        ok: true,
        job: await createDiagramJob(body)
      });
    }

    if (req.method === "GET" && url.pathname === "/api/diagram/jobs") {
      requireAuth(req);
      return sendJson(res, 200, {
        ok: true,
        jobs: await listDiagramJobs()
      });
    }

    const diagramJobRoute = matchDiagramJobRoute(url.pathname);
    if (diagramJobRoute) {
      requireAuth(req);
      return await handleDiagramJobRoute(req, res, diagramJobRoute);
    }

    if (req.method === "POST" && url.pathname === "/api/generate") {
      requireAuth(req);
      const body = await readJson(req);
      const payload = buildImagePayload(body);
      const result = await callOpenAI("/v1/images/generations", { json: payload });
      return sendJson(res, 200, await persistImages(result, payload.output_format || "png", {
        mode: "generate",
        prompt: payload.prompt,
        size: payload.size,
        quality: payload.quality,
        outputFormat: payload.output_format || "png"
      }));
    }

    if (req.method === "POST" && url.pathname === "/api/edit") {
      requireAuth(req);
      const parsed = await readMultipart(req);
      const request = buildEditRequest(parsed);
      const result = await callOpenAI("/v1/images/edits", { multipart: request });
      return sendJson(res, 200, await persistImages(result, request.outputFormat, {
        mode: "edit",
        prompt: request.fields.prompt,
        size: request.fields.size,
        quality: request.fields.quality,
        outputFormat: request.outputFormat
      }));
    }

    if (req.method === "GET" || req.method === "HEAD") {
      return await serveStatic(url.pathname, res, req.method === "HEAD", req);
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

installProcessGuards();
start(port);

function start(listenPort) {
  if (!accessCode && isPublicHost(host)) {
    console.warn("APP_ACCESS_CODE is not configured. LAN clients will be blocked until an access code is set.");
  }

  server.listen(listenPort, host, () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : listenPort;
    console.log(`Image2 local tool running at http://localhost:${actualPort}`);
    console.log(`LAN access URL: ${lanUrl}`);
  });

  server.once("error", (error) => {
    throw error;
  });
}

function installProcessGuards() {
  process.on("uncaughtException", (error) => {
    console.error("Uncaught exception:", error);
    shutdown(1);
  });

  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
    shutdown(1);
  });

  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGINT", () => shutdown(0));
}

function shutdown(code) {
  server.close(() => {
    process.exit(code);
  });

  setTimeout(() => process.exit(code), 5000).unref();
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

async function serveStatic(pathname, res, headOnly = false, req = null) {
  const cleanPath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  if (cleanPath.startsWith("/outputs/")) {
    requireAuth(req);
  }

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

function matchImageJobRoute(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length === 3 && parts[0] === "api" && parts[1] === "image-jobs") {
    return parts[2];
  }
  return null;
}

function createImageJob(mode, runner) {
  cleanupImageJobs();
  const now = new Date().toISOString();
  const job = {
    id: randomUUID(),
    mode,
    status: "running",
    createdAt: now,
    updatedAt: now,
    images: [],
    error: null,
    requestId: null
  };
  imageJobs.set(job.id, job);

  setTimeout(() => {
    void runImageJob(job.id, runner);
  }, 0);

  return job;
}

async function runImageJob(id, runner) {
  if (!imageJobs.has(id)) {
    return;
  }

  try {
    const result = await runner();
    updateImageJob(id, {
      status: "completed",
      images: result.images || [],
      error: null,
      requestId: null
    });
  } catch (error) {
    updateImageJob(id, {
      status: "failed",
      images: [],
      error: error.message || "Image generation failed",
      requestId: error.requestId || null
    });
  }
}

function updateImageJob(id, patch) {
  const job = imageJobs.get(id);
  if (!job) {
    return;
  }

  imageJobs.set(id, {
    ...job,
    ...patch,
    updatedAt: new Date().toISOString()
  });
}

function cleanupImageJobs() {
  const now = Date.now();
  for (const [id, job] of imageJobs) {
    if (job.status !== "running" && now - Date.parse(job.createdAt) > imageJobMaxAgeMs) {
      imageJobs.delete(id);
    }
  }
}

function toImageJobClient(job) {
  return {
    id: job.id,
    mode: job.mode,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    images: job.images || [],
    error: job.error,
    requestId: job.requestId || null
  };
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
    const metadata = await readImageMetadata(entry.name);
    const createdAt = metadata.createdAt || fileStat.mtime.toISOString();
    images.push({
      url: `/outputs/${encodeURIComponent(entry.name)}`,
      fileName: entry.name,
      createdAt,
      size: fileStat.size,
      prompt: metadata.prompt,
      revisedPrompt: metadata.revisedPrompt,
      mode: metadata.mode,
      imageSize: metadata.size,
      quality: metadata.quality,
      outputFormat: metadata.outputFormat
    });
  }

  return images
    .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
    .slice(0, limit);
}

function isOutputImage(fileName) {
  return [".png", ".jpg", ".jpeg", ".webp"].includes(path.extname(fileName).toLowerCase());
}

async function readImageMetadata(fileName) {
  try {
    const raw = await readFile(path.join(outputDir, getMetadataFileName(fileName)), "utf8");
    return {
      prompt: null,
      revisedPrompt: null,
      mode: null,
      size: null,
      quality: null,
      outputFormat: null,
      createdAt: null,
      ...JSON.parse(raw)
    };
  } catch {
    return {
      prompt: null,
      revisedPrompt: null,
      mode: null,
      size: null,
      quality: null,
      outputFormat: null,
      createdAt: null
    };
  }
}

function getMetadataFileName(fileName) {
  const extension = path.extname(fileName);
  return `${fileName.slice(0, -extension.length)}.meta.json`;
}

function matchPptJobRoute(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "api" || parts[1] !== "ppt" || parts[2] !== "jobs" || !parts[3]) {
    return null;
  }

  return {
    id: decodeURIComponent(parts[3]),
    action: parts[4] ? decodeURIComponent(parts[4]) : "",
    name: parts[5] ? decodeURIComponent(parts.slice(5).join("/")) : ""
  };
}

async function handlePptJobRoute(req, res, route) {
  if (req.method === "GET" && !route.action) {
    return sendJson(res, 200, {
      ok: true,
      job: await getPptJobDetail(route.id)
    });
  }

  if (req.method === "POST" && route.action === "run" && !route.name) {
    requireLocalPptRunner(req);
    return sendJson(res, 202, {
      ok: true,
      job: await startPptJob(route.id)
    });
  }

  if (req.method === "GET" && route.action === "download" && route.name) {
    return await sendPptArtifact(res, route.id, route.name);
  }

  return sendJson(res, 404, { ok: false, error: "PPT job route not found" });
}

async function createPptJob(parts) {
  const title = normalizeJobText(getField(parts, "title"), "未命名图片转 PPT 任务", 120);
  const notes = normalizeJobText(getField(parts, "notes"), "", 2000);
  const images = parts.filter((part) => part.filename && part.name === "image");

  if (images.length !== 1) {
    throw httpError(400, "Exactly one source image is required.");
  }

  const image = images[0];
  if (image.data.length > maxPptUploadBytes) {
    throw httpError(413, `Image is too large. Maximum is ${Math.round(maxPptUploadBytes / 1024 / 1024)}MB.`);
  }

  const imageType = detectUploadedImage(image);
  if (!imageType) {
    throw httpError(400, "Only PNG, JPEG, or WebP images are supported.");
  }

  const createdAt = new Date().toISOString();
  const stamp = createdAt.replace(/[:.]/g, "-");
  const id = `ppt-${stamp}-${randomUUID().slice(0, 8)}`;
  const jobDir = getPptJobDir(id);
  const sourceDir = path.join(jobDir, "source");
  const runDir = path.join(jobDir, "run");
  const artifactsDir = path.join(jobDir, "artifacts");
  const fileName = `source.${imageType.ext}`;

  await mkdir(sourceDir, { recursive: true });
  await mkdir(runDir, { recursive: true });
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(path.join(sourceDir, fileName), image.data);

  const job = {
    id,
    title,
    notes,
    status: "pending_review",
    createdAt,
    updatedAt: createdAt,
    source: {
      fileName,
      originalName: normalizeJobText(image.filename || fileName, fileName, 180),
      contentType: imageType.contentType,
      size: image.data.length
    },
    run: null,
    artifacts: [],
    mainPptx: null,
    preview: null,
    error: null
  };

  await savePptJob(job);
  return toPptJobClient(job);
}

async function listPptJobs() {
  const entries = await readdir(pptJobDir, { withFileTypes: true });
  const jobs = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    try {
      jobs.push(toPptJobClient(await loadPptJob(entry.name)));
    } catch {
      // Ignore partially written or unrelated directories.
    }
  }

  return jobs.sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
}

async function getPptJobDetail(id) {
  const job = await loadPptJob(id);
  const logTail = await readPptJobLogTail(id);
  return toPptJobClient({ ...job, logTail });
}

async function startPptJob(id) {
  if (activePptJobId) {
    throw httpError(409, `Another PPT job is running: ${activePptJobId}`);
  }

  const job = await loadPptJob(id);
  if (!["pending_review", "failed"].includes(job.status)) {
    throw httpError(409, `Job cannot be run while status is ${job.status}.`);
  }

  const startedAt = new Date().toISOString();
  const startingJob = {
    ...job,
    status: "running",
    updatedAt: startedAt,
    error: null,
    artifacts: [],
    mainPptx: null,
    preview: null,
    run: {
      startedAt,
      endedAt: null,
      exitCode: null
    }
  };

  await savePptJob(startingJob);
  activePptJobId = id;
  void runPptJob(startingJob).finally(() => {
    activePptJobId = null;
  });

  return toPptJobClient(startingJob);
}

async function runPptJob(job) {
  const jobDir = getPptJobDir(job.id);
  const runDir = path.join(jobDir, "run");
  const artifactsDir = path.join(jobDir, "artifacts");
  const logPath = path.join(jobDir, "codex.log");
  const finalMessagePath = path.join(runDir, "final-message.txt");
  const promptPath = path.join(runDir, "prompt.txt");
  const preflightPath = path.join(artifactsDir, "ppt-runtime-preflight.json");
  const sourcePath = path.join(jobDir, "source", job.source.fileName);
  const startedAt = new Date().toISOString();

  await mkdir(runDir, { recursive: true });
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(logPath, "");
  await writeFile(finalMessagePath, "");

  const pptRuntime = await getPptRuntimeStatus({ force: true });
  const pptRuntimeClient = toPptRuntimeClient(pptRuntime, true);
  await writeFile(preflightPath, `${JSON.stringify(pptRuntimeClient, null, 2)}\n`);

  if (!pptRuntime.ready) {
    const endedAt = new Date().toISOString();
    const artifacts = await scanPptArtifacts(job.id);
    const error = `PPT runtime is not ready: ${pptRuntime.summary}. Run npm run ppt:setup, then npm run service:restart.`;
    await writeFile(logPath, `[${startedAt}] PPT runtime preflight failed\n${JSON.stringify(pptRuntimeClient, null, 2)}\n`);
    await savePptJob({
      ...job,
      status: "failed",
      updatedAt: endedAt,
      error,
      artifacts,
      mainPptx: null,
      preview: null,
      run: {
        startedAt,
        endedAt,
        exitCode: null,
        runtime: pptRuntimeClient
      }
    });
    return;
  }

  const prompt = buildPptCodexPrompt(job, sourcePath, artifactsDir, pptRuntime);
  await writeFile(promptPath, prompt);

  await savePptJob({
    ...job,
    status: "running",
    updatedAt: startedAt,
    error: null,
    artifacts: [],
    mainPptx: null,
    preview: null,
    run: {
      startedAt,
      endedAt: null,
      exitCode: null,
      runtime: pptRuntimeClient,
      promptPath: path.relative(jobDir, promptPath),
      finalMessagePath: path.relative(jobDir, finalMessagePath)
    }
  });

  const args = [
    "exec",
    "-C", jobDir,
    "--sandbox", "workspace-write",
    "--image", sourcePath,
    "--output-last-message", finalMessagePath,
    "-"
  ];

  const child = spawn(codexBin, args, {
    cwd: jobDir,
    env: buildPptRunnerEnv(pptRuntime),
    shell: false,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const logStream = createWriteStream(logPath, { flags: "a" });
  logStream.write(`[${startedAt}] codex ${args.join(" ")}\n`);
  logStream.write(`[${startedAt}] PPT runtime ${pptRuntime.summary}\n`);
  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });
  child.stdin.end(prompt);

  const exitCode = await new Promise((resolve) => {
    child.on("error", (error) => {
      logStream.write(`\n[spawn error] ${error.message}\n`);
      resolve(127);
    });
    child.on("close", resolve);
  });
  const endedAt = new Date().toISOString();
  logStream.write(`\n[${endedAt}] codex exited with ${exitCode}\n`);
  logStream.end();

  let latest = await loadPptJob(job.id);
  if (exitCode === 0) {
    latest = await finalizePptJobArtifacts({
      ...latest,
      status: "completed",
      updatedAt: endedAt,
      error: null,
      run: {
        ...(latest.run || {}),
        endedAt,
        exitCode
      }
    });
  } else {
    latest = {
      ...latest,
      status: "failed",
      updatedAt: endedAt,
      error: `Codex exited with code ${exitCode}. See codex.log for details.`,
      run: {
        ...(latest.run || {}),
        endedAt,
        exitCode
      }
    };
  }

  await savePptJob(latest);
}

async function finalizePptJobArtifacts(job) {
  let artifacts = await scanPptArtifacts(job.id);
  const mainPptx = artifacts.find((artifact) => artifact.kind === "pptx")?.name || null;
  let preview = pickPptPreview(artifacts);

  if (mainPptx && !preview) {
    await renderPptPreview(job.id, mainPptx);
    artifacts = await scanPptArtifacts(job.id);
    preview = pickPptPreview(artifacts);
  }

  return {
    ...job,
    artifacts,
    mainPptx,
    preview
  };
}

async function renderPptPreview(id, pptxName) {
  const jobDir = getPptJobDir(id);
  const artifactsDir = path.join(jobDir, "artifacts");
  const pptxPath = path.join(artifactsDir, pptxName);
  const child = spawn("qlmanage", ["-t", "-s", "1920", "-o", artifactsDir, pptxPath], {
    cwd: jobDir,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.stderr.on("data", (chunk) => chunks.push(chunk));
  const code = await new Promise((resolve) => {
    child.on("error", () => resolve(127));
    child.on("close", resolve);
  });

  if (code !== 0) {
    await appendFile(path.join(jobDir, "codex.log"), `\n[preview render] qlmanage failed with ${code}\n${Buffer.concat(chunks).toString("utf8")}\n`);
  }
}

async function sendPptArtifact(res, id, artifactName) {
  const job = await loadPptJob(id);
  const safeName = path.basename(artifactName);
  if (safeName !== artifactName || !downloadableArtifactExtensions.has(path.extname(safeName).toLowerCase())) {
    throw httpError(404, "Artifact not found");
  }

  const artifacts = job.artifacts?.length ? job.artifacts : await scanPptArtifacts(id);
  if (!artifacts.some((artifact) => artifact.name === safeName)) {
    throw httpError(404, "Artifact not found");
  }

  const filePath = path.join(getPptJobDir(id), "artifacts", safeName);
  const file = await readFile(filePath);
  const type = mimeTypes.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Disposition": `attachment; filename="${encodeURIComponent(safeName)}"`,
    "Cache-Control": "no-store"
  });
  res.end(file);
}

async function scanPptArtifacts(id) {
  const artifactsDir = path.join(getPptJobDir(id), "artifacts");
  const entries = await readdir(artifactsDir, { withFileTypes: true });
  const artifacts = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (!downloadableArtifactExtensions.has(ext)) {
      continue;
    }

    const fileStat = await stat(path.join(artifactsDir, entry.name));
    artifacts.push({
      name: entry.name,
      kind: classifyPptArtifact(entry.name),
      size: fileStat.size,
      url: `/api/ppt/jobs/${encodeURIComponent(id)}/download/${encodeURIComponent(entry.name)}`
    });
  }

  return artifacts.sort((left, right) => left.name.localeCompare(right.name));
}

function classifyPptArtifact(name) {
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  if (ext === ".pptx") {
    return "pptx";
  }
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
    return lower.includes("preview") || lower.includes("render") || lower.includes("thumbnail") ? "preview" : "image";
  }
  if (lower.includes("execution_report")) {
    return "execution_report";
  }
  if (lower.includes("manifest")) {
    return "manifest";
  }
  if (lower.includes("text_fit")) {
    return "text_fit";
  }
  if (lower.includes("runtime") || lower.includes("preflight")) {
    return "preflight";
  }
  if (ext === ".json") {
    return "json";
  }
  return "artifact";
}

function pickPptPreview(artifacts) {
  return artifacts.find((artifact) => artifact.kind === "preview")?.name
    || artifacts.find((artifact) => artifact.kind === "image")?.name
    || null;
}

async function readPptJobLogTail(id) {
  try {
    const raw = await readFile(path.join(getPptJobDir(id), "codex.log"), "utf8");
    return raw.slice(-12000);
  } catch {
    return "";
  }
}

async function markInterruptedPptJobs() {
  try {
    const entries = await readdir(pptJobDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      try {
        const job = await loadPptJob(entry.name);
        if (job.status === "running") {
          const now = new Date().toISOString();
          await savePptJob({
            ...job,
            status: "failed",
            updatedAt: now,
            error: "Server restarted while this job was running.",
            run: {
              ...(job.run || {}),
              endedAt: now,
              exitCode: null
            }
          });
        }
      } catch {
        // Skip malformed job directories.
      }
    }
  } catch {
    // No jobs exist yet.
  }
}

async function loadPptJob(id) {
  validatePptJobId(id);
  const raw = await readFile(path.join(getPptJobDir(id), "job.json"), "utf8");
  return JSON.parse(raw);
}

async function savePptJob(job) {
  validatePptJobId(job.id);
  await writeFile(path.join(getPptJobDir(job.id), "job.json"), `${JSON.stringify(job, null, 2)}\n`);
}

function getPptJobDir(id) {
  validatePptJobId(id);
  return path.join(pptJobDir, id);
}

function validatePptJobId(id) {
  if (!/^ppt-[0-9TZA-Z-]+-[a-f0-9-]{8}$/i.test(String(id || ""))) {
    throw httpError(404, "PPT job not found");
  }
}

function detectUploadedImage(part) {
  const contentType = String(part.contentType || "").toLowerCase();
  if (allowedPptImageTypes.has(contentType)) {
    return {
      contentType,
      ext: allowedPptImageTypes.get(contentType)
    };
  }

  const data = part.data;
  if (data.length >= 12 && data[0] === 0x89 && data.slice(1, 4).toString("ascii") === "PNG") {
    return { contentType: "image/png", ext: "png" };
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { contentType: "image/jpeg", ext: "jpg" };
  }
  if (data.length >= 12 && data.slice(0, 4).toString("ascii") === "RIFF" && data.slice(8, 12).toString("ascii") === "WEBP") {
    return { contentType: "image/webp", ext: "webp" };
  }
  return null;
}

function normalizeJobText(value, fallback, maxLength) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return (text || fallback).slice(0, maxLength);
}

function toPptJobClient(job) {
  return {
    id: job.id,
    title: job.title,
    notes: job.notes,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    source: job.source,
    run: job.run,
    runtime: job.run?.runtime || null,
    artifacts: job.artifacts || [],
    mainPptx: job.mainPptx,
    preview: job.preview,
    error: job.error,
    logTail: job.logTail || ""
  };
}

function matchDiagramJobRoute(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "api" || parts[1] !== "diagram" || parts[2] !== "jobs" || !parts[3]) {
    return null;
  }

  return {
    id: decodeURIComponent(parts[3]),
    action: parts[4] ? decodeURIComponent(parts[4]) : "",
    name: parts[5] ? decodeURIComponent(parts.slice(5).join("/")) : ""
  };
}

async function handleDiagramJobRoute(req, res, route) {
  if (req.method === "GET" && !route.action) {
    return sendJson(res, 200, {
      ok: true,
      job: await getDiagramJobDetail(route.id)
    });
  }

  if (req.method === "POST" && route.action === "run" && !route.name) {
    requireLocalDiagramRunner(req);
    return sendJson(res, 202, {
      ok: true,
      job: await startDiagramJob(route.id)
    });
  }

  if (req.method === "GET" && route.action === "download" && route.name) {
    return await sendDiagramArtifact(res, route.id, route.name);
  }

  return sendJson(res, 404, { ok: false, error: "Diagram job route not found" });
}

async function createDiagramJob(body) {
  const diagramType = normalizeDiagramType(body.diagramType || body.type);
  const diagramTypeLabel = allowedDiagramTypes.get(diagramType);
  const renderMode = normalizeDiagramRenderMode(body.renderMode || body.renderer, "image_gen");
  const renderModeLabel = allowedDiagramRenderModes.get(renderMode);
  const title = normalizeJobText(body.title, `${diagramTypeLabel}任务`, 120);
  const content = normalizeDiagramInput(body.content || body.input || body.researchContent);
  const notes = normalizeMultilineText(body.notes, "", 4000);
  const apiSize = renderMode === "api"
    ? normalizeSize(body.size || body.diagramSize || "2048x1152")
    : "image_gen_default";
  const apiQuality = renderMode === "api"
    ? normalizeQuality(body.quality || body.diagramQuality || "high")
    : "image_gen_default";
  const createdAt = new Date().toISOString();
  const stamp = createdAt.replace(/[:.]/g, "-");
  const id = `diagram-${stamp}-${randomUUID().slice(0, 8)}`;
  const jobDir = getDiagramJobDir(id);
  const sourceDir = path.join(jobDir, "source");
  const runDir = path.join(jobDir, "run");
  const artifactsDir = path.join(jobDir, "artifacts");

  await mkdir(sourceDir, { recursive: true });
  await mkdir(runDir, { recursive: true });
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(path.join(sourceDir, "input.txt"), content);

  const job = {
    id,
    title,
    diagramType,
    diagramTypeLabel,
    notes,
    status: "pending_review",
    createdAt,
    updatedAt: createdAt,
    source: {
      fileName: "input.txt",
      charCount: content.length,
      preview: content.slice(0, 260)
    },
    settings: {
      renderMode,
      renderModeLabel,
      size: apiSize,
      quality: apiQuality,
      textPolicy: "complete_labels",
      languageStrategy: "zh-analysis-en-prompt",
      variantCount: 3
    },
    run: null,
    artifacts: [],
    previews: [],
    planner: null,
    review: null,
    report: null,
    bestVariant: null,
    error: null
  };

  await saveDiagramJob(job);
  return toDiagramJobClient(job);
}

async function listDiagramJobs() {
  const entries = await readdir(diagramJobDir, { withFileTypes: true });
  const jobs = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    try {
      jobs.push(toDiagramJobClient(await loadDiagramJob(entry.name)));
    } catch {
      // Ignore partially written or unrelated directories.
    }
  }

  return jobs.sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
}

async function getDiagramJobDetail(id) {
  const job = await loadDiagramJob(id);
  const logTail = await readDiagramJobLogTail(id);
  return toDiagramJobClient({ ...job, logTail });
}

async function startDiagramJob(id) {
  if (activeDiagramJobId) {
    throw httpError(409, `Another diagram job is running: ${activeDiagramJobId}`);
  }

  const job = await loadDiagramJob(id);
  assertDiagramRunnerReady(job);
  if (!["pending_review", "failed"].includes(job.status)) {
    throw httpError(409, `Job cannot be run while status is ${job.status}.`);
  }

  const startedAt = new Date().toISOString();
  const renderMode = getDiagramRenderMode(job);
  const startingJob = {
    ...job,
    settings: {
      ...(job.settings || {}),
      renderMode,
      renderModeLabel: getDiagramRenderModeLabel(renderMode),
      size: getDiagramSettingText(job, "size"),
      quality: getDiagramSettingText(job, "quality")
    },
    status: "running",
    updatedAt: startedAt,
    error: null,
    artifacts: [],
    previews: [],
    planner: null,
    review: null,
    report: null,
    bestVariant: null,
    run: {
      startedAt,
      endedAt: null,
      exitCode: null
    }
  };

  await saveDiagramJob(startingJob);
  activeDiagramJobId = id;
  void runDiagramJob(startingJob).finally(() => {
    activeDiagramJobId = null;
  });

  return toDiagramJobClient(startingJob);
}

async function runDiagramJob(job) {
  const jobDir = getDiagramJobDir(job.id);
  const runDir = path.join(jobDir, "run");
  const artifactsDir = path.join(jobDir, "artifacts");
  const logPath = path.join(jobDir, "codex.log");
  const plannerFinalMessagePath = path.join(runDir, "planner-final-message.txt");
  const reviewFinalMessagePath = path.join(runDir, "final-message.txt");
  const plannerPromptPath = path.join(runDir, "planner-prompt.txt");
  const reviewPromptPath = path.join(runDir, "review-prompt.txt");
  const inputPath = path.join(jobDir, "source", job.source.fileName);
  const startedAt = new Date().toISOString();
  const renderMode = getDiagramRenderMode(job);

  await mkdir(runDir, { recursive: true });
  await rm(artifactsDir, { recursive: true, force: true });
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(logPath, "");
  await writeFile(plannerFinalMessagePath, "");
  await writeFile(reviewFinalMessagePath, "");

  await saveDiagramJob({
    ...job,
    settings: {
      ...(job.settings || {}),
      renderMode,
      renderModeLabel: getDiagramRenderModeLabel(renderMode),
      size: getDiagramSettingText(job, "size"),
      quality: getDiagramSettingText(job, "quality")
    },
    status: "running",
    updatedAt: startedAt,
    error: null,
    artifacts: [],
    previews: [],
    planner: null,
    review: null,
    report: null,
    bestVariant: null,
    run: {
      startedAt,
      endedAt: null,
      exitCode: null,
      plannerExitCode: null,
      imageGenExitCode: null,
      reviewExitCode: null,
      renderMode,
      promptPath: path.relative(jobDir, plannerPromptPath),
      plannerPromptPath: path.relative(jobDir, plannerPromptPath),
      reviewPromptPath: path.relative(jobDir, reviewPromptPath),
      plannerFinalMessagePath: path.relative(jobDir, plannerFinalMessagePath),
      finalMessagePath: path.relative(jobDir, reviewFinalMessagePath)
    }
  });

  let stage = "planner";
  let plannerExitCode = null;
  let imageGenExitCode = null;
  let reviewExitCode = null;

  try {
    await appendDiagramLog(logPath, `[${startedAt}] diagram job ${job.id}\n`);
    await appendDiagramLog(logPath, `[${startedAt}] diagram type ${job.diagramTypeLabel}\n`);
    await appendDiagramLog(
      logPath,
      `[${startedAt}] render mode ${renderMode}${renderMode === "api" ? `; retry count ${diagramImageRetryCount}; stream default ${diagramImageApiStream ? "on" : "off"}` : "; built-in image_gen defaults"}\n`
    );

    plannerExitCode = await runDiagramCodexStage({
      job,
      jobDir,
      artifactsDir,
      inputPath,
      logPath,
      stageName: "planner",
      promptPath: plannerPromptPath,
      finalMessagePath: plannerFinalMessagePath,
      prompt: buildDiagramPlannerCodexPrompt(job, inputPath, artifactsDir)
    });

    let persisted = await loadDiagramJob(job.id);
    let latest = await finalizeDiagramJobArtifacts({
      ...persisted,
      updatedAt: new Date().toISOString(),
      run: {
        ...(persisted.run || {}),
        plannerExitCode,
        exitCode: plannerExitCode
      }
    });
    await saveDiagramJob(latest);

    if (plannerExitCode !== 0) {
      throw httpError(500, `Codex planner exited with code ${plannerExitCode}. See codex.log for details.`);
    }
    if (!latest.planner) {
      throw httpError(500, "Codex planner finished without planner.json.");
    }

    if (renderMode === "api") {
      stage = "api image render";
      await renderDiagramVariantsWithApi(latest, latest.planner, artifactsDir, logPath);

      persisted = await loadDiagramJob(job.id);
      latest = await finalizeDiagramJobArtifacts({
        ...persisted,
        updatedAt: new Date().toISOString(),
        run: {
          ...(persisted.run || {}),
          plannerExitCode,
          exitCode: plannerExitCode
        }
      });
      await saveDiagramJob(latest);

      const missingImages = getDiagramMissingVariantImages(latest);
      if (missingImages.length) {
        throw httpError(500, `Image API finished but missing required variant image(s): ${missingImages.join(", ")}.`);
      }

      stage = "review";
      reviewExitCode = await runDiagramCodexStage({
        job: latest,
        jobDir,
        artifactsDir,
        inputPath,
        logPath,
        stageName: "review",
        promptPath: reviewPromptPath,
        finalMessagePath: reviewFinalMessagePath,
        prompt: buildDiagramReviewCodexPrompt(latest, inputPath, artifactsDir),
        imagePaths: [1, 2, 3].map((index) => path.join(artifactsDir, `variant-${index}.png`))
      });
    } else {
      stage = "image_gen render and review";
      imageGenExitCode = await runDiagramCodexStage({
        job: latest,
        jobDir,
        artifactsDir,
        inputPath,
        logPath,
        stageName: "image_gen-render-review",
        promptPath: reviewPromptPath,
        finalMessagePath: reviewFinalMessagePath,
        prompt: buildDiagramImageGenRenderReviewCodexPrompt(latest, inputPath, artifactsDir)
      });
      reviewExitCode = imageGenExitCode;
    }

    const endedAt = new Date().toISOString();
    persisted = await loadDiagramJob(job.id);
    latest = await finalizeDiagramJobArtifacts({
      ...persisted,
      updatedAt: endedAt,
      run: {
        ...(persisted.run || {}),
        endedAt,
        plannerExitCode,
        imageGenExitCode,
        reviewExitCode,
        exitCode: reviewExitCode
      }
    });

    if (reviewExitCode !== 0) {
      const reviewerError = httpError(
        500,
        renderMode === "image_gen"
          ? `Codex image_gen render/reviewer exited with code ${reviewExitCode}. See codex.log for details.`
          : `Codex reviewer exited with code ${reviewExitCode}. See codex.log for details.`
      );
      await writeDiagramFailureArtifacts(job, artifactsDir, renderMode === "image_gen" ? "image_gen render and review" : "review", reviewerError);
      latest = await finalizeDiagramJobArtifacts(latest);
      latest = {
        ...latest,
        status: "failed",
        error: reviewerError.message
      };
    } else {
      const missing = getDiagramMissingRequired(latest);
      latest = {
        ...latest,
        status: missing.length ? "failed" : "completed",
        error: missing.length
          ? `Diagram job finished but missing required artifacts: ${missing.join(", ")}.`
          : null
      };
    }

    await saveDiagramJob(latest);
  } catch (error) {
    const endedAt = new Date().toISOString();
    await appendDiagramLog(logPath, `\n[${endedAt}] ${stage} failed: ${error.message || error}\n`);
    await writeDiagramFailureArtifacts(job, artifactsDir, stage, error);

    const persisted = await loadDiagramJob(job.id);
    let latest = await finalizeDiagramJobArtifacts({
      ...persisted,
      updatedAt: endedAt,
      run: {
        ...(persisted.run || {}),
        endedAt,
        plannerExitCode,
        imageGenExitCode,
        reviewExitCode,
        exitCode: reviewExitCode ?? imageGenExitCode ?? plannerExitCode
      }
    });
    latest = {
      ...latest,
      status: "failed",
      error: `${stage} failed: ${error.message || error}`
    };
    await saveDiagramJob(latest);
  }
}

async function runDiagramCodexStage({ job, jobDir, artifactsDir, inputPath, logPath, stageName, promptPath, finalMessagePath, prompt, imagePaths = [] }) {
  await writeFile(promptPath, prompt);
  await writeFile(finalMessagePath, "");

  const args = buildDiagramCodexArgs(jobDir, finalMessagePath, imagePaths);
  const child = spawn(codexBin, args, {
    cwd: jobDir,
    env: buildDiagramRunnerEnv(job, artifactsDir, inputPath),
    shell: false,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const logStream = createWriteStream(logPath, { flags: "a" });
  const startedAt = new Date().toISOString();
  logStream.write(`\n[${startedAt}] ${stageName} codex ${args.join(" ")}\n`);
  if (imagePaths.length) {
    logStream.write(`[${startedAt}] ${stageName} attached images ${imagePaths.map((imagePath) => path.basename(imagePath)).join(", ")}\n`);
  }
  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });
  child.stdin.end(prompt);

  const exitCode = await new Promise((resolve) => {
    child.on("error", (error) => {
      logStream.write(`\n[spawn error] ${error.message}\n`);
      resolve(127);
    });
    child.on("close", resolve);
  });
  const endedAt = new Date().toISOString();
  logStream.write(`\n[${endedAt}] ${stageName} codex exited with ${exitCode}\n`);
  await new Promise((resolve) => logStream.end(resolve));
  return exitCode;
}

function buildDiagramCodexArgs(jobDir, finalMessagePath, imagePaths = []) {
  const args = [
    "exec",
    "-C", jobDir,
    "--sandbox", "workspace-write"
  ];
  if (diagramCodexModel) {
    args.push("-m", diagramCodexModel);
  }
  for (const imagePath of imagePaths) {
    args.push("--image", imagePath);
  }
  args.push("--output-last-message", finalMessagePath, "-");
  return args;
}

function buildDiagramRunnerEnv(job, artifactsDir, inputPath) {
  return {
    ...process.env,
    DIAGRAM_JOB_ID: job.id,
    DIAGRAM_TYPE: job.diagramType,
    DIAGRAM_TYPE_LABEL: job.diagramTypeLabel,
    DIAGRAM_RENDER_MODE: getDiagramRenderMode(job),
    DIAGRAM_INPUT_PATH: inputPath,
    DIAGRAM_ARTIFACTS_DIR: artifactsDir,
    DIAGRAM_OUTPUT_SIZE: getDiagramSettingText(job, "size"),
    DIAGRAM_OUTPUT_QUALITY: getDiagramSettingText(job, "quality")
  };
}

async function finalizeDiagramJobArtifacts(job) {
  const artifacts = await scanDiagramArtifacts(job.id);
  const planner = await readDiagramJsonArtifact(job.id, "planner.json");
  const review = await readDiagramJsonArtifact(job.id, "review.json");
  const previews = pickDiagramPreviews(artifacts).map((artifact) => artifact.name);
  const report = artifacts.find((artifact) => artifact.kind === "report")?.name || null;
  const bestVariant = pickBestDiagramVariant(review, artifacts);

  return {
    ...job,
    artifacts,
    previews,
    planner,
    review,
    report,
    bestVariant
  };
}

function getDiagramMissingRequired(job) {
  const names = new Set((job.artifacts || []).map((artifact) => artifact.name));
  const missing = [];
  for (const required of ["planner.json", "review.json", "report.md"]) {
    if (!names.has(required)) {
      missing.push(required);
    }
  }
  const variantCount = (job.previews || []).filter((name) => /^variant-[123]\.(png|jpe?g|webp)$/i.test(name)).length;
  if (variantCount < 3) {
    missing.push(`${3 - variantCount} variant image(s)`);
  }
  return missing;
}

function getDiagramMissingVariantImages(job) {
  const names = new Set((job.artifacts || []).map((artifact) => artifact.name));
  return [1, 2, 3]
    .map((index) => `variant-${index}.png`)
    .filter((name) => !names.has(name));
}

async function renderDiagramVariantsWithApi(job, planner, artifactsDir, logPath) {
  const variants = normalizePlannerVariants(planner);
  const transport = {
    stream: diagramImageApiStream
  };

  for (const variant of variants) {
    await renderDiagramVariantWithApi(job, variant, artifactsDir, logPath, transport);

    const latest = await finalizeDiagramJobArtifacts({
      ...(await loadDiagramJob(job.id)),
      status: "running",
      updatedAt: new Date().toISOString()
    });
    await saveDiagramJob(latest);
  }
}

function normalizePlannerVariants(planner) {
  const variants = Array.isArray(planner?.variants) ? planner.variants : [];
  return [1, 2, 3].map((index) => {
    const id = `variant-${index}`;
    const fileName = `${id}.png`;
    const candidate = variants.find((variant) => {
      const variantId = String(variant?.id || "").trim().toLowerCase();
      const variantFile = path.basename(String(variant?.fileName || variant?.file_name || "")).toLowerCase();
      return variantId === id || variantFile === fileName;
    }) || variants[index - 1];

    const imagePrompt = String(candidate?.imagePrompt || candidate?.image_prompt || "").trim();
    if (!imagePrompt) {
      throw httpError(500, `planner.json is missing imagePrompt for ${fileName}.`);
    }

    return {
      ...candidate,
      id,
      fileName,
      imagePrompt,
      styleName: candidate?.styleName || candidate?.style_name || `variant-${index}`,
      visualStrategy: candidate?.visualStrategy || candidate?.visual_strategy || ""
    };
  });
}

async function renderDiagramVariantWithApi(job, variant, artifactsDir, logPath, transport) {
  let lastError = null;

  for (let attempt = 1; attempt <= diagramImageRetryCount; attempt += 1) {
    await appendDiagramLog(
      logPath,
      `[${new Date().toISOString()}] render ${variant.fileName} attempt ${attempt}/${diagramImageRetryCount} (${transport.stream ? "streaming" : "non-streaming"})\n`
    );

    try {
      const payload = buildDiagramImagePayload(job, variant, { stream: transport.stream });
      const result = await callOpenAI("/v1/images/generations", { json: payload });
      await persistDiagramVariantImage(result, variant, artifactsDir, payload, { stream: transport.stream });
      await appendDiagramLog(logPath, `[${new Date().toISOString()}] render ${variant.fileName} saved\n`);
      return;
    } catch (error) {
      lastError = error;
      const retryable = attempt < diagramImageRetryCount && isRetryableDiagramImageError(error);
      await appendDiagramLog(logPath, `[${new Date().toISOString()}] render ${variant.fileName} failed: ${formatDiagramError(error)}\n`);
      if (!retryable) {
        break;
      }

      if (transport.stream && isDiagramStreamTransportError(error)) {
        transport.stream = false;
        await appendDiagramLog(
          logPath,
          `[${new Date().toISOString()}] detected proxy/TLS stream transport failure; switching remaining API renders to non-streaming Image API response\n`
        );
      }

      const delayMs = Math.min(60000, diagramImageRetryBaseMs * (2 ** (attempt - 1)));
      await appendDiagramLog(logPath, `[${new Date().toISOString()}] render ${variant.fileName} retrying in ${delayMs}ms\n`);
      await sleep(delayMs);
    }
  }

  throw httpError(
    lastError?.status || 500,
    `Image API failed for ${variant.fileName}: ${lastError?.message || "unknown error"}`
  );
}

function buildDiagramImagePayload(job, variant, options = {}) {
  const useStream = options.stream !== false;
  return compactObject({
    model,
    prompt: variant.imagePrompt,
    size: normalizeSize(getDiagramSettingText(job, "size")),
    quality: normalizeQuality(getDiagramSettingText(job, "quality")),
    n: 1,
    output_format: "png",
    stream: useStream ? true : undefined,
    partial_images: useStream ? openAIStreamPartialImages : undefined
  });
}

async function persistDiagramVariantImage(result, variant, artifactsDir, payload, transport = {}) {
  const images = Array.isArray(result?.data) ? result.data : [];
  const b64 = images[0]?.b64_json;
  if (!b64) {
    throw httpError(502, `OpenAI returned no completed image for ${variant.fileName}.`);
  }

  const fileName = path.basename(variant.fileName);
  if (!/^variant-[123]\.png$/i.test(fileName)) {
    throw httpError(500, `Invalid diagram variant file name: ${fileName}`);
  }

  const revisedPrompt = images[0]?.revised_prompt || null;
  await writeFile(path.join(artifactsDir, fileName), Buffer.from(b64, "base64"));
  await writeFile(
    path.join(artifactsDir, `${fileName.replace(/\.png$/i, "")}.meta.json`),
    `${JSON.stringify({
      fileName,
      renderedAt: new Date().toISOString(),
      mode: "openai-images-api",
      model: payload.model,
      size: payload.size,
      quality: payload.quality,
      stream: transport.stream === true,
      outputFormat: payload.output_format,
      styleName: variant.styleName || null,
      visualStrategy: variant.visualStrategy || null,
      prompt: payload.prompt,
      revisedPrompt
    }, null, 2)}\n`
  );
}

function isRetryableDiagramImageError(error) {
  const status = Number(error?.status || 0);
  const message = String(error?.message || "").toLowerCase();
  if (status === 408 || status === 409 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return !/(invalid|unsupported|safety|policy|permission|authentication|api key|billing)/i.test(message);
  }
  return /toomanyrequests|rate limit|temporar|timeout|timed out|stream|network|transport|econnreset|socket|curl/i.test(message);
}

function isDiagramStreamTransportError(error) {
  const message = String(error?.message || "").toLowerCase();
  return /bad decrypt|ssl_read|curl:\s*\(56\)|stream|network|transport|econnreset|socket|timeout|timed out/.test(message);
}

function formatDiagramError(error) {
  const parts = [];
  if (error?.status) {
    parts.push(`HTTP ${error.status}`);
  }
  if (error?.requestId) {
    parts.push(`request ${error.requestId}`);
  }
  parts.push(error?.message || String(error));
  return parts.filter(Boolean).join(" · ");
}

async function appendDiagramLog(logPath, text) {
  await appendFile(logPath, text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeDiagramFailureArtifacts(job, artifactsDir, stage, error) {
  const message = error?.message || String(error);
  const generatedFiles = [1, 2, 3]
    .map((index) => `variant-${index}.png`)
    .filter((name) => existsSync(path.join(artifactsDir, name)));

  if (!existsSync(path.join(artifactsDir, "review.json"))) {
    await writeFile(
      path.join(artifactsDir, "review.json"),
      `${JSON.stringify({
        blocker: {
          status: "failed",
          stage,
          reason: message,
          generatedFiles
        },
        overallRecommendation: {
          bestVariant: null,
          reason: "任务未完成全部图片生成或图像审核，不能推荐最佳变体。"
        },
        variants: [1, 2, 3].map((index) => ({
          fileName: `variant-${index}.png`,
          styleName: `variant-${index}`,
          logicScore: 0,
          labelAccuracyScore: 0,
          visualScore: 0,
          overallScore: 0,
          logicFindings: ["任务失败，未完成真实图像逻辑审核。"],
          labelFindings: ["任务失败，未完成图片中文字准确性检查。"],
          missingElements: existsSync(path.join(artifactsDir, `variant-${index}.png`)) ? [] : [`variant-${index}.png 文件缺失`],
          misleadingRisks: ["任务失败，无法排除图像中的逻辑误导风险。"],
          revisionAdvice: "修复失败原因后重新运行任务。"
        }))
      }, null, 2)}\n`
    );
  }

  if (!existsSync(path.join(artifactsDir, "report.md"))) {
    await writeFile(
      path.join(artifactsDir, "report.md"),
      [
        `# ${job.title}`,
        "",
        "## 执行失败",
        "",
        `失败阶段：${stage}`,
        "",
        `失败原因：${message}`,
        "",
        "## 已生成文件",
        "",
        generatedFiles.length ? generatedFiles.map((name) => `- ${name}`).join("\n") : "无图片文件生成。",
        "",
        "## 后续建议",
        "",
        "请在本机重新运行任务。执行器会先生成 planner，再按任务选择的渲染路径串行生成三张图，最后对真实图片进行 Codex 审核。"
      ].join("\n")
    );
  }
}

async function sendDiagramArtifact(res, id, artifactName) {
  const job = await loadDiagramJob(id);
  const safeName = path.basename(artifactName);
  if (safeName !== artifactName || !downloadableArtifactExtensions.has(path.extname(safeName).toLowerCase())) {
    throw httpError(404, "Artifact not found");
  }

  const artifacts = job.artifacts?.length ? job.artifacts : await scanDiagramArtifacts(id);
  if (!artifacts.some((artifact) => artifact.name === safeName)) {
    throw httpError(404, "Artifact not found");
  }

  const filePath = path.join(getDiagramJobDir(id), "artifacts", safeName);
  const file = await readFile(filePath);
  const type = mimeTypes.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Disposition": `attachment; filename="${encodeURIComponent(safeName)}"`,
    "Cache-Control": "no-store"
  });
  res.end(file);
}

async function scanDiagramArtifacts(id) {
  const artifactsDir = path.join(getDiagramJobDir(id), "artifacts");
  const entries = await readdir(artifactsDir, { withFileTypes: true });
  const artifacts = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (!downloadableArtifactExtensions.has(ext)) {
      continue;
    }

    const fileStat = await stat(path.join(artifactsDir, entry.name));
    artifacts.push({
      name: entry.name,
      kind: classifyDiagramArtifact(entry.name),
      size: fileStat.size,
      url: `/api/diagram/jobs/${encodeURIComponent(id)}/download/${encodeURIComponent(entry.name)}`
    });
  }

  return artifacts.sort(compareDiagramArtifacts);
}

function compareDiagramArtifacts(left, right) {
  const leftRank = diagramArtifactRank(left);
  const rightRank = diagramArtifactRank(right);
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  return left.name.localeCompare(right.name, "zh-CN", { numeric: true });
}

function diagramArtifactRank(artifact) {
  const ranks = {
    variant: 10,
    report: 20,
    review: 30,
    planner: 40,
    json: 50,
    log: 60,
    artifact: 90
  };
  return ranks[artifact.kind] || 90;
}

function classifyDiagramArtifact(name) {
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  if (/^variant-[123]\.(png|jpe?g|webp)$/i.test(lower)) {
    return "variant";
  }
  if (lower === "planner.json") {
    return "planner";
  }
  if (lower === "review.json") {
    return "review";
  }
  if (lower === "report.md") {
    return "report";
  }
  if (ext === ".json") {
    return "json";
  }
  if (ext === ".log" || ext === ".txt") {
    return "log";
  }
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
    return "variant";
  }
  return "artifact";
}

function pickDiagramPreviews(artifacts) {
  return artifacts.filter((artifact) => artifact.kind === "variant");
}

async function readDiagramJsonArtifact(id, name) {
  try {
    const raw = await readFile(path.join(getDiagramJobDir(id), "artifacts", name), "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function pickBestDiagramVariant(review, artifacts) {
  const artifactNames = new Set(artifacts.filter((artifact) => artifact.kind === "variant").map((artifact) => artifact.name));
  const candidates = [
    review?.overallRecommendation?.bestVariant,
    review?.overallRecommendation?.best_variant,
    review?.overall_recommendation?.bestVariant,
    review?.overall_recommendation?.best_variant,
    review?.bestVariant,
    review?.best_variant,
    review?.recommendedVariant,
    review?.recommended_variant
  ].filter(Boolean);

  for (const candidate of candidates) {
    const safeName = path.basename(String(candidate));
    if (artifactNames.has(safeName)) {
      return safeName;
    }
  }

  const reviewedVariants = Array.isArray(review?.variants) ? review.variants : [];
  const scored = reviewedVariants
    .map((variant) => ({
      fileName: path.basename(String(variant.fileName || variant.file_name || variant.name || "")),
      score: Number(variant.overallScore ?? variant.overall_score ?? variant.score ?? -1)
    }))
    .filter((variant) => artifactNames.has(variant.fileName))
    .sort((left, right) => right.score - left.score);

  return scored[0]?.fileName || artifacts.find((artifact) => artifact.kind === "variant")?.name || null;
}

async function readDiagramJobLogTail(id) {
  try {
    const raw = await readFile(path.join(getDiagramJobDir(id), "codex.log"), "utf8");
    return raw.slice(-12000);
  } catch {
    return "";
  }
}

async function markInterruptedDiagramJobs() {
  try {
    const entries = await readdir(diagramJobDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      try {
        const job = await loadDiagramJob(entry.name);
        if (job.status === "running") {
          const now = new Date().toISOString();
          await saveDiagramJob({
            ...job,
            status: "failed",
            updatedAt: now,
            error: "Server restarted while this job was running.",
            run: {
              ...(job.run || {}),
              endedAt: now,
              exitCode: null
            }
          });
        }
      } catch {
        // Skip malformed job directories.
      }
    }
  } catch {
    // No jobs exist yet.
  }
}

async function loadDiagramJob(id) {
  validateDiagramJobId(id);
  const raw = await readFile(path.join(getDiagramJobDir(id), "job.json"), "utf8");
  return JSON.parse(raw);
}

async function saveDiagramJob(job) {
  validateDiagramJobId(job.id);
  await writeFile(path.join(getDiagramJobDir(job.id), "job.json"), `${JSON.stringify(job, null, 2)}\n`);
}

function getDiagramJobDir(id) {
  validateDiagramJobId(id);
  return path.join(diagramJobDir, id);
}

function validateDiagramJobId(id) {
  if (!/^diagram-[0-9TZA-Z-]+-[a-f0-9-]{8}$/i.test(String(id || ""))) {
    throw httpError(404, "Diagram job not found");
  }
}

function normalizeDiagramType(value) {
  const type = String(value || "scientific-hypothesis").trim();
  if (!allowedDiagramTypes.has(type)) {
    throw httpError(400, "Invalid diagram type");
  }
  return type;
}

function normalizeDiagramRenderMode(value, fallback = "image_gen") {
  const raw = String(value || fallback).trim().toLowerCase().replace(/-/g, "_");
  if (["openai", "openai_api", "openai_images_api", "images_api", "api"].includes(raw)) {
    return "api";
  }
  if (["imagegen", "image_gen", "codex_image_gen", "codex_imagegen"].includes(raw)) {
    return "image_gen";
  }
  throw httpError(400, "Invalid diagram render mode");
}

function getDiagramRenderMode(job) {
  const value = job?.settings?.renderMode || job?.settings?.render_mode || job?.run?.renderMode || "";
  if (!value) {
    return "api";
  }
  return normalizeDiagramRenderMode(value, "api");
}

function getDiagramRenderModeLabel(jobOrMode) {
  const mode = typeof jobOrMode === "string" ? normalizeDiagramRenderMode(jobOrMode) : getDiagramRenderMode(jobOrMode);
  return allowedDiagramRenderModes.get(mode) || mode;
}

function getDiagramSettingText(job, key) {
  const mode = getDiagramRenderMode(job);
  if (mode === "image_gen") {
    return "image_gen default";
  }
  return String(job?.settings?.[key] || (key === "size" ? "2048x1152" : "high"));
}

function normalizeDiagramInput(value) {
  const text = normalizeMultilineText(value, "", maxDiagramInputChars);
  if (!text) {
    throw httpError(400, "Research content is required");
  }
  if (String(value || "").length > maxDiagramInputChars) {
    throw httpError(413, `Research content is too long. Maximum is ${maxDiagramInputChars} characters.`);
  }
  return text;
}

function normalizeMultilineText(value, fallback, maxLength) {
  const text = String(value || "").replace(/\r\n/g, "\n").trim();
  return (text || fallback).slice(0, maxLength);
}

function toDiagramJobClient(job) {
  const renderMode = getDiagramRenderMode(job);
  return {
    id: job.id,
    title: job.title,
    diagramType: job.diagramType,
    diagramTypeLabel: job.diagramTypeLabel,
    notes: job.notes,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    source: job.source,
    settings: {
      ...(job.settings || {}),
      renderMode,
      renderModeLabel: getDiagramRenderModeLabel(renderMode),
      size: getDiagramSettingText(job, "size"),
      quality: getDiagramSettingText(job, "quality")
    },
    run: job.run,
    artifacts: job.artifacts || [],
    previews: job.previews || [],
    planner: job.planner || null,
    review: job.review || null,
    report: job.report || null,
    bestVariant: job.bestVariant || null,
    error: job.error,
    logTail: job.logTail || ""
  };
}

function requireLocalDiagramRunner(req) {
  if (!isLocalRequest(req)) {
    throw httpError(403, "Diagram jobs can only be started from localhost.");
  }
}

function buildDiagramPlannerCodexPrompt(job, inputPath, artifactsDir) {
  const renderMode = getDiagramRenderMode(job);
  const isApiMode = renderMode === "api";
  const renderLine = isApiMode
    ? `- 渲染路径：OpenAI Images API，目标画布 ${getDiagramSettingText(job, "size")}，质量 ${getDiagramSettingText(job, "quality")}`
    : "- 渲染路径：Codex built-in image_gen，使用内置默认尺寸和清晰度；不要在 imagePrompt 中写固定像素尺寸、1K/2K/4K 或 quality 参数。";
  const languageLine = isApiMode
    ? "- 语言策略：中文解析；给图片 API 的核心视觉提示词使用英文，并保留基因、蛋白、通路、药物、技术名词原文。"
    : "- 语言策略：中文解析；给 built-in image_gen 的核心视觉提示词使用英文，并保留基因、蛋白、通路、药物、技术名词原文。";
  const promptCanvasLine = isApiMode
    ? `- 16:9 landscape scientific infographic, target ${getDiagramSettingText(job, "size")}, high polish.`
    : "- Landscape scientific infographic with strong 16:9-friendly composition and high polish; do not include fixed pixel dimensions or quality settings.";

  return [
    "请为 3001 科研图生成工具执行 diagram planner 阶段。本阶段只做文本解析和提示词规划，不要调用任何生图工具，不要生成图片。",
    "",
    "任务上下文：",
    `- 任务 ID：${job.id}`,
    `- 标题：${job.title}`,
    `- 图类型：${job.diagramTypeLabel} (${job.diagramType})`,
    `- 输入文本：${inputPath}`,
    `- 输出目录：${artifactsDir}`,
    renderLine,
    "- 标注策略：完整标注。图片中尽量包含关键节点、箭头、因子名和标题；reviewer 必须专门检查图中文字错误、拼写错误、伪造标签和箭头方向问题。",
    languageLine,
    "",
    "用户补充备注：",
    job.notes || "无",
    "",
    "必须完成的输出文件，写入输出目录：",
    "- planner.json",
    "",
    "执行步骤：",
    "1. 读取 source/input.txt 和 job.json，先不要生成图片。",
    "2. 抽取研究问题、关键实体、变量/干预/技术节点、因果链或路线阶段、必须出现的文字标签、禁止误导点。",
    "3. 写入 planner.json。必须包含三套风格差异明显的 variants，每套都有英文 imagePrompt，并明确 fileName 为 variant-1.png、variant-2.png、variant-3.png。",
    "",
    "planner.json 必须使用这个结构：",
    "{",
    '  "diagramType": "technical-roadmap or scientific-hypothesis",',
    '  "diagramTypeLabel": "技术路线图 or 科学假说图",',
    '  "inputSummary": "中文摘要",',
    '  "coreQuestion": "中文核心问题",',
    '  "entities": [{"label": "原文术语", "role": "角色"}],',
    '  "logicMap": [{"from": "节点", "relation": "关系", "to": "节点", "evidence": "来自原文或假说"}],',
    '  "mustIncludeLabels": ["必须出现在图中的标签"],',
    '  "avoidMisleading": ["不能暗示或画错的内容"],',
    '  "variants": [{"id": "variant-1", "fileName": "variant-1.png", "styleName": "风格名", "visualStrategy": "中文策略", "imagePrompt": "English prompt"}]',
    "}",
    "",
    "生成图的英文 prompt 约束：",
    "- Use case: scientific-educational or productivity-visual.",
    "- Asset type: research diagram for a web tool and PPT/report usage.",
    promptCanvasLine,
    "- Include complete labels for key nodes and arrows. Keep labels concise but semantically complete.",
    "- Use clean typography, readable arrows, clear hierarchy, no decorative noise, no watermark.",
    "- Do not invent mechanisms, endpoints, treatments, molecules, timepoints, or causal arrows not supported by the source or explicit hypothesis.",
    "- If the content is a hypothesis, visually distinguish observed facts from proposed mechanisms.",
    "",
    "质量要求：",
    "- 三套 imagePrompt 必须显著不同：例如机制链路图、细胞互作图、分层路径图，或技术路线的时间轴、泳道图、闭环流程图。",
    "- imagePrompt 用英文，保留基因、蛋白、通路、药物、技术名词原文。",
    "- 不要新增原文未出现且没有用户依据的机制或结论。",
    "- 最终回复只简要说明 planner.json 已写入。"
  ].join("\n");
}

function buildDiagramReviewCodexPrompt(job, inputPath, artifactsDir) {
  return [
    "请为 3001 科研图生成工具执行 diagram reviewer 阶段。本阶段只做图像审核和报告撰写，不要调用任何生图工具，不要修改或重新生成图片。",
    "",
    "任务上下文：",
    `- 任务 ID：${job.id}`,
    `- 标题：${job.title}`,
    `- 图类型：${job.diagramTypeLabel} (${job.diagramType})`,
    `- 输入文本：${inputPath}`,
    `- 输出目录：${artifactsDir}`,
    `- planner：${path.join(artifactsDir, "planner.json")}`,
    `- 图片 1：${path.join(artifactsDir, "variant-1.png")}`,
    `- 图片 2：${path.join(artifactsDir, "variant-2.png")}`,
    `- 图片 3：${path.join(artifactsDir, "variant-3.png")}`,
    `- 渲染路径：${getDiagramRenderModeLabel(job)}，尺寸 ${getDiagramSettingText(job, "size")}，质量 ${getDiagramSettingText(job, "quality")}`,
    "- 标注策略：完整标注。必须专门检查图片中文字错误、拼写错误、伪造标签、箭头方向、细胞/分子来源错误。",
    "- 语言策略：中文报告和中文审核结论；保留基因、蛋白、通路、药物、技术名词原文。",
    "",
    "用户补充备注：",
    job.notes || "无",
    "",
    "必须完成的输出文件，写入输出目录：",
    "- review.json",
    "- report.md",
    "",
    "执行步骤：",
    "1. 读取 source/input.txt、job.json 和 artifacts/planner.json。",
    "2. 逐张查看附带的 variant-1.png、variant-2.png、variant-3.png。",
    "3. 对照原文和 planner.json 审核科学逻辑、技术路线顺序、箭头方向、标签准确性、缺失元素、误导风险。",
    "4. 写入 review.json。分数使用 0-100，宁可严格，不要因为画面漂亮而忽略文本或逻辑错误。",
    `5. 写入 report.md，首行必须是 \`# ${job.title}\`，内容包含 planner 摘要、三套提示词、三图审核结论、最佳推荐和后续修改建议。`,
    "",
    "review.json 必须使用这个结构：",
    "{",
    '  "overallRecommendation": {"bestVariant": "variant-1.png", "reason": "中文推荐理由"},',
    '  "variants": [{"fileName": "variant-1.png", "styleName": "风格名", "logicScore": 0, "labelAccuracyScore": 0, "visualScore": 0, "overallScore": 0, "logicFindings": ["中文"], "labelFindings": ["中文"], "missingElements": ["中文"], "misleadingRisks": ["中文"], "revisionAdvice": "中文"}]',
    "}",
    "",
    "审核重点：",
    "- 检查图中是否遗漏 planner.mustIncludeLabels 的关键节点或把术语写错。",
    "- 检查图片中文字是否出现伪字、错拼、截断、混淆大小写或无意义标签。",
    "- 检查箭头方向是否和 planner.logicMap 以及原文一致。",
    "- 检查是否新增原文未支持的分子、通路、治疗、时间点、终点、细胞类型或因果关系。",
    "- 如果是科学假说图，必须区分 observed/context 和 proposed/hypothesis mechanism，不要把假说画成已证实结论。",
    "- 如果是技术路线图，必须检查阶段顺序、输入输出、关键实验/分析节点和交付物是否合理。",
    "",
    "失败处理：",
    "- 如果某张图片无法读取，不要伪造审核；在 review.json 和 report.md 写明 blocker。",
    "- 最终回复只简要列出 review.json、report.md 和最佳推荐。"
  ].join("\n");
}

function buildDiagramImageGenRenderReviewCodexPrompt(job, inputPath, artifactsDir) {
  return [
    `[$imagegen](${imagegenSkillPath})`,
    "",
    "请为 3001 科研图生成工具执行 image_gen 渲染与 reviewer 阶段。本阶段必须使用 imagegen skill 的默认 built-in image_gen 工具；不要使用 CLI fallback，不要调用 scripts/image_gen.py，不要依赖 OPENAI_API_KEY，不要调用 OpenAI Images API。",
    "",
    "任务上下文：",
    `- 任务 ID：${job.id}`,
    `- 标题：${job.title}`,
    `- 图类型：${job.diagramTypeLabel} (${job.diagramType})`,
    `- 输入文本：${inputPath}`,
    `- 输出目录：${artifactsDir}`,
    `- planner：${path.join(artifactsDir, "planner.json")}`,
    "- 渲染路径：Codex built-in image_gen",
    "- 尺寸/清晰度：使用 built-in image_gen 默认值；不要传递、编造或要求固定像素尺寸、1K/2K/4K、quality=high/medium/low/auto。",
    "- 标注策略：完整标注。必须专门检查图片中文字错误、拼写错误、伪造标签、箭头方向、细胞/分子来源错误。",
    "- 语言策略：中文报告和中文审核结论；保留基因、蛋白、通路、药物、技术名词原文。",
    "",
    "用户补充备注：",
    job.notes || "无",
    "",
    "必须完成的输出文件，写入输出目录：",
    "- variant-1.png",
    "- variant-2.png",
    "- variant-3.png",
    "- review.json",
    "- report.md",
    "",
    "执行步骤：",
    "1. 读取 source/input.txt、job.json 和 artifacts/planner.json。",
    "2. 从 planner.variants 取三套 imagePrompt。若 imagePrompt 中意外出现固定像素尺寸、1K/2K/4K 或 quality 参数，生成前删除这些尺寸/质量要求，但保留 16:9-friendly landscape、scientific infographic、完整标签和科学约束。",
    "3. 严格串行调用 built-in image_gen 三次：先 variant-1，再 variant-2，再 variant-3。每次只生成当前一张图，不要批量或并行。",
    "4. 每张图生成后，按 imagegen skill 的 built-in save-path policy，从 $CODEX_HOME/generated_images 或 Codex 默认生成目录找到对应最终图片，复制到输出目录的精确文件名：variant-1.png、variant-2.png、variant-3.png。不要把最终交付物只留在 $CODEX_HOME 下。",
    "5. 可选写入 variant-1.meta.json、variant-2.meta.json、variant-3.meta.json，记录 mode=image_gen、styleName、visualStrategy、prompt。",
    "6. 逐张查看输出图片。对照原文和 planner.json 审核科学逻辑、技术路线顺序、箭头方向、标签准确性、缺失元素、误导风险。",
    `7. 写入 review.json 和 report.md。report.md 首行必须是 \`# ${job.title}\`，内容包含 planner 摘要、三套提示词、三图审核结论、最佳推荐和后续修改建议。`,
    "",
    "review.json 必须使用这个结构：",
    "{",
    '  "overallRecommendation": {"bestVariant": "variant-1.png", "reason": "中文推荐理由"},',
    '  "variants": [{"fileName": "variant-1.png", "styleName": "风格名", "logicScore": 0, "labelAccuracyScore": 0, "visualScore": 0, "overallScore": 0, "logicFindings": ["中文"], "labelFindings": ["中文"], "missingElements": ["中文"], "misleadingRisks": ["中文"], "revisionAdvice": "中文"}]',
    "}",
    "",
    "审核重点：",
    "- 检查图中是否遗漏 planner.mustIncludeLabels 的关键节点或把术语写错。",
    "- 检查图片中文字是否出现伪字、错拼、截断、混淆大小写或无意义标签。",
    "- 检查箭头方向是否和 planner.logicMap 以及原文一致。",
    "- 检查是否新增原文未支持的分子、通路、治疗、时间点、终点、细胞类型或因果关系。",
    "- 如果是科学假说图，必须区分 observed/context 和 proposed/hypothesis mechanism，不要把假说画成已证实结论。",
    "- 如果是技术路线图，必须检查阶段顺序、输入输出、关键实验/分析节点和交付物是否合理。",
    "",
    "失败处理：",
    "- 如果 built-in image_gen 不可用、被限流或某张图无法生成，不要伪造图片；在 review.json 和 report.md 写明 blocker、失败阶段和已生成文件。",
    "- 如果无法复制图片到输出目录，不要报告成功。",
    "- 最终回复只简要列出生成的文件名和最佳推荐。"
  ].join("\n");
}

function isDiagramRunnerReady() {
  return isCodexReady() && (isDiagramImageGenReady() || isDiagramApiReady());
}

function isDiagramImageGenReady() {
  return existsSync(imagegenSkillPath);
}

function isDiagramApiReady() {
  return Boolean(process.env.OPENAI_API_KEY);
}

function assertDiagramRunnerReady(job) {
  if (!isCodexReady()) {
    throw httpError(500, "Diagram runner is not ready. Confirm CODEX_BIN points to Codex.");
  }

  const renderMode = getDiagramRenderMode(job);
  if (renderMode === "api" && !isDiagramApiReady()) {
    throw httpError(500, "OpenAI Images API render mode requires OPENAI_API_KEY.");
  }
  if (renderMode === "image_gen" && !isDiagramImageGenReady()) {
    throw httpError(500, "Codex image_gen render mode requires the imagegen skill to be installed.");
  }
}

function isCodexReady() {
  return path.isAbsolute(codexBin) ? existsSync(codexBin) : true;
}

function requireLocalPptRunner(req) {
  if (!isLocalRequest(req)) {
    throw httpError(403, "PPT jobs can only be started from localhost.");
  }
}

function buildPptCodexPrompt(job, sourcePath, artifactsDir, pptRuntime) {
  return [
    `[$knight-imagetopptx-skill](${knightSkillPath})`,
    "",
    "请把随本请求附带的图片复刻成可编辑 PPTX。严格按 knight-imagetopptx-skill 的 Mandatory Execution Contract 执行。",
    "",
    `任务标题：${job.title}`,
    `上传图片：${sourcePath}`,
    `输出目录：${artifactsDir}`,
    "",
    "用户备注：",
    job.notes || "无",
    "",
    "固定运行环境：",
    `- PPT_PYTHON=${pptRuntime.pythonPath}`,
    `- PYTHONPYCACHEPREFIX=${pptRuntime.pycacheDir}`,
    `- Python=${pptRuntime.pythonVersion || "unknown"}`,
    `- Pillow=${pptRuntime.pillowVersion || "ready"}`,
    `- python-pptx=${pptRuntime.pythonPptxVersion || "ready"}`,
    "",
    "交付要求：",
    "- 所有最终交付物必须写入上面的输出目录，不要只写到当前工作目录。",
    "- 必须生成一个 .pptx 文件。",
    "- 必须尽量生成 rendered preview PNG、asset_manifest.json、text_fit_report.json、rebuild_execution_report.json。",
    "- 调用 Python 时必须使用上面的 PPT_PYTHON，避免使用系统 Python 或临时安装依赖。",
    "- 不要在任务过程中运行 pip install；如果固定运行环境仍缺依赖，直接在报告里记录 blocker。",
    "- 渲染预览如受 macOS GUI、QuickLook、Keynote 权限限制，记录 blocker 后继续完成 PPTX，不要反复尝试不可用的渲染路径。",
    "- 如果运行环境无法完成图片生成、渲染或某个 QA 阶段，不要伪造结果；在 rebuild_execution_report.json 和最终回复里记录 blocker。",
    "- 输出目录中的文件名请使用 ASCII，便于网页下载。",
    "- 最终回复简要列出 PPTX、预览图和报告路径。"
  ].join("\n");
}

async function getPptRuntimeStatus(options = {}) {
  const now = Date.now();
  if (!options.force && pptRuntimeCache && now - pptRuntimeCache.checkedMs < pptRuntimeCacheMs) {
    return pptRuntimeCache.status;
  }

  const skillReady = existsSync(knightSkillPath);
  const codexReady = path.isAbsolute(codexBin) ? existsSync(codexBin) : true;
  const pythonExists = existsSync(pptPythonPath);
  const pycache = await checkWritableDir(pptPycacheDir);
  const python = pythonExists
    ? await inspectPptPython()
    : {
        ok: false,
        error: "PPT Python executable was not found",
        modules: {}
      };

  const messages = [];
  if (!skillReady) {
    messages.push("knight skill not found");
  }
  if (!codexReady) {
    messages.push("Codex executable not found");
  }
  if (!pythonExists) {
    messages.push("PPT Python not found, run npm run ppt:setup");
  } else if (!python.ok) {
    messages.push(`PPT Python failed: ${python.error || "unknown error"}`);
  }
  if (python.ok && !python.modules?.PIL?.ok) {
    messages.push(`Pillow missing: ${python.modules.PIL?.error || "not importable"}`);
  }
  if (python.ok && !python.modules?.pptx?.ok) {
    messages.push(`python-pptx missing: ${python.modules.pptx?.error || "not importable"}`);
  }
  if (!pycache.ok) {
    messages.push(`Python cache is not writable: ${pycache.error || pptPycacheDir}`);
  }

  const ready = skillReady
    && codexReady
    && pythonExists
    && python.ok
    && Boolean(python.modules?.PIL?.ok)
    && Boolean(python.modules?.pptx?.ok)
    && pycache.ok;
  const status = {
    ready,
    checkedAt: new Date(now).toISOString(),
    summary: ready ? "PPT runtime ready" : messages.join("; "),
    setupCommand: "npm run ppt:setup",
    runtimeDir: pptRuntimeDir,
    pythonPath: pptPythonPath,
    pycacheDir: pptPycacheDir,
    pythonReady: pythonExists && python.ok,
    pythonVersion: python.version || null,
    pillowReady: Boolean(python.modules?.PIL?.ok),
    pillowVersion: python.modules?.PIL?.version || null,
    pythonPptxReady: Boolean(python.modules?.pptx?.ok),
    pythonPptxVersion: python.modules?.pptx?.version || null,
    pycacheReady: pycache.ok,
    skillReady,
    codexReady,
    messages
  };

  pptRuntimeCache = {
    checkedMs: now,
    status
  };
  return status;
}

async function inspectPptPython() {
  const script = [
    "import json, sys",
    "data = {'ok': True, 'version': sys.version.split()[0], 'executable': sys.executable, 'modules': {}}",
    "for name in ('PIL', 'pptx'):",
    "    try:",
    "        module = __import__(name)",
    "        data['modules'][name] = {'ok': True, 'version': getattr(module, '__version__', None)}",
    "    except Exception as exc:",
    "        data['modules'][name] = {'ok': False, 'error': str(exc)}",
    "print(json.dumps(data))"
  ].join("\n");
  const result = await runSmallCommand(pptPythonPath, ["-c", script], {
    env: buildPptPythonEnv(),
    timeoutMs: 10000
  });

  if (result.code !== 0) {
    return {
      ok: false,
      error: result.stderr || result.stdout || `python exited with ${result.code}`,
      modules: {}
    };
  }

  try {
    return JSON.parse(result.stdout);
  } catch {
    return {
      ok: false,
      error: result.stdout || "python returned invalid JSON",
      modules: {}
    };
  }
}

async function checkWritableDir(dir) {
  const filePath = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(filePath, "ok");
    await rm(filePath, { force: true });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error.message
    };
  }
}

function buildPptRunnerEnv(pptRuntime) {
  const env = buildPptPythonEnv();
  env.PPT_RUNTIME_DIR = pptRuntime.runtimeDir;
  env.PPT_PYTHON = pptRuntime.pythonPath;
  env.PPT_PYCACHE_DIR = pptRuntime.pycacheDir;
  env.PATH = `${path.dirname(pptRuntime.pythonPath)}:${env.PATH || ""}`;
  return env;
}

function buildPptPythonEnv() {
  return {
    ...process.env,
    PPT_RUNTIME_DIR: pptRuntimeDir,
    PPT_PYTHON: pptPythonPath,
    PPT_PYCACHE_DIR: pptPycacheDir,
    PYTHONPYCACHEPREFIX: pptPycacheDir,
    PYTHONNOUSERSITE: process.env.PYTHONNOUSERSITE || "1"
  };
}

function toPptRuntimeClient(status, includePaths = false) {
  const client = {
    ready: status.ready,
    checkedAt: status.checkedAt,
    summary: status.summary,
    setupCommand: status.setupCommand,
    pythonReady: status.pythonReady,
    pythonVersion: status.pythonVersion,
    pillowReady: status.pillowReady,
    pillowVersion: status.pillowVersion,
    pythonPptxReady: status.pythonPptxReady,
    pythonPptxVersion: status.pythonPptxVersion,
    pycacheReady: status.pycacheReady,
    skillReady: status.skillReady,
    codexReady: status.codexReady,
    messages: status.messages
  };

  if (includePaths) {
    client.runtimeDir = status.runtimeDir;
    client.pythonPath = status.pythonPath;
    client.pycacheDir = status.pycacheDir;
  }

  return client;
}

function runSmallCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: options.env || process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const stdout = [];
    const stderr = [];
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        child.kill();
      }
    }, options.timeoutMs || 10000);

    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => {
      settled = true;
      clearTimeout(timeout);
      resolve({
        code: 127,
        stdout: "",
        stderr: error.message
      });
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString("utf8").trim(),
        stderr: Buffer.concat(stderr).toString("utf8").trim()
      });
    });
  });
}

function resolveProjectPath(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  return path.isAbsolute(text) ? text : path.join(__dirname, text);
}

function parseBooleanEnv(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  return !/^(0|false|no|off)$/i.test(String(value).trim());
}

function requireAuth(req) {
  if (isAuthorized(req)) {
    return;
  }

  if (!accessCode) {
    throw httpError(403, "APP_ACCESS_CODE is not configured. LAN access is locked until an access code is set.");
  }

  throw httpError(401, "Access code is required");
}

function isAuthorized(req) {
  if (!req) {
    return false;
  }

  if (!accessCode) {
    return isLocalRequest(req);
  }

  const token = parseCookies(req.headers.cookie || "")[authCookieName];
  return verifyAuthToken(token);
}

function isLocalRequest(req) {
  const remoteAddress = req?.socket?.remoteAddress || "";
  return remoteAddress === "127.0.0.1"
    || remoteAddress === "::1"
    || remoteAddress === "::ffff:127.0.0.1";
}

function isPublicHost(value) {
  return value === "0.0.0.0" || value === "::";
}

function setAuthCookie(res) {
  const issuedAt = String(Date.now());
  const token = `${issuedAt}.${signAuthPayload(issuedAt)}`;
  res.setHeader(
    "Set-Cookie",
    `${authCookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${authMaxAgeSeconds}`
  );
}

function verifyAuthToken(token) {
  if (!token || !token.includes(".")) {
    return false;
  }

  const [issuedAt, signature] = token.split(".", 2);
  const issuedMs = Number(issuedAt);
  if (!Number.isFinite(issuedMs) || Date.now() - issuedMs > authMaxAgeSeconds * 1000) {
    return false;
  }

  return timingSafeEqualString(signature, signAuthPayload(issuedAt));
}

function signAuthPayload(payload) {
  return createHmac("sha256", authSecret).update(`${payload}:${accessCode}`).digest("base64url");
}

function timingSafeEqualString(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index === -1) {
      continue;
    }

    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) {
      cookies[key] = value;
    }
  }
  return cookies;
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
    const filename = parseMultipartFilename(disposition);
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

function parseMultipartFilename(disposition) {
  const encoded = disposition.match(/filename\*=([^;]+)/i)?.[1];
  if (encoded) {
    const value = encoded.trim().replace(/^"|"$/g, "");
    const match = value.match(/^([^']*)''(.+)$/);
    if (match) {
      try {
        return decodeURIComponent(match[2]);
      } catch {
        return match[2];
      }
    }
  }

  const plain = disposition.match(/filename="([^"]*)"/i)?.[1];
  if (plain === undefined) {
    return undefined;
  }

  return decodeLatin1HeaderValue(plain);
}

function decodeLatin1HeaderValue(value) {
  if (!value) {
    return value;
  }

  try {
    const decoded = Buffer.from(value, "latin1").toString("utf8");
    return decoded.includes("\uFFFD") ? value : decoded;
  } catch {
    return value;
  }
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
      `OpenAI network request failed: ${detail}. If this network requires a local proxy, set HTTPS_PROXY and HTTP_PROXY in .env, then run npm run service:restart.`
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

async function persistImages(result, outputFormat, metadata) {
  const images = Array.isArray(result?.data) ? result.data : [];
  const saved = [];
  const ext = outputFormat === "jpeg" ? "jpg" : outputFormat;

  for (let index = 0; index < images.length; index += 1) {
    const b64 = images[index]?.b64_json;
    if (!b64) {
      continue;
    }

    const createdAt = new Date().toISOString();
    const stamp = createdAt.replace(/[:.]/g, "-");
    const fileName = `${stamp}-${index + 1}.${ext}`;
    const filePath = path.join(outputDir, fileName);
    const revisedPrompt = images[index]?.revised_prompt || null;
    const imageMetadata = {
      fileName,
      createdAt,
      prompt: metadata.prompt || null,
      revisedPrompt,
      mode: metadata.mode || null,
      size: metadata.size || null,
      quality: metadata.quality || null,
      outputFormat: metadata.outputFormat || outputFormat
    };
    await writeFile(filePath, Buffer.from(b64, "base64"));
    await writeFile(
      path.join(outputDir, getMetadataFileName(fileName)),
      `${JSON.stringify(imageMetadata, null, 2)}\n`
    );
    saved.push({
      url: `/outputs/${fileName}`,
      fileName,
      createdAt,
      prompt: imageMetadata.prompt,
      revisedPrompt,
      mode: imageMetadata.mode,
      imageSize: imageMetadata.size,
      quality: imageMetadata.quality,
      outputFormat: imageMetadata.outputFormat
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
