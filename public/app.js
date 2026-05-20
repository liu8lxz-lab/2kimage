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

const resultHistory = [];
let recentImages = [];

init();

async function init() {
  bindEvents();
  await loadConfig();
  await loadHistory();
}

function bindEvents() {
  form.addEventListener("submit", handleSubmit);
  clearButton.addEventListener("click", clearForm);
  refreshHistoryButton.addEventListener("click", loadHistory);
  imageInput.addEventListener("change", renderFileList);
  sizePreset.addEventListener("change", syncSizeControls);
  outputFormat.addEventListener("change", syncFormatControls);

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
    const data = await response.json();
    configStatus.textContent = data.hasApiKey
      ? `${data.model} 已连接本地密钥`
      : `${data.model} 缺少 OPENAI_API_KEY`;
    configStatus.classList.toggle("warning", !data.hasApiKey);
  } catch {
    configStatus.textContent = "无法读取本地配置";
    configStatus.classList.add("warning");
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
  setStatus("生成中...");

  try {
    const data = mode === "edit"
      ? await submitEdit(prompt)
      : await submitGenerate(prompt);

    if (!data.ok) {
      throw new Error(data.error || "生成失败");
    }

    renderResults(data.images || []);
    await loadHistory();
    setStatus(`完成 ${data.images?.length || 0} 张`);
  } catch (error) {
    setStatus(error.message || "生成失败", true);
  } finally {
    submitButton.disabled = false;
  }
}

async function submitGenerate(prompt) {
  const response = await fetch("/api/generate", {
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

  return response.json();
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

  const response = await fetch("/api/edit", {
    method: "POST",
    body
  });

  return response.json();
}

function renderResults(images) {
  if (!images.length) {
    resultGrid.innerHTML = `<div class="empty-state">没有返回图片</div>`;
    return;
  }

  resultHistory.unshift(...images);
  resultGrid.innerHTML = resultHistory.map((image) => `
    <article class="result-item">
      <a href="${image.url}" target="_blank" rel="noreferrer">
        <img src="${image.url}" alt="${escapeHtml(image.fileName)}">
      </a>
      <div class="result-meta">
        <span>${escapeHtml(image.fileName)}</span>
        <a class="download-link" href="${image.url}" download>下载</a>
      </div>
    </article>
  `).join("");
}

async function loadHistory() {
  historyStatus.textContent = "读取最近记录中...";
  refreshHistoryButton.disabled = true;

  try {
    const response = await fetch("/api/history");
    const data = await response.json();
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

function renderHistory() {
  historyStatus.classList.remove("warning");

  if (!recentImages.length) {
    historyList.innerHTML = `<div class="history-empty">暂无生成记录</div>`;
    return;
  }

  historyList.innerHTML = recentImages.map((image, index) => `
    <button class="history-item" type="button" data-history-index="${index}">
      <img src="${image.url}" alt="${escapeHtml(image.fileName)}">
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
        showHistoryImage(image);
      }
    });
  }

  for (const link of historyList.querySelectorAll(".history-download")) {
    link.addEventListener("click", (event) => event.stopPropagation());
  }
}

function showHistoryImage(image) {
  const existingIndex = resultHistory.findIndex((entry) => entry.url === image.url);
  if (existingIndex !== -1) {
    resultHistory.splice(existingIndex, 1);
  }

  renderResults([image]);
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

function clearForm() {
  promptInput.value = "";
  imageInput.value = "";
  fileList.textContent = "";
  setStatus("等待生成");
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
