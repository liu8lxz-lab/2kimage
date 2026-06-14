const form = document.querySelector("#imageForm");
const promptInput = document.querySelector("#prompt");
const configStatus = document.querySelector("#configStatus");
const runStatus = document.querySelector("#runStatus");
const submitButton = document.querySelector("#submitButton");
const clearButton = document.querySelector("#clearButton");
const resultGrid = document.querySelector("#resultGrid");
const uploadArea = document.querySelector("#uploadArea");
const imageInput = document.querySelector("#images");
const fileList = document.querySelector("#fileList");
const sizePreset = document.querySelector("#sizePreset");
const customSizeWrap = document.querySelector("#customSizeWrap");
const customSize = document.querySelector("#customSize");
const outputFormat = document.querySelector("#outputFormat");
const compressionWrap = document.querySelector("#compressionWrap");
const compression = document.querySelector("#compression");
const historyList = document.querySelector("#historyList");
const historyStatus = document.querySelector("#historyStatus");
const refreshHistoryButton = document.querySelector("#refreshHistoryButton");
const appShell = document.querySelector("#appShell");
const authScreen = document.querySelector("#authScreen");
const loginForm = document.querySelector("#loginForm");
const accessCodeInput = document.querySelector("#accessCode");
const loginButton = document.querySelector("#loginButton");
const loginIntro = document.querySelector("#loginIntro");
const loginStatus = document.querySelector("#loginStatus");
const imageToolTab = document.querySelector("#imageToolTab");
const pptToolTab = document.querySelector("#pptToolTab");
const diagramToolTab = document.querySelector("#diagramToolTab");
const pptForm = document.querySelector("#pptForm");
const pptTitle = document.querySelector("#pptTitle");
const pptNotes = document.querySelector("#pptNotes");
const pptImage = document.querySelector("#pptImage");
const pptFileList = document.querySelector("#pptFileList");
const pptSubmitButton = document.querySelector("#pptSubmitButton");
const diagramForm = document.querySelector("#diagramForm");
const diagramTitle = document.querySelector("#diagramTitle");
const diagramType = document.querySelector("#diagramType");
const diagramRenderMode = document.querySelector("#diagramRenderMode");
const diagramImagegenSettings = document.querySelector("#diagramImagegenSettings");
const diagramApiSettings = document.querySelector("#diagramApiSettings");
const diagramApiSize = document.querySelector("#diagramApiSize");
const diagramApiQuality = document.querySelector("#diagramApiQuality");
const diagramContent = document.querySelector("#diagramContent");
const diagramNotes = document.querySelector("#diagramNotes");
const diagramSubmitButton = document.querySelector("#diagramSubmitButton");
const pptJobList = document.querySelector("#pptJobList");
const pptDetailView = document.querySelector("#pptDetailView");
const diagramJobList = document.querySelector("#diagramJobList");
const diagramDetailView = document.querySelector("#diagramDetailView");
const refreshPptJobsButton = document.querySelector("#refreshPptJobsButton");
const outputTitle = document.querySelector("#outputTitle");

const pptLogLineLimit = 30;
const diagramLogLineLimit = 30;
const imageJobPollIntervalMs = 2000;
const imageJobMaxWaitMs = 20 * 60 * 1000;
const resultHistory = [];
let recentImages = [];
let pptJobs = [];
let diagramJobs = [];
let currentPptJobId = null;
let currentPptJob = null;
let currentDiagramJobId = null;
let currentDiagramJob = null;
let appConfig = null;
let currentTool = "image";
let pptPollTimer = null;
let pptDetailPollTimer = null;
let diagramPollTimer = null;
let diagramDetailPollTimer = null;

init();

async function init() {
  bindEvents();
  syncDiagramRenderControls();
  const config = await loadConfig();
  if (config?.authenticated) {
    showApp();
    await Promise.all([loadHistory(), applyRouteFromHash()]);
  } else {
    showLogin(config);
  }
}

function bindEvents() {
  form.addEventListener("submit", handleSubmit);
  pptForm.addEventListener("submit", handlePptSubmit);
  diagramForm.addEventListener("submit", handleDiagramSubmit);
  diagramRenderMode.addEventListener("change", syncDiagramRenderControls);
  loginForm.addEventListener("submit", handleLogin);
  clearButton.addEventListener("click", clearActiveForm);
  refreshHistoryButton.addEventListener("click", loadHistory);
  refreshPptJobsButton.addEventListener("click", () => {
    if (currentTool === "diagram") {
      if (currentDiagramJobId) {
        void loadDiagramJobDetail(currentDiagramJobId);
        return;
      }
      void loadDiagramJobs();
      return;
    }
    if (currentPptJobId) {
      void loadPptJobDetail(currentPptJobId);
      return;
    }
    void loadPptJobs();
  });
  imageInput.addEventListener("change", renderFileList);
  pptImage.addEventListener("change", renderPptFileList);
  sizePreset.addEventListener("change", syncSizeControls);
  outputFormat.addEventListener("change", syncFormatControls);
  imageToolTab.addEventListener("click", () => {
    setTool("image");
    clearHashRoute();
  });
  pptToolTab.addEventListener("click", navigateToPptQueue);
  diagramToolTab.addEventListener("click", navigateToDiagramQueue);
  window.addEventListener("hashchange", () => {
    if (!appShell.hidden) {
      void applyRouteFromHash();
    }
  });

  for (const input of form.elements.mode) {
    input.addEventListener("change", syncMode);
  }

  syncMode();
  syncSizeControls();
  syncFormatControls();
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    const data = await parseApiResponse(response);
    if (!data.ok) {
      throw new Error(data.error || "无法读取本地配置");
    }
    appConfig = data;
    configStatus.textContent = data.hasApiKey
      ? `${data.model} 已连接本地密钥 · ${data.lanUrl || "局域网地址未配置"}`
      : `${data.model} 缺少 OPENAI_API_KEY`;
    configStatus.classList.toggle("warning", !data.hasApiKey);
    if (currentTool === "ppt" && !currentPptJobId) {
      setStatus(formatPptStatusLine(), !data.pptJobsEnabled);
    } else if (currentTool === "diagram" && !currentDiagramJobId) {
      setStatus(formatDiagramStatusLine(), !data.diagramJobsEnabled);
    }
    return data;
  } catch {
    configStatus.textContent = "无法读取本地配置";
    configStatus.classList.add("warning");
    showLogin(null, "无法读取本地配置");
    return null;
  }
}

async function handleLogin(event) {
  event.preventDefault();

  const code = accessCodeInput.value.trim();
  if (!code && appConfig?.requiresAuth) {
    setLoginStatus("请输入访问码", true);
    accessCodeInput.focus();
    return;
  }

  loginButton.disabled = true;
  setLoginStatus("验证中...");

  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ code })
    });
    const data = await parseApiResponse(response);
    if (!data.ok) {
      throw new Error(data.error || "访问码验证失败");
    }

    await loadConfig();
    showApp();
    await Promise.all([loadHistory(), applyRouteFromHash()]);
    if (currentTool === "image") {
      setStatus("等待生成");
    }
  } catch (error) {
    setLoginStatus(error.message || "访问码验证失败", true);
  } finally {
    loginButton.disabled = false;
  }
}

function showApp() {
  authScreen.hidden = true;
  appShell.hidden = false;
  setTool(currentTool);
}

function showLogin(config, message = "") {
  appShell.hidden = true;
  authScreen.hidden = false;
  stopPptPolling();
  stopPptDetailPolling();
  stopDiagramPolling();
  stopDiagramDetailPolling();
  loginIntro.textContent = config?.lanUrl
    ? `局域网入口：${config.lanUrl}`
    : "请输入访问码后继续";
  setLoginStatus(message || (config?.requiresAuth ? "请输入共享访问码" : "服务未配置访问码，局域网访问已锁定"), !config?.requiresAuth);
  accessCodeInput.focus();
}

function setTool(tool, options = {}) {
  currentTool = tool;
  const isImage = tool === "image";
  const isPpt = tool === "ppt";
  const isDiagram = tool === "diagram";
  const isPptDetail = isPpt && options.detail;
  const isDiagramDetail = isDiagram && options.detail;
  form.hidden = !isImage;
  pptForm.hidden = !isPpt;
  diagramForm.hidden = !isDiagram;
  resultGrid.hidden = !isImage;
  pptJobList.hidden = !isPpt || isPptDetail;
  pptDetailView.hidden = !isPpt || !isPptDetail;
  diagramJobList.hidden = !isDiagram || isDiagramDetail;
  diagramDetailView.hidden = !isDiagram || !isDiagramDetail;
  refreshPptJobsButton.hidden = isImage;
  refreshPptJobsButton.textContent = (isPptDetail || isDiagramDetail) ? "刷新详情" : "刷新任务";
  imageToolTab.classList.toggle("active", isImage);
  pptToolTab.classList.toggle("active", isPpt);
  diagramToolTab.classList.toggle("active", isDiagram);
  outputTitle.textContent = isPpt
    ? (isPptDetail ? "PPT 任务详情" : "图片转 PPT 队列")
    : isDiagram
      ? (isDiagramDetail ? "科研图任务详情" : "科研图任务队列")
      : "输出";
  clearButton.textContent = isImage ? "清空" : "清空表单";
  setStatus(isPpt
    ? (isPptDetail ? formatPptDetailStatusLine(currentPptJob) : formatPptStatusLine())
    : isDiagram
      ? (isDiagramDetail ? formatDiagramDetailStatusLine(currentDiagramJob) : formatDiagramStatusLine())
      : "等待生成");
  if (isPpt) {
    stopDiagramPolling();
    stopDiagramDetailPolling();
    currentDiagramJobId = null;
    currentDiagramJob = null;
    if (isPptDetail) {
      stopPptPolling();
    } else {
      currentPptJobId = null;
      currentPptJob = null;
      stopPptDetailPolling();
      if (!options.skipLoad) {
        void loadPptJobs();
      }
    }
  } else if (isDiagram) {
    stopPptPolling();
    stopPptDetailPolling();
    currentPptJobId = null;
    currentPptJob = null;
    if (isDiagramDetail) {
      stopDiagramPolling();
    } else {
      currentDiagramJobId = null;
      currentDiagramJob = null;
      stopDiagramDetailPolling();
      if (!options.skipLoad) {
        void loadDiagramJobs();
      }
    }
  } else {
    stopPptPolling();
    stopPptDetailPolling();
    stopDiagramPolling();
    stopDiagramDetailPolling();
    currentPptJobId = null;
    currentPptJob = null;
    currentDiagramJobId = null;
    currentDiagramJob = null;
  }
}

async function handleSubmit(event) {
  event.preventDefault();

  const prompt = promptInput.value.trim();
  if (!prompt) {
    setStatus("请输入提示词", true);
    promptInput.focus();
    return;
  }

  const mode = getMode();
  if (mode === "edit" && imageInput.files.length === 0) {
    setStatus("请选择参考图", true);
    imageInput.focus();
    return;
  }

  submitButton.disabled = true;
  setStatus("提交生成任务中...");

  try {
    const data = mode === "edit"
      ? await submitEdit(prompt)
      : await submitGenerate(prompt);

    if (!data.ok) {
      throw new Error(data.error || "生成失败");
    }

    const result = data.job ? await waitForImageJob(data.job) : data;
    renderResults(result.images || []);
    await loadHistory();
    setStatus(`完成 ${result.images?.length || 0} 张`);
  } catch (error) {
    setStatus(error.message || "生成失败", true);
  } finally {
    submitButton.disabled = false;
  }
}

async function handlePptSubmit(event) {
  event.preventDefault();

  if (pptImage.files.length !== 1) {
    setStatus("请选择一张 PNG、JPEG 或 WebP 图片", true);
    pptImage.focus();
    return;
  }

  pptSubmitButton.disabled = true;
  setStatus("提交任务中...");

  try {
    const body = new FormData();
    body.append("title", pptTitle.value.trim());
    body.append("notes", pptNotes.value.trim());
    body.append("image", pptImage.files[0]);

    const response = await fetch("/api/ppt/jobs", {
      method: "POST",
      body
    });
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "任务提交失败");
    }

    clearPptForm();
    setStatus("已提交，等待本机审核运行");
    await loadPptJobs();
  } catch (error) {
    setStatus(error.message || "任务提交失败", true);
  } finally {
    pptSubmitButton.disabled = false;
  }
}

async function handleDiagramSubmit(event) {
  event.preventDefault();

  const content = diagramContent.value.trim();
  if (!content) {
    setStatus("请输入研究内容", true);
    diagramContent.focus();
    return;
  }

  diagramSubmitButton.disabled = true;
  setStatus("提交科研图任务中...");

  try {
    const response = await fetch("/api/diagram/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        title: diagramTitle.value.trim(),
        diagramType: diagramType.value,
        renderMode: diagramRenderMode.value,
        size: diagramRenderMode.value === "api" ? diagramApiSize.value : undefined,
        quality: diagramRenderMode.value === "api" ? diagramApiQuality.value : undefined,
        content,
        notes: diagramNotes.value.trim()
      })
    });
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "科研图任务提交失败");
    }

    clearDiagramForm();
    setStatus("已提交，等待本机审核运行");
    await loadDiagramJobs();
  } catch (error) {
    setStatus(error.message || "科研图任务提交失败", true);
  } finally {
    diagramSubmitButton.disabled = false;
  }
}

async function submitGenerate(prompt) {
  const response = await fetch("/api/generate/jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      prompt,
      size: getSize(),
      quality: document.querySelector("#quality").value,
      output_format: outputFormat.value,
      output_compression: getCompression(),
      n: document.querySelector("#count").value
    })
  });

  return parseApiResponse(response);
}

async function submitEdit(prompt) {
  const body = new FormData();
  body.append("prompt", prompt);
  body.append("size", getSize());
  body.append("quality", document.querySelector("#quality").value);
  body.append("output_format", outputFormat.value);
  body.append("output_compression", getCompression());
  body.append("n", document.querySelector("#count").value);

  for (const file of imageInput.files) {
    body.append("images", file);
  }

  const response = await fetch("/api/edit/jobs", {
    method: "POST",
    body
  });

  return parseApiResponse(response);
}

async function waitForImageJob(initialJob) {
  let job = initialJob;
  const startedAt = Date.now();

  while (true) {
    if (job.status === "completed") {
      return {
        ok: true,
        images: job.images || []
      };
    }

    if (job.status === "failed") {
      throw new Error(job.error || "生成失败");
    }

    if (Date.now() - startedAt > imageJobMaxWaitMs) {
      throw new Error("生成仍在后台进行，请稍后刷新历史记录查看结果");
    }

    setStatus(`生成中... ${formatElapsed(Date.now() - startedAt)}`);
    await delay(imageJobPollIntervalMs);

    const response = await fetch(`/api/image-jobs/${encodeURIComponent(job.id)}`);
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      throw new Error(data.error || "请先输入访问码");
    }
    if (!data.ok) {
      throw new Error(data.error || "生成状态读取失败");
    }

    job = data.job || job;
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function formatElapsed(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) {
    return `${seconds} 秒`;
  }
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function renderResults(images, options = {}) {
  if (!images.length) {
    resultGrid.innerHTML = `<div class="empty-state">没有返回图片</div>`;
    return;
  }

  const visibleImages = options.replace ? images : [...images, ...resultHistory];
  if (!options.replace) {
    resultHistory.unshift(...images);
  }

  resultGrid.innerHTML = visibleImages.map((image) => `
    <article class="result-item">
      <a href="${image.url}" target="_blank" rel="noreferrer">
        <img src="${image.url}" alt="${escapeHtml(image.fileName)}">
      </a>
      <div class="result-body">
        <div class="result-meta">
          <span>${escapeHtml(image.fileName)}</span>
          <a class="download-link" href="${image.url}" download>下载</a>
        </div>
        <div class="result-detail">
          <div class="detail-row">
            <span>${escapeHtml(formatMode(image.mode))}</span>
            <span>${escapeHtml(image.imageSize || "未知尺寸")}</span>
            <span>${escapeHtml(image.quality || "未知质量")}</span>
            <span>${escapeHtml(image.outputFormat || getFormatFromFileName(image.fileName))}</span>
          </div>
          <div class="prompt-block">
            <span>原始提示词</span>
            <p>${image.prompt ? escapeHtml(image.prompt) : "未记录提示词"}</p>
          </div>
          ${image.revisedPrompt ? `
            <div class="prompt-block">
              <span>Revised prompt</span>
              <p>${escapeHtml(image.revisedPrompt)}</p>
            </div>
          ` : ""}
        </div>
      </div>
    </article>
  `).join("");
}

async function loadHistory() {
  historyStatus.textContent = "读取最近记录中...";
  refreshHistoryButton.disabled = true;

  try {
    const response = await fetch("/api/history");
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "历史记录读取失败");
    }

    recentImages = data.images || [];
    renderHistory();
    historyStatus.textContent = recentImages.length ? `最近 ${recentImages.length} 张` : "暂无历史";
  } catch (error) {
    historyStatus.textContent = error.message || "历史记录读取失败";
    historyStatus.classList.add("warning");
  } finally {
    refreshHistoryButton.disabled = false;
  }
}

async function parseApiResponse(response) {
  const text = await response.text();
  let data = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (data && typeof data === "object") {
    if (!response.ok && data.ok === undefined) {
      return {
        ok: false,
        error: data.error || `请求失败，HTTP ${response.status}`
      };
    }
    return data;
  }

  return {
    ok: false,
    error: buildNonJsonError(response, text),
    status: response.status,
    nonJson: true
  };
}

function buildNonJsonError(response, text) {
  const cleaned = stripHtml(text).trim();
  if (response.url?.includes("liaison.cloud/dashboard/login")) {
    return "未检测到 Liaison 分享会话。请从最新的 /s/ 分享链接进入，不要复制跳转后的根地址。";
  }
  if (response.status === 401 || response.status === 403) {
    return "Liaison 分享会话不可用。请重新打开最新的 /s/ 分享链接；如果刚打开仍报错，可能是远程隧道拥塞，请刷新或稍后重试。";
  }
  if (response.status === 524) {
    return "Cloudflare 等待生成结果超时。生成可能仍在后台完成，请刷新历史记录查看结果。";
  }
  if (cleaned) {
    return `服务返回了非 JSON 响应，HTTP ${response.status}: ${cleaned.slice(0, 180)}`;
  }
  return `服务返回了空响应，HTTP ${response.status}`;
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
}

async function applyRouteFromHash() {
  const route = getHashRoute();
  if (route.type === "diagram-detail") {
    currentDiagramJobId = route.jobId;
    setTool("diagram", { detail: true, skipLoad: true });
    await loadDiagramJobDetail(route.jobId);
    return;
  }

  if (route.type === "diagram") {
    setTool("diagram", { skipLoad: true });
    await loadDiagramJobs();
    return;
  }

  if (route.type === "ppt-detail") {
    currentPptJobId = route.jobId;
    setTool("ppt", { detail: true, skipLoad: true });
    await loadPptJobDetail(route.jobId);
    return;
  }

  if (route.type === "ppt") {
    setTool("ppt", { skipLoad: true });
    await loadPptJobs();
    return;
  }

  setTool("image", { skipLoad: true });
}

function getHashRoute() {
  const rawHash = window.location.hash.replace(/^#/, "");
  if (rawHash.startsWith("diagram-job=")) {
    return {
      type: "diagram-detail",
      jobId: decodeURIComponent(rawHash.slice("diagram-job=".length))
    };
  }
  if (rawHash === "diagram") {
    return { type: "diagram" };
  }
  if (rawHash.startsWith("ppt-job=")) {
    return {
      type: "ppt-detail",
      jobId: decodeURIComponent(rawHash.slice("ppt-job=".length))
    };
  }
  if (rawHash === "ppt") {
    return { type: "ppt" };
  }
  return { type: "image" };
}

function navigateToPptQueue() {
  if (window.location.hash === "#ppt") {
    void applyRouteFromHash();
    return;
  }
  window.location.hash = "ppt";
}

function navigateToPptDetail(jobId) {
  const nextHash = `#ppt-job=${encodeURIComponent(jobId)}`;
  if (window.location.hash === nextHash) {
    void loadPptJobDetail(jobId);
    return;
  }
  window.location.hash = nextHash;
}

function navigateToDiagramQueue() {
  if (window.location.hash === "#diagram") {
    void applyRouteFromHash();
    return;
  }
  window.location.hash = "diagram";
}

function navigateToDiagramDetail(jobId) {
  const nextHash = `#diagram-job=${encodeURIComponent(jobId)}`;
  if (window.location.hash === nextHash) {
    void loadDiagramJobDetail(jobId);
    return;
  }
  window.location.hash = nextHash;
}

function clearHashRoute() {
  if (!window.location.hash) {
    return;
  }
  history.pushState(null, "", `${window.location.pathname}${window.location.search}`);
}

async function loadPptJobs() {
  stopPptPolling();
  stopPptDetailPolling();
  refreshPptJobsButton.disabled = true;

  try {
    const response = await fetch("/api/ppt/jobs");
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "PPT 任务读取失败");
    }

    pptJobs = data.jobs || [];
    renderPptJobs();
    if (currentTool === "ppt") {
      setStatus(formatPptStatusLine());
    }
    if (pptJobs.some((job) => job.status === "running")) {
      pptPollTimer = setTimeout(loadPptJobs, 5000);
    }
  } catch (error) {
    if (currentTool === "ppt") {
      setStatus(error.message || "PPT 任务读取失败", true);
    }
  } finally {
    refreshPptJobsButton.disabled = false;
  }
}

async function loadPptJobDetail(jobId, options = {}) {
  stopPptDetailPolling();
  stopPptPolling();
  currentPptJobId = jobId;
  currentPptJob = options.keepCurrent ? currentPptJob : null;
  setTool("ppt", { detail: true, skipLoad: true });
  refreshPptJobsButton.disabled = true;
  if (!options.quiet) {
    setStatus("读取任务详情中...");
  }

  try {
    const response = await fetch(`/api/ppt/jobs/${encodeURIComponent(jobId)}`);
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "PPT 任务详情读取失败");
    }

    currentPptJob = data.job;
    renderPptJobDetail(currentPptJob);
    setStatus(formatPptDetailStatusLine(currentPptJob));
    if (currentPptJob.status === "running") {
      pptDetailPollTimer = setTimeout(() => {
        void loadPptJobDetail(jobId, { quiet: true, keepCurrent: true });
      }, 5000);
    }
  } catch (error) {
    renderPptJobDetailError(jobId, error.message || "PPT 任务详情读取失败");
    setStatus(error.message || "PPT 任务详情读取失败", true);
  } finally {
    refreshPptJobsButton.disabled = false;
  }
}

function renderPptJobs() {
  if (!pptJobs.length) {
    pptJobList.innerHTML = `<div class="empty-state">暂无图片转 PPT 任务</div>`;
    return;
  }

  pptJobList.innerHTML = pptJobs.map((job) => {
    const preview = job.preview ? job.artifacts.find((artifact) => artifact.name === job.preview) : null;
    const pptx = job.mainPptx ? job.artifacts.find((artifact) => artifact.name === job.mainPptx) : null;
    const canRun = canRunPptJobs() && ["pending_review", "failed"].includes(job.status);
    const artifactLinks = job.artifacts.map((artifact) => `
      <a href="${artifact.url}" download>${escapeHtml(formatArtifactLabel(artifact))}</a>
    `).join("");

    return `
      <article class="ppt-job-card" data-job-id="${escapeHtml(job.id)}">
        <div class="ppt-job-main">
          ${preview ? `
            <a class="ppt-preview" href="${preview.url}" target="_blank" rel="noreferrer">
              <img src="${preview.url}" alt="${escapeHtml(job.title)} 预览">
            </a>
          ` : `
            <div class="ppt-preview empty-preview">${escapeHtml(statusText(job.status))}</div>
          `}
          <div class="ppt-job-body">
            <div class="ppt-job-head">
              <div>
                <h3>${escapeHtml(job.title || "未命名图片转 PPT 任务")}</h3>
                <p>${escapeHtml(formatTime(job.createdAt))} · ${escapeHtml(job.source?.originalName || "source image")} · ${escapeHtml(formatBytes(job.source?.size || 0))}</p>
              </div>
              <span class="status-pill ${escapeHtml(job.status)}">${escapeHtml(statusText(job.status))}</span>
            </div>
            ${job.notes ? `<p class="ppt-notes">${escapeHtml(job.notes)}</p>` : ""}
            ${job.error ? `<p class="ppt-error">${escapeHtml(job.error)}</p>` : ""}
            <div class="ppt-actions">
              ${canRun ? `<button class="primary-button compact" type="button" data-run-ppt="${escapeHtml(job.id)}">${job.status === "failed" ? "重试运行" : "审核并运行"}</button>` : ""}
              ${pptx ? `<a class="download-link" href="${pptx.url}" download>下载 PPTX</a>` : ""}
              ${artifactLinks ? `<div class="artifact-links">${artifactLinks}</div>` : ""}
            </div>
          </div>
        </div>
      </article>
    `;
  }).join("");

  for (const button of pptJobList.querySelectorAll("[data-run-ppt]")) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void runPptJob(button.dataset.runPpt);
    });
  }

  for (const link of pptJobList.querySelectorAll("a")) {
    link.addEventListener("click", (event) => event.stopPropagation());
  }

  for (const card of pptJobList.querySelectorAll("[data-job-id]")) {
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.addEventListener("click", () => navigateToPptDetail(card.dataset.jobId));
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }
      event.preventDefault();
      navigateToPptDetail(card.dataset.jobId);
    });
  }
}

function renderPptJobDetail(job) {
  const preview = findPptPreview(job);
  const pptx = findPptx(job);
  const canRun = canRunPptJobs() && ["pending_review", "failed"].includes(job.status);
  const artifactLinks = renderArtifactLinks(job.artifacts || []);
  const logText = getRecentLogLines(job.logTail, pptLogLineLimit);
  const runtime = job.runtime || job.run?.runtime;

  pptDetailView.innerHTML = `
    <article class="ppt-detail-card">
      <header class="ppt-detail-header">
        <button class="secondary-button" type="button" data-back-ppt-queue>返回队列</button>
        <div class="ppt-detail-title">
          <h3>${escapeHtml(job.title || "未命名图片转 PPT 任务")}</h3>
          <p>创建 ${escapeHtml(formatTime(job.createdAt))} · 更新 ${escapeHtml(formatTime(job.updatedAt))}</p>
        </div>
        <span class="status-pill ${escapeHtml(job.status)}">${escapeHtml(statusText(job.status))}</span>
      </header>

      <div class="ppt-detail-grid">
        ${preview ? `
          <a class="ppt-preview ppt-detail-preview" href="${preview.url}" target="_blank" rel="noreferrer">
            <img src="${preview.url}" alt="${escapeHtml(job.title)} 预览">
          </a>
        ` : `
          <div class="ppt-preview ppt-detail-preview empty-preview">${escapeHtml(statusText(job.status))}</div>
        `}
        <div class="ppt-detail-info">
          <div class="detail-row">
            <span>${escapeHtml(job.id)}</span>
            <span>${escapeHtml(job.source?.originalName || "source image")}</span>
            <span>${escapeHtml(formatBytes(job.source?.size || 0))}</span>
            <span>${escapeHtml(job.source?.contentType || "未知类型")}</span>
          </div>
          ${runtime ? `
            <div class="prompt-block">
              <span>运行环境</span>
              <p>${escapeHtml(formatPptRuntimeLine(runtime))}</p>
            </div>
          ` : ""}
          ${job.notes ? `
            <div class="prompt-block">
              <span>复刻备注</span>
              <p>${escapeHtml(job.notes)}</p>
            </div>
          ` : ""}
          ${job.error ? `<p class="ppt-error">${escapeHtml(job.error)}</p>` : ""}
          <div class="ppt-actions">
            ${canRun ? `<button class="primary-button compact" type="button" data-run-ppt="${escapeHtml(job.id)}">${job.status === "failed" ? "重试运行" : "审核并运行"}</button>` : ""}
            ${pptx ? `<a class="download-link" href="${pptx.url}" download>下载 PPTX</a>` : ""}
            ${artifactLinks ? `<div class="artifact-links">${artifactLinks}</div>` : ""}
          </div>
        </div>
      </div>

      <section class="ppt-log-panel">
        <div class="ppt-log-head">
          <h3>最新日志</h3>
          <p>最近 ${pptLogLineLimit} 行</p>
        </div>
        <pre class="ppt-log-output">${escapeHtml(logText || "暂无日志")}</pre>
      </section>
    </article>
  `;

  const backButton = pptDetailView.querySelector("[data-back-ppt-queue]");
  backButton?.addEventListener("click", navigateToPptQueue);

  const runButton = pptDetailView.querySelector("[data-run-ppt]");
  runButton?.addEventListener("click", () => {
    void runPptJob(runButton.dataset.runPpt);
  });
}

function renderPptJobDetailError(jobId, message) {
  pptDetailView.innerHTML = `
    <article class="ppt-detail-card">
      <header class="ppt-detail-header">
        <button class="secondary-button" type="button" data-back-ppt-queue>返回队列</button>
        <div class="ppt-detail-title">
          <h3>任务详情读取失败</h3>
          <p>${escapeHtml(jobId)}</p>
        </div>
        <span class="status-pill failed">失败</span>
      </header>
      <p class="ppt-error">${escapeHtml(message)}</p>
    </article>
  `;
  pptDetailView.querySelector("[data-back-ppt-queue]")?.addEventListener("click", navigateToPptQueue);
}

async function runPptJob(jobId) {
  setStatus("启动 Codex 中...");

  try {
    const response = await fetch(`/api/ppt/jobs/${encodeURIComponent(jobId)}/run`, {
      method: "POST"
    });
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "启动失败");
    }

    setStatus("已启动，运行中会自动刷新");
    if (currentPptJobId === jobId) {
      await loadPptJobDetail(jobId);
      return;
    }
    await loadPptJobs();
  } catch (error) {
    setStatus(error.message || "启动失败", true);
  }
}

async function loadDiagramJobs() {
  stopDiagramPolling();
  stopDiagramDetailPolling();
  refreshPptJobsButton.disabled = true;

  try {
    const response = await fetch("/api/diagram/jobs");
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "科研图任务读取失败");
    }

    diagramJobs = data.jobs || [];
    renderDiagramJobs();
    if (currentTool === "diagram") {
      setStatus(formatDiagramStatusLine());
    }
    if (diagramJobs.some((job) => job.status === "running")) {
      diagramPollTimer = setTimeout(loadDiagramJobs, 5000);
    }
  } catch (error) {
    if (currentTool === "diagram") {
      setStatus(error.message || "科研图任务读取失败", true);
    }
  } finally {
    refreshPptJobsButton.disabled = false;
  }
}

async function loadDiagramJobDetail(jobId, options = {}) {
  stopDiagramDetailPolling();
  stopDiagramPolling();
  currentDiagramJobId = jobId;
  currentDiagramJob = options.keepCurrent ? currentDiagramJob : null;
  setTool("diagram", { detail: true, skipLoad: true });
  refreshPptJobsButton.disabled = true;
  if (!options.quiet) {
    setStatus("读取科研图任务详情中...");
  }

  try {
    const response = await fetch(`/api/diagram/jobs/${encodeURIComponent(jobId)}`);
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "科研图任务详情读取失败");
    }

    currentDiagramJob = data.job;
    renderDiagramJobDetail(currentDiagramJob);
    setStatus(formatDiagramDetailStatusLine(currentDiagramJob));
    if (currentDiagramJob.status === "running") {
      diagramDetailPollTimer = setTimeout(() => {
        void loadDiagramJobDetail(jobId, { quiet: true, keepCurrent: true });
      }, 5000);
    }
  } catch (error) {
    renderDiagramJobDetailError(jobId, error.message || "科研图任务详情读取失败");
    setStatus(error.message || "科研图任务详情读取失败", true);
  } finally {
    refreshPptJobsButton.disabled = false;
  }
}

function renderDiagramJobs() {
  if (!diagramJobs.length) {
    diagramJobList.innerHTML = `<div class="empty-state">暂无科研图任务</div>`;
    return;
  }

  diagramJobList.innerHTML = diagramJobs.map((job) => {
    const preview = findDiagramPreview(job);
    const report = findDiagramReport(job);
    const canRun = canRunDiagramJobs() && ["pending_review", "failed"].includes(job.status);
    const bestText = job.bestVariant ? ` · 推荐 ${job.bestVariant}` : "";

    return `
      <article class="diagram-job-card" data-diagram-job-id="${escapeHtml(job.id)}">
        <div class="diagram-job-main">
          ${preview ? `
            <a class="diagram-preview" href="${preview.url}" target="_blank" rel="noreferrer">
              <img src="${preview.url}" alt="${escapeHtml(job.title)} 预览">
            </a>
          ` : `
            <div class="diagram-preview empty-preview">${escapeHtml(statusText(job.status))}</div>
          `}
          <div class="diagram-job-body">
            <div class="diagram-job-head">
              <div>
                <h3>${escapeHtml(job.title || "未命名科研图任务")}</h3>
                <p>${escapeHtml(formatTime(job.createdAt))} · ${escapeHtml(job.diagramTypeLabel || formatDiagramType(job.diagramType))} · ${escapeHtml(formatDiagramSettingsLine(job))} · ${escapeHtml(job.source?.charCount || 0)} 字${escapeHtml(bestText)}</p>
              </div>
              <span class="status-pill ${escapeHtml(job.status)}">${escapeHtml(statusText(job.status))}</span>
            </div>
            ${job.notes ? `<p class="diagram-notes">${escapeHtml(job.notes)}</p>` : ""}
            ${job.error ? `<p class="diagram-error">${escapeHtml(job.error)}</p>` : ""}
            <div class="diagram-actions">
              ${canRun ? `<button class="primary-button compact" type="button" data-run-diagram="${escapeHtml(job.id)}">${job.status === "failed" ? "重试运行" : "审核并运行"}</button>` : ""}
              ${report ? `<a class="download-link" href="${report.url}" download>下载报告</a>` : ""}
              ${renderArtifactLinks((job.artifacts || []).filter((artifact) => ["planner", "review", "report"].includes(artifact.kind)))}
            </div>
          </div>
        </div>
      </article>
    `;
  }).join("");

  for (const button of diagramJobList.querySelectorAll("[data-run-diagram]")) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      void runDiagramJob(button.dataset.runDiagram);
    });
  }

  for (const link of diagramJobList.querySelectorAll("a")) {
    link.addEventListener("click", (event) => event.stopPropagation());
  }

  for (const card of diagramJobList.querySelectorAll("[data-diagram-job-id]")) {
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.addEventListener("click", () => navigateToDiagramDetail(card.dataset.diagramJobId));
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }
      event.preventDefault();
      navigateToDiagramDetail(card.dataset.diagramJobId);
    });
  }
}

function renderDiagramJobDetail(job) {
  const previews = findDiagramPreviews(job);
  const report = findDiagramReport(job);
  const canRun = canRunDiagramJobs() && ["pending_review", "failed"].includes(job.status);
  const artifactLinks = renderArtifactLinks(job.artifacts || []);
  const logText = getRecentLogLines(job.logTail, diagramLogLineLimit);
  const planner = job.planner || {};
  const review = job.review || {};
  const bestVariant = job.bestVariant || review?.overallRecommendation?.bestVariant || review?.overall_recommendation?.best_variant || "";

  diagramDetailView.innerHTML = `
    <article class="diagram-detail-card">
      <header class="diagram-detail-header">
        <button class="secondary-button" type="button" data-back-diagram-queue>返回队列</button>
        <div class="diagram-detail-title">
          <h3>${escapeHtml(job.title || "未命名科研图任务")}</h3>
          <p>创建 ${escapeHtml(formatTime(job.createdAt))} · 更新 ${escapeHtml(formatTime(job.updatedAt))} · ${escapeHtml(job.diagramTypeLabel || formatDiagramType(job.diagramType))} · ${escapeHtml(formatDiagramSettingsLine(job))}</p>
        </div>
        <span class="status-pill ${escapeHtml(job.status)}">${escapeHtml(statusText(job.status))}</span>
      </header>

      <section class="diagram-summary-panel">
        <div class="diagram-summary-card">
          <span>原文摘要</span>
          <p>${escapeHtml(planner.inputSummary || job.source?.preview || "暂无摘要")}</p>
        </div>
        <div class="diagram-summary-card">
          <span>核心问题</span>
          <p>${escapeHtml(planner.coreQuestion || "暂无核心问题")}</p>
        </div>
        <div class="diagram-summary-card">
          <span>最佳推荐</span>
          <p>${escapeHtml(bestVariant || "暂无推荐")}</p>
        </div>
      </section>

      ${previews.length ? `
        <section class="diagram-variant-grid">
          ${previews.map((artifact) => renderDiagramVariantCard(job, artifact)).join("")}
        </section>
      ` : `
        <div class="diagram-preview empty-preview diagram-empty-large">${escapeHtml(statusText(job.status))}</div>
      `}

      <section class="diagram-detail-grid">
        <div class="diagram-detail-info">
          <div class="prompt-block">
            <span>必须出现标签</span>
            <p>${escapeHtml(formatList(planner.mustIncludeLabels))}</p>
          </div>
          <div class="prompt-block">
            <span>禁止误导点</span>
            <p>${escapeHtml(formatList(planner.avoidMisleading))}</p>
          </div>
          <div class="prompt-block">
            <span>关键实体</span>
            <p>${escapeHtml(formatEntities(planner.entities))}</p>
          </div>
        </div>
        <div class="diagram-detail-info">
          <div class="prompt-block">
            <span>三套提示词</span>
            <p>${escapeHtml(formatDiagramPrompts(planner.variants))}</p>
          </div>
          ${job.error ? `<p class="diagram-error">${escapeHtml(job.error)}</p>` : ""}
          <div class="diagram-actions">
            ${canRun ? `<button class="primary-button compact" type="button" data-run-diagram="${escapeHtml(job.id)}">${job.status === "failed" ? "重试运行" : "审核并运行"}</button>` : ""}
            ${report ? `<a class="download-link" href="${report.url}" download>下载 Markdown 报告</a>` : ""}
            ${artifactLinks ? `<div class="artifact-links">${artifactLinks}</div>` : ""}
          </div>
        </div>
      </section>

      <section class="ppt-log-panel">
        <div class="ppt-log-head">
          <h3>最新日志</h3>
          <p>最近 ${diagramLogLineLimit} 行</p>
        </div>
        <pre class="ppt-log-output">${escapeHtml(logText || "暂无日志")}</pre>
      </section>
    </article>
  `;

  diagramDetailView.querySelector("[data-back-diagram-queue]")?.addEventListener("click", navigateToDiagramQueue);
  diagramDetailView.querySelector("[data-run-diagram]")?.addEventListener("click", (event) => {
    void runDiagramJob(event.currentTarget.dataset.runDiagram);
  });
}

function renderDiagramVariantCard(job, artifact) {
  const variant = getDiagramVariantReview(job, artifact.name);
  const plannerVariant = getDiagramPlannerVariant(job, artifact.name);
  const isBest = job.bestVariant === artifact.name;
  const title = plannerVariant?.styleName || variant?.styleName || artifact.name;
  const score = variant ? `${formatScore(variant.overallScore ?? variant.overall_score ?? variant.score)} 分` : "未评分";

  return `
    <article class="diagram-variant-card ${isBest ? "best" : ""}">
      <a class="diagram-preview diagram-variant-preview" href="${artifact.url}" target="_blank" rel="noreferrer">
        <img src="${artifact.url}" alt="${escapeHtml(title)}">
      </a>
      <div class="diagram-variant-body">
        <div class="diagram-variant-title">
          <h3>${escapeHtml(title)}</h3>
          <span>${escapeHtml(isBest ? `推荐 · ${score}` : score)}</span>
        </div>
        <div class="detail-row">
          <span>逻辑 ${escapeHtml(formatScore(variant?.logicScore ?? variant?.logic_score))}</span>
          <span>标签 ${escapeHtml(formatScore(variant?.labelAccuracyScore ?? variant?.label_accuracy_score))}</span>
          <span>视觉 ${escapeHtml(formatScore(variant?.visualScore ?? variant?.visual_score))}</span>
        </div>
        <div class="prompt-block">
          <span>审核结论</span>
          <p>${escapeHtml(formatVariantFindings(variant))}</p>
        </div>
      </div>
    </article>
  `;
}

function renderDiagramJobDetailError(jobId, message) {
  diagramDetailView.innerHTML = `
    <article class="diagram-detail-card">
      <header class="diagram-detail-header">
        <button class="secondary-button" type="button" data-back-diagram-queue>返回队列</button>
        <div class="diagram-detail-title">
          <h3>科研图任务详情读取失败</h3>
          <p>${escapeHtml(jobId)}</p>
        </div>
        <span class="status-pill failed">失败</span>
      </header>
      <p class="diagram-error">${escapeHtml(message)}</p>
    </article>
  `;
  diagramDetailView.querySelector("[data-back-diagram-queue]")?.addEventListener("click", navigateToDiagramQueue);
}

async function runDiagramJob(jobId) {
  setStatus("启动 Codex 中...");

  try {
    const response = await fetch(`/api/diagram/jobs/${encodeURIComponent(jobId)}/run`, {
      method: "POST"
    });
    const data = await parseApiResponse(response);
    if (response.status === 401 || response.status === 403) {
      showLogin(appConfig, data.error || "请先输入访问码");
      return;
    }
    if (!data.ok) {
      throw new Error(data.error || "启动失败");
    }

    setStatus("已启动，运行中会自动刷新");
    if (currentDiagramJobId === jobId) {
      await loadDiagramJobDetail(jobId);
      return;
    }
    await loadDiagramJobs();
  } catch (error) {
    setStatus(error.message || "启动失败", true);
  }
}

function renderHistory() {
  historyStatus.classList.remove("warning");

  if (!recentImages.length) {
    historyList.innerHTML = `<div class="history-empty">暂无生成记录</div>`;
    return;
  }

  const loadThumbnails = shouldLoadHistoryThumbnails();
  historyList.innerHTML = recentImages.map((image, index) => `
    <button class="history-item" type="button" data-history-index="${index}">
      ${loadThumbnails
        ? `<img src="${image.url}" alt="${escapeHtml(image.fileName)}">`
        : `<span class="history-placeholder" aria-hidden="true">${escapeHtml(getFormatFromFileName(image.fileName).toUpperCase())}</span>`}
      <span class="history-info">
        <span>${escapeHtml(formatTime(image.createdAt))}</span>
        <span>${escapeHtml(image.fileName)}</span>
      </span>
      <a class="history-download" href="${image.url}" download title="下载">↓</a>
    </button>
  `).join("");

  for (const item of historyList.querySelectorAll(".history-item")) {
    item.addEventListener("click", () => {
      const image = recentImages[Number(item.dataset.historyIndex)];
      if (image) {
        showHistoryImage(image, item);
      }
    });
  }

  for (const link of historyList.querySelectorAll(".history-download")) {
    link.addEventListener("click", (event) => event.stopPropagation());
  }
}

function shouldLoadHistoryThumbnails() {
  return Boolean(appConfig?.canRunPptJobs);
}

function showHistoryImage(image, item) {
  for (const historyItem of historyList.querySelectorAll(".history-item")) {
    historyItem.classList.toggle("active", historyItem === item);
  }
  setTool("image");
  clearHashRoute();
  renderResults([image], { replace: true });
  setStatus("已打开历史图片");
}

function renderFileList() {
  const files = Array.from(imageInput.files);
  if (!files.length) {
    fileList.textContent = "";
    return;
  }

  fileList.innerHTML = files.map((file) => `
    <span>${escapeHtml(file.name)}</span>
  `).join("");
}

function renderPptFileList() {
  const file = pptImage.files[0];
  pptFileList.innerHTML = file
    ? `<span>${escapeHtml(file.name)} · ${escapeHtml(formatBytes(file.size))}</span>`
    : "";
  if (file && !pptTitle.value.trim()) {
    pptTitle.value = file.name.replace(/\.[^.]+$/, "");
  }
}

function syncMode() {
  const isEdit = getMode() === "edit";
  uploadArea.hidden = !isEdit;
}

function syncSizeControls() {
  customSizeWrap.hidden = sizePreset.value !== "custom";
}

function syncFormatControls() {
  compressionWrap.hidden = outputFormat.value === "png";
}

function syncDiagramRenderControls() {
  const isApi = diagramRenderMode.value === "api";
  diagramApiSettings.hidden = !isApi;
  diagramImagegenSettings.hidden = isApi;
}

function clearActiveForm() {
  if (currentTool === "diagram") {
    clearDiagramForm();
    setStatus(formatDiagramStatusLine());
    return;
  }
  if (currentTool === "ppt") {
    clearPptForm();
    setStatus(formatPptStatusLine());
    return;
  }
  clearImageForm();
}

function clearImageForm() {
  promptInput.value = "";
  imageInput.value = "";
  fileList.textContent = "";
  setStatus("等待生成");
}

function clearPptForm() {
  pptTitle.value = "";
  pptNotes.value = "";
  pptImage.value = "";
  pptFileList.textContent = "";
}

function clearDiagramForm() {
  diagramTitle.value = "";
  diagramType.value = "scientific-hypothesis";
  diagramRenderMode.value = "image_gen";
  diagramApiSize.value = "2048x1152";
  diagramApiQuality.value = "high";
  diagramContent.value = "";
  diagramNotes.value = "";
  syncDiagramRenderControls();
}

function stopPptPolling() {
  if (pptPollTimer) {
    clearTimeout(pptPollTimer);
    pptPollTimer = null;
  }
}

function stopPptDetailPolling() {
  if (pptDetailPollTimer) {
    clearTimeout(pptDetailPollTimer);
    pptDetailPollTimer = null;
  }
}

function stopDiagramPolling() {
  if (diagramPollTimer) {
    clearTimeout(diagramPollTimer);
    diagramPollTimer = null;
  }
}

function stopDiagramDetailPolling() {
  if (diagramDetailPollTimer) {
    clearTimeout(diagramDetailPollTimer);
    diagramDetailPollTimer = null;
  }
}

function getMode() {
  return new FormData(form).get("mode") || "generate";
}

function getSize() {
  if (sizePreset.value === "custom") {
    return customSize.value.trim();
  }
  return sizePreset.value;
}

function getCompression() {
  return outputFormat.value === "png" ? "" : compression.value;
}

function setStatus(message, isError = false) {
  runStatus.textContent = message;
  runStatus.classList.toggle("warning", isError);
}

function setLoginStatus(message, isError = false) {
  loginStatus.textContent = message;
  loginStatus.classList.toggle("warning", isError);
}

function formatPptStatusLine() {
  if (!appConfig?.pptJobsEnabled) {
    return "PPT skill 未就绪，图片生成功能不受影响";
  }
  if (!appConfig?.canRunPptJobs) {
    return "局域网可提交和下载 PPT，审核运行需在本机打开";
  }
  if (!isPptRuntimeReady()) {
    return `PPT 运行环境未就绪 · ${formatPptRuntimeLine(appConfig?.pptRuntime)}`;
  }
  if (!pptJobs.length) {
    return `PPT 运行环境已就绪 · 暂无 PPT 任务`;
  }
  const running = pptJobs.filter((job) => job.status === "running").length;
  const pending = pptJobs.filter((job) => job.status === "pending_review").length;
  const completed = pptJobs.filter((job) => job.status === "completed").length;
  return `PPT 任务 ${pptJobs.length} 个 · 待审核 ${pending} · 运行中 ${running} · 已完成 ${completed}`;
}

function formatPptDetailStatusLine(job) {
  if (!job) {
    return "读取任务详情中...";
  }
  const updated = job.updatedAt ? ` · 更新 ${formatTime(job.updatedAt)}` : "";
  const runtime = job.runtime || job.run?.runtime;
  const runtimeText = runtime ? ` · ${formatPptRuntimeLine(runtime)}` : "";
  return `任务 ${statusText(job.status)}${updated}${runtimeText}`;
}

function formatDiagramStatusLine() {
  if (!appConfig?.diagramJobsEnabled) {
    return "科研图 runner 未就绪，请确认 Codex、imagegen skill 或 OpenAI 图片 API 可用";
  }
  if (!appConfig?.canRunDiagramJobs) {
    return "局域网可提交和下载科研图，审核运行需在本机打开";
  }
  if (!diagramJobs.length) {
    return "Codex 科研图 runner 已就绪 · 暂无科研图任务";
  }
  const running = diagramJobs.filter((job) => job.status === "running").length;
  const pending = diagramJobs.filter((job) => job.status === "pending_review").length;
  const completed = diagramJobs.filter((job) => job.status === "completed").length;
  return `科研图任务 ${diagramJobs.length} 个 · 待审核 ${pending} · 运行中 ${running} · 已完成 ${completed}`;
}

function formatDiagramSettingsLine(job) {
  const settings = job?.settings || {};
  const renderMode = settings.renderMode || settings.render_mode || job?.run?.renderMode || "api";
  const label = settings.renderModeLabel
    || (renderMode === "image_gen" ? "Codex image_gen" : "OpenAI Images API");
  if (renderMode === "image_gen") {
    return `${label} · 默认尺寸/清晰度`;
  }
  return `${label} · ${settings.size || "2048x1152"} · ${settings.quality || "high"}`;
}

function formatDiagramDetailStatusLine(job) {
  if (!job) {
    return "读取科研图任务详情中...";
  }
  const updated = job.updatedAt ? ` · 更新 ${formatTime(job.updatedAt)}` : "";
  const best = job.bestVariant ? ` · 推荐 ${job.bestVariant}` : "";
  return `任务 ${statusText(job.status)}${updated}${best}`;
}

function canRunPptJobs() {
  return Boolean(appConfig?.canRunPptJobs && isPptRuntimeReady());
}

function canRunDiagramJobs() {
  return Boolean(appConfig?.canRunDiagramJobs && appConfig?.diagramJobsEnabled);
}

function isPptRuntimeReady() {
  return Boolean(appConfig?.pptRuntime?.ready);
}

function formatPptRuntimeLine(runtime) {
  if (!runtime) {
    return "运行环境检查中";
  }
  if (runtime.ready) {
    const python = runtime.pythonVersion ? `Python ${runtime.pythonVersion}` : "Python";
    return `运行环境就绪 · ${python}`;
  }
  return runtime.summary || `请在本机运行 ${runtime.setupCommand || "npm run ppt:setup"}`;
}

function statusText(status) {
  const map = {
    pending_review: "待审核",
    running: "运行中",
    completed: "已完成",
    failed: "失败"
  };
  return map[status] || "未知";
}

function findPptPreview(job) {
  return job.preview ? job.artifacts?.find((artifact) => artifact.name === job.preview) : null;
}

function findPptx(job) {
  return job.mainPptx ? job.artifacts?.find((artifact) => artifact.name === job.mainPptx) : null;
}

function findDiagramPreview(job) {
  const preferred = job.bestVariant || job.previews?.[0];
  return preferred
    ? job.artifacts?.find((artifact) => artifact.name === preferred)
    : job.artifacts?.find((artifact) => artifact.kind === "variant") || null;
}

function findDiagramPreviews(job) {
  const names = new Set(job.previews || []);
  const artifacts = job.artifacts || [];
  const previews = artifacts.filter((artifact) => names.has(artifact.name));
  return previews.length ? previews : artifacts.filter((artifact) => artifact.kind === "variant");
}

function findDiagramReport(job) {
  return job.report
    ? job.artifacts?.find((artifact) => artifact.name === job.report)
    : job.artifacts?.find((artifact) => artifact.kind === "report") || null;
}

function getDiagramVariantReview(job, fileName) {
  const variants = Array.isArray(job.review?.variants) ? job.review.variants : [];
  return variants.find((variant) => {
    const name = variant.fileName || variant.file_name || variant.name;
    return name === fileName;
  }) || null;
}

function getDiagramPlannerVariant(job, fileName) {
  const variants = Array.isArray(job.planner?.variants) ? job.planner.variants : [];
  return variants.find((variant) => {
    const name = variant.fileName || variant.file_name || variant.name;
    return name === fileName;
  }) || null;
}

function formatDiagramType(value) {
  const map = {
    "scientific-hypothesis": "科学假说图",
    "technical-roadmap": "技术路线图"
  };
  return map[value] || "科研图";
}

function formatScore(value) {
  const score = Number(value);
  if (!Number.isFinite(score)) {
    return "未评";
  }
  return String(Math.round(score));
}

function formatList(items) {
  if (!Array.isArray(items) || !items.length) {
    return "暂无";
  }
  return items.map((item) => `- ${item}`).join("\n");
}

function formatEntities(items) {
  if (!Array.isArray(items) || !items.length) {
    return "暂无";
  }
  return items.map((item) => {
    if (typeof item === "string") {
      return `- ${item}`;
    }
    return `- ${item.label || "未命名"}：${item.role || "未说明"}`;
  }).join("\n");
}

function formatDiagramPrompts(variants) {
  if (!Array.isArray(variants) || !variants.length) {
    return "暂无";
  }
  return variants.map((variant, index) => [
    `${index + 1}. ${variant.styleName || variant.id || "未命名风格"} (${variant.fileName || "未命名文件"})`,
    variant.visualStrategy ? `策略：${variant.visualStrategy}` : "",
    variant.imagePrompt || ""
  ].filter(Boolean).join("\n")).join("\n\n");
}

function formatVariantFindings(variant) {
  if (!variant) {
    return "暂无审核结论";
  }
  const parts = [
    ...arrayify(variant.logicFindings || variant.logic_findings),
    ...arrayify(variant.labelFindings || variant.label_findings),
    ...arrayify(variant.missingElements || variant.missing_elements).map((item) => `缺失：${item}`),
    ...arrayify(variant.misleadingRisks || variant.misleading_risks).map((item) => `风险：${item}`),
    variant.revisionAdvice || variant.revision_advice
  ].filter(Boolean);
  return parts.length ? parts.join("\n") : "暂无审核结论";
}

function arrayify(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (value === undefined || value === null || value === "") {
    return [];
  }
  return [value];
}

function renderArtifactLinks(artifacts) {
  return artifacts.map((artifact) => `
    <a href="${artifact.url}" download>${escapeHtml(formatArtifactLabel(artifact))}</a>
  `).join("");
}

function getRecentLogLines(logTail, limit) {
  const lines = String(logTail || "").replace(/\r\n/g, "\n").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  return lines.slice(-limit).join("\n");
}

function formatArtifactLabel(artifact) {
  const map = {
    pptx: "PPTX",
    preview: "预览",
    variant: "变体图",
    planner: "Planner",
    review: "审核",
    report: "报告",
    execution_report: "执行报告",
    manifest: "资产清单",
    text_fit: "文本报告",
    preflight: "环境预检",
    json: "JSON",
    image: "图片",
    artifact: "文件"
  };
  return `${map[artifact.kind] || "文件"} · ${artifact.name}`;
}

function formatBytes(value) {
  const size = Number(value || 0);
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "未知时间";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function formatMode(value) {
  if (value === "edit") {
    return "图生图";
  }
  if (value === "generate") {
    return "文生图";
  }
  return "未知模式";
}

function getFormatFromFileName(fileName) {
  const extension = String(fileName || "").split(".").pop();
  if (!extension || extension === fileName) {
    return "未知格式";
  }
  return extension === "jpg" ? "jpeg" : extension;
}
