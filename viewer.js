const LOG_FILE_PATTERN = /\.log$/i;
const DB_NAME = 'log-viewer-db';
const STORE_NAME = 'handles';
const HANDLE_KEY = 'last-directory';

const fileListEl = document.getElementById('fileList');
const logWrapEl = document.getElementById('logWrap');
const statusTextEl = document.getElementById('statusText');
const viewerTitleEl = document.getElementById('viewerTitle');
const viewerSubtitleEl = document.getElementById('viewerSubtitle');
const summaryTextEl = document.getElementById('summaryText');
const searchInputEl = document.getElementById('searchInput');
const levelFilterEl = document.getElementById('levelFilter');
const filePickerEl = document.getElementById('filePicker');
const folderPickerEl = document.getElementById('folderPicker');
const clearFilterButtonEl = document.getElementById('clearFilterButton');
const scanButtonEl = document.getElementById('scanButton');

let files = [];
let renderedLines = [];
let currentFileName = '';
let isScanningDirectory = false;

function createScanLoadingItem() {
  const item = document.createElement('li');
  item.className = 'scan-loading';
  item.innerHTML = '<span class="scan-spinner" aria-hidden="true"></span><span>正在递归扫描目录中的 .log 文件...</span>';
  return item;
}

function setScanningState(scanning) {
  isScanningDirectory = scanning;
  scanButtonEl.disabled = scanning;
  scanButtonEl.textContent = scanning ? '正在扫描目录...' : '授权日志目录';
  renderFileList();
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(size >= 100 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function extractLevel(rawLine) {
  const lower = rawLine.toLowerCase();
  if (lower.includes('"loglevel":"error"') || lower.includes(' error ')) return 'error';
  if (lower.includes('"loglevel":"warning"') || lower.includes(' warning ')) return 'warning';
  if (lower.includes('"loglevel":"info"') || lower.includes(' info ')) return 'info';
  if (lower.includes('"loglevel":"debug"') || lower.includes(' debug ')) return 'debug';
  return '';
}

function parseJsonSafe(text) {
  const trimmed = String(text).trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function formatRawContent(rawLine) {
  const parsed = parseJsonSafe(rawLine);
  if (parsed === null) return { text: rawLine, isJson: false };
  return { text: JSON.stringify(parsed, null, 2), isJson: true };
}

function parseLogLine(rawLine) {
  const parsed = parseJsonSafe(rawLine);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { timestamp: '-', message: rawLine || '(empty)' };
  }
  return {
    timestamp: parsed.timestamp || parsed.time || parsed.datetime || '-',
    message: parsed.message || parsed.msg || parsed.event || '(no message)'
  };
}

function highlightKeyword(text, keyword) {
  if (!keyword) return escapeHtml(text);
  const source = String(text);
  const regex = new RegExp(escapeRegExp(keyword), 'gi');
  let lastIndex = 0;
  let result = '';
  for (const match of source.matchAll(regex)) {
    const index = match.index ?? 0;
    result += escapeHtml(source.slice(lastIndex, index));
    result += `<mark>${escapeHtml(match[0])}</mark>`;
    lastIndex = index + match[0].length;
  }
  result += escapeHtml(source.slice(lastIndex));
  return result;
}

function toFileRecord(file, source, displayName = file.name) {
  return {
    name: displayName || file.name,
    size: file.size || 0,
    lastModified: file.lastModified || 0,
    source,
    file
  };
}

function setFiles(nextFiles) {
  files = nextFiles
    .filter((item) => LOG_FILE_PATTERN.test(item.name))
    .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0) || a.name.localeCompare(b.name));
  renderFileList();
}

function renderFileList() {
  fileListEl.innerHTML = '';
  if (isScanningDirectory) {
    fileListEl.appendChild(createScanLoadingItem());
  }
  if (!files.length && !isScanningDirectory) {
    fileListEl.innerHTML = '<li class="empty">当前没有可用日志文件。</li>';
    return;
  }
  for (const file of files) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `file-item${file.name === currentFileName ? ' active' : ''}`;
    button.innerHTML = `
      <span class="file-name">${escapeHtml(file.name)}</span>
      <span class="file-meta">${formatBytes(file.size)}${file.lastModified ? ` · ${new Date(file.lastModified).toLocaleString('zh-CN')}` : ''}</span>
    `;
    button.addEventListener('click', () => openFile(file));
    item.appendChild(button);
    fileListEl.appendChild(item);
  }
}

function renderEmpty(message) {
  renderedLines = [];
  logWrapEl.innerHTML = `<div class="empty">${escapeHtml(message)}</div>`;
  summaryTextEl.textContent = '0 行';
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveDirectoryHandle(handle) {
  if (!window.showDirectoryPicker || !window.indexedDB) return;
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function getSavedDirectoryHandle() {
  if (!window.showDirectoryPicker || !window.indexedDB) return null;
  const db = await openDb();
  const handle = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return handle;
}

async function verifyDirectoryPermission(handle, requestPermission) {
  const options = { mode: 'read' };
  if ((await handle.queryPermission(options)) === 'granted') return true;
  if (!requestPermission) return false;
  return (await handle.requestPermission(options)) === 'granted';
}

async function listFilesFromDirectoryHandle(handle) {
  const pickedFiles = [];

  async function walkDirectory(directoryHandle, currentPath = '') {
    for await (const entry of directoryHandle.values()) {
      const relativePath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        await walkDirectory(entry, relativePath);
        continue;
      }
      if (entry.kind !== 'file' || !LOG_FILE_PATTERN.test(entry.name)) continue;
      const file = await entry.getFile();
      pickedFiles.push(toFileRecord(file, 'directory', relativePath));
    }
  }

  await walkDirectory(handle);
  return pickedFiles;
}

async function readFileRecord(fileRecord) {
  if (!fileRecord.file) throw new Error('无法读取文件内容');
  return fileRecord.file.text();
}

async function copyText(text, buttonEl) {
  try {
    await navigator.clipboard.writeText(text);
    const original = buttonEl.textContent;
    buttonEl.textContent = '已复制';
    window.setTimeout(() => { buttonEl.textContent = original; }, 1200);
  } catch {
    buttonEl.textContent = '复制失败';
    window.setTimeout(() => { buttonEl.textContent = '复制'; }, 1200);
  }
}

function toggleExpanded(lineEl) {
  const expanded = lineEl.classList.toggle('expanded');
  const button = lineEl.querySelector('.toggle-detail');
  button.textContent = expanded ? '收起原始内容' : '展开原始内容';
  button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}

function createLineElement(rawLine, index) {
  const level = extractLevel(rawLine);
  const parsed = parseLogLine(rawLine);
  const formatted = formatRawContent(rawLine);
  const wrapper = document.createElement('div');
  wrapper.className = 'log-line';
  wrapper.dataset.line = String(index + 1);
  wrapper.dataset.raw = rawLine;
  wrapper.dataset.formatted = formatted.text;
  wrapper.dataset.level = level;
  wrapper.dataset.timestamp = parsed.timestamp;
  wrapper.dataset.message = parsed.message;
  wrapper.innerHTML = `
    <div class="line-no">${index + 1}</div>
    <div class="line-body">
      <div class="line-summary">
        <div class="line-time${level ? ` level-${level}` : ''}">${escapeHtml(parsed.timestamp)}</div>
        <div class="line-message${level ? ` level-${level}` : ''}">${escapeHtml(parsed.message)}</div>
        <button class="toggle-detail" type="button" aria-expanded="false">展开原始内容</button>
      </div>
      <div class="line-details">
        <div class="detail-toolbar">
          <div class="detail-meta">${formatted.isJson ? '已按 JSON 格式化' : '非 JSON，显示原始文本'}</div>
          <button class="copy-button" type="button">复制</button>
        </div>
        <pre class="line-raw">${escapeHtml(formatted.text)}</pre>
      </div>
    </div>
  `;
  wrapper.querySelector('.toggle-detail').addEventListener('click', () => toggleExpanded(wrapper));
  wrapper.querySelector('.copy-button').addEventListener('click', (event) => {
    copyText(formatted.text, event.currentTarget);
  });
  return wrapper;
}

function mountLines() {
  logWrapEl.innerHTML = '';
  const fragment = document.createDocumentFragment();
  for (const lineEl of renderedLines) fragment.appendChild(lineEl);
  logWrapEl.appendChild(fragment);
}

function renderLines(lines) {
  if (!lines.length) {
    renderEmpty('文件内容为空。');
    return;
  }
  renderedLines = lines.map((rawLine, index) => createLineElement(rawLine, index)).reverse();
  mountLines();
  applyFilters();
}

function applyFilters() {
  if (!renderedLines.length) return;
  const keyword = searchInputEl.value.trim().toLowerCase();
  const level = levelFilterEl.value;
  let visibleCount = 0;

  for (const lineEl of renderedLines) {
    const raw = lineEl.dataset.raw || '';
    const formatted = lineEl.dataset.formatted || '';
    const timestamp = lineEl.dataset.timestamp || '';
    const message = lineEl.dataset.message || '';
    const lineLevel = lineEl.dataset.level || '';
    const haystack = `${timestamp}\n${message}\n${raw}\n${formatted}`.toLowerCase();
    const hitKeyword = !keyword || haystack.includes(keyword);
    const hitLevel = !level || lineLevel === level;
    const visible = hitKeyword && hitLevel;
    lineEl.classList.toggle('hidden', !visible);
    if (!visible) continue;
    visibleCount += 1;
    lineEl.querySelector('.line-time').innerHTML = highlightKeyword(timestamp, keyword);
    lineEl.querySelector('.line-message').innerHTML = highlightKeyword(message, keyword);
    lineEl.querySelector('.line-raw').innerHTML = highlightKeyword(formatted, keyword);
  }

  summaryTextEl.textContent = `${visibleCount} / ${renderedLines.length} 行`;
  if (!visibleCount) {
    logWrapEl.innerHTML = '<div class="empty">没有匹配到任何日志行，请调整过滤条件。</div>';
    return;
  }
  if (!logWrapEl.querySelector('.log-line')) mountLines();
}

async function openFile(fileRecord) {
  currentFileName = fileRecord.name;
  renderFileList();
  viewerTitleEl.textContent = fileRecord.name;
  viewerSubtitleEl.textContent = fileRecord.lastModified
    ? `最后修改时间：${new Date(fileRecord.lastModified).toLocaleString('zh-CN')}`
    : '已加载本地文件';
  try {
    const text = await readFileRecord(fileRecord);
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    renderLines(lines);
  } catch (error) {
    renderEmpty(`读取文件失败：${error.message}`);
  }
}

async function loadFilesIntoView(selectedFiles, sourceLabel) {
  if (!selectedFiles.length) {
    setFiles([]);
    renderEmpty('没有找到可用日志文件。');
    statusTextEl.textContent = `${sourceLabel}中没有匹配的日志文件。`;
    return;
  }
  setFiles(selectedFiles);
  statusTextEl.textContent = `已从${sourceLabel}读取 ${files.length} 个日志文件。`;
  await openFile(files[0]);
}

async function chooseDirectoryWithPicker() {
  if (window.showDirectoryPicker) {
    const handle = await window.showDirectoryPicker();
    const granted = await verifyDirectoryPermission(handle, true);
    if (!granted) throw new Error('未获得目录读取权限');
    await saveDirectoryHandle(handle);
    return listFilesFromDirectoryHandle(handle);
  }

  return new Promise((resolve) => {
    const onChange = () => {
      folderPickerEl.removeEventListener('change', onChange);
      const selected = Array.from(folderPickerEl.files || [])
        .map((file) => toFileRecord(file, 'directory', file.webkitRelativePath || file.name));
      folderPickerEl.value = '';
      resolve(selected);
    };
    folderPickerEl.addEventListener('change', onChange, { once: true });
    folderPickerEl.click();
  });
}

async function restoreLastDirectory() {
  if (!window.showDirectoryPicker || !window.indexedDB) return false;
  setScanningState(true);
  try {
    const handle = await getSavedDirectoryHandle();
    if (!handle) return false;
    const granted = await verifyDirectoryPermission(handle, false);
    if (!granted) {
      statusTextEl.textContent = '检测到上次授权的目录，但浏览器未继续授予权限。请重新点击“授权日志目录”。';
      return false;
    }
    const selectedFiles = await listFilesFromDirectoryHandle(handle);
    await loadFilesIntoView(selectedFiles, '已授权目录');
    return true;
  } catch {
    statusTextEl.textContent = '无法恢复上次授权目录，请重新授权。';
    return false;
  } finally {
    setScanningState(false);
  }
}

async function loadDirectory() {
  setScanningState(true);
  try {
    statusTextEl.textContent = '正在读取目录中的日志文件...';
    const selectedFiles = await chooseDirectoryWithPicker();
    await loadFilesIntoView(selectedFiles, '目录');
  } catch {
    statusTextEl.textContent = '目录读取已取消，或当前浏览器不支持。';
  } finally {
    setScanningState(false);
  }
}

filePickerEl.addEventListener('change', async (event) => {
  const selected = Array.from(event.target.files || []).map((file) => toFileRecord(file, 'file'));
  if (!selected.length) return;
  await loadFilesIntoView(selected, '手动选择文件');
});

searchInputEl.addEventListener('input', applyFilters);
levelFilterEl.addEventListener('change', applyFilters);
clearFilterButtonEl.addEventListener('click', () => {
  searchInputEl.value = '';
  levelFilterEl.value = '';
  mountLines();
  applyFilters();
});
scanButtonEl.addEventListener('click', loadDirectory);

(async function init() {
  const restored = await restoreLastDirectory();
  if (!restored) {
    renderEmpty('首次使用需要先授权日志目录；授权后再次打开扩展会自动尝试恢复。');
  }
})();
