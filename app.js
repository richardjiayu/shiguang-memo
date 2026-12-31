/* 拾光碎片 · 极速手账碎片本
 * 纯本地运行（IndexedDB 持久化，支持图文、置顶、标签、待办、搜索、备份恢复）
 */

const DB_NAME = 'ShiguangMemoDB';
const DB_VERSION = 1;
const STORE_NAME = 'memos';
const INIT_FLAG_KEY = 'shiguang_initialized_v1';

// 应用状态
let db = null;
let memos = [];
let pendingImages = []; // [{ id, dataUrl }]
let currentFilter = 'all'; // 'all' | 'todo' | 'image' | 'tag:#xxx'
let searchQuery = '';
let pinnedCollapsed = false;
let editingMemoId = null;
let lastDeletedMemo = null;
let toastTimer = null;

// DOM 元素
const memoCountEl = document.getElementById('memoCount');
const searchToggleBtn = document.getElementById('searchToggleBtn');
const searchBar = document.getElementById('searchBar');
const searchInput = document.getElementById('searchInput');
const clearSearchBtn = document.getElementById('clearSearchBtn');
const filterStrip = document.getElementById('filterStrip');

const pinnedSection = document.getElementById('pinnedSection');
const pinnedCountEl = document.getElementById('pinnedCount');
const pinnedToggleBtn = document.getElementById('pinnedToggleBtn');
const pinnedListEl = document.getElementById('pinnedList');

const feedContainer = document.getElementById('feedContainer');
const feedListEl = document.getElementById('feedList');
const emptyState = document.getElementById('emptyState');
const emptyTitle = document.getElementById('emptyTitle');
const emptyDesc = document.getElementById('emptyDesc');

const composerWrap = document.getElementById('composerWrap');
const memoInput = document.getElementById('memoInput');
const sendBtn = document.getElementById('sendBtn');
const todoModeCheckbox = document.getElementById('todoModeCheckbox');
const imagePickerBtn = document.getElementById('imagePickerBtn');
const imageFileInput = document.getElementById('imageFileInput');
const pendingImagesEl = document.getElementById('pendingImages');

const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightboxImg');
const lightboxClose = document.getElementById('lightboxClose');
const lightboxDownload = document.getElementById('lightboxDownload');

const backupBtn = document.getElementById('backupBtn');
const backupModal = document.getElementById('backupModal');
const backupModalClose = document.getElementById('backupModalClose');
const exportDataBtn = document.getElementById('exportDataBtn');
const importDataBtn = document.getElementById('importDataBtn');
const importFileInput = document.getElementById('importFileInput');

const editModal = document.getElementById('editModal');
const editModalClose = document.getElementById('editModalClose');
const editTextarea = document.getElementById('editTextarea');
const editCancelBtn = document.getElementById('editCancelBtn');
const editSaveBtn = document.getElementById('editSaveBtn');

const toastEl = document.getElementById('toast');
const toastTextEl = document.getElementById('toastText');
const toastActionBtn = document.getElementById('toastActionBtn');

// ================= IndexedDB 封装 =================
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetAll() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function dbPut(memo) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(memo);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function dbDelete(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ================= 工具函数 =================
function generateId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function extractTags(text) {
  if (!text) return [];
  const matches = text.match(/#([^\s#.,，。！？!?;；:：]+)/g) || [];
  return [...new Set(matches)];
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86400000);

  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  if (diffDays === 2) return '前天';
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return y === now.getFullYear() ? `${m}月${day}日` : `${y}年${m}月${day}日`;
}

function formatTime(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function showToast(msg, actionLabel = null, onAction = null) {
  clearTimeout(toastTimer);
  toastTextEl.textContent = msg;
  if (actionLabel && onAction) {
    toastActionBtn.textContent = actionLabel;
    toastActionBtn.classList.remove('hidden');
    toastActionBtn.onclick = () => {
      onAction();
      toastEl.classList.add('hidden');
    };
  } else {
    toastActionBtn.classList.add('hidden');
    toastActionBtn.onclick = null;
  }
  toastEl.classList.remove('hidden');
  toastTimer = setTimeout(() => {
    toastEl.classList.add('hidden');
  }, actionLabel ? 4500 : 2200);
}

// 压缩图片，兼顾清晰度与本地空间
function compressImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('解析图片失败'));
      img.onload = () => {
        const MAX_SIZE = 1400;
        let { width, height } = img;
        if (width > MAX_SIZE || height > MAX_SIZE) {
          if (width >= height) {
            height = Math.round((height * MAX_SIZE) / width);
            width = MAX_SIZE;
          } else {
            width = Math.round((width * MAX_SIZE) / height);
            height = MAX_SIZE;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve(dataUrl);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

async function addFilesToPending(fileList) {
  const files = Array.from(fileList).filter((f) => f.type && f.type.startsWith('image/'));
  if (!files.length) return;
  for (const file of files) {
    if (pendingImages.length >= 9) {
      showToast('单条最多附带 9 张图片');
      break;
    }
    try {
      const dataUrl = await compressImageFile(file);
      pendingImages.push({ id: generateId(), dataUrl });
    } catch {
      showToast('有图片未能读取，请重试');
    }
  }
  renderPendingImages();
}

function renderPendingImages() {
  if (!pendingImages.length) {
    pendingImagesEl.classList.add('hidden');
    pendingImagesEl.innerHTML = '';
    return;
  }
  pendingImagesEl.classList.remove('hidden');
  pendingImagesEl.innerHTML = pendingImages
    .map(
      (img) => `
      <div class="pending-img-item">
        <img src="${img.dataUrl}" alt="待发送图片" />
        <button class="pending-img-remove" data-remove-img="${img.id}" aria-label="移除图片">✕</button>
      </div>`
    )
    .join('');
}

// ================= 渲染逻辑 =================
function formatMemoTextHtml(rawText) {
  let html = escapeHtml(rawText || '');

  // 高亮搜索词（先避免破坏 HTML 标签）
  if (searchQuery.trim()) {
    const escapedQuery = searchQuery.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escapedQuery})`, 'gi');
    html = html.replace(regex, '<mark class="hl">$1</mark>');
  }

  // 把 #标签 渲染成可点击的温暖小标签
  html = html.replace(/(#[^\s#.,，。！？!?;；:：<>]+)/g, (match) => {
    const plainTag = match.replace(/<[^>]+>/g, '');
    return `<span class="inline-tag" data-tag-click="${escapeHtml(plainTag)}">${match}</span>`;
  });

  return html;
}

function createMemoCardHtml(memo, inPinnedZone = false) {
  const images = memo.images || [];
  let imgGridClass = 'count-many';
  if (images.length === 1) imgGridClass = 'count-1';
  else if (images.length === 2) imgGridClass = 'count-2';

  const imagesHtml = images.length
    ? `<div class="memo-images ${imgGridClass}">
        ${images
          .map(
            (src, idx) =>
              `<img class="memo-img-thumb" src="${src}" data-preview-src="${src}" alt="碎片图片 ${idx + 1}" loading="lazy" />`
          )
          .join('')}
       </div>`
    : '';

  const checkHtml = memo.isTodo
    ? `<button class="todo-check ${memo.done ? 'checked' : ''}" data-action="toggle-done" data-id="${memo.id}" aria-label="勾选完成">
         ${memo.done ? '✓' : ''}
       </button>`
    : '';

  const cardClasses = [
    'memo-card',
    memo.pinned ? 'is-pinned' : '',
    memo.isTodo && memo.done ? 'is-done' : ''
  ]
    .filter(Boolean)
    .join(' ');

  const timeText = inPinnedZone
    ? `${formatDayLabel(memo.createdAt)} ${formatTime(memo.createdAt)}`
    : formatTime(memo.createdAt);

  return `
    <article class="${cardClasses}" data-id="${memo.id}">
      <div class="memo-body-row">
        ${checkHtml}
        <div class="memo-content-wrap">
          ${memo.text ? `<div class="memo-text">${formatMemoTextHtml(memo.text)}</div>` : ''}
          ${imagesHtml}
        </div>
      </div>
      <div class="memo-footer">
        <div class="memo-time">
          <span>${timeText}</span>
          ${memo.edited ? '<span>· 已编辑</span>' : ''}
        </div>
        <div class="memo-actions">
          <button class="card-action-btn ${memo.pinned ? 'pinned-active' : ''}" data-action="toggle-pin" data-id="${memo.id}" title="${memo.pinned ? '取消置顶' : '置顶'}">
            📌<span class="btn-label">${memo.pinned ? '已置顶' : '置顶'}</span>
          </button>
          <button class="card-action-btn" data-action="toggle-todo" data-id="${memo.id}" title="${memo.isTodo ? '取消待办' : '设为待办'}">
            ${memo.isTodo ? '☑' : '☐'}<span class="btn-label">待办</span>
          </button>
          <button class="card-action-btn" data-action="edit" data-id="${memo.id}" title="编辑">
            ✎<span class="btn-label">编辑</span>
          </button>
          <button class="card-action-btn" data-action="copy" data-id="${memo.id}" title="复制文字">
            📋<span class="btn-label">复制</span>
          </button>
          <button class="card-action-btn danger" data-action="delete" data-id="${memo.id}" title="删除">
            🗑
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderFilterTags() {
  const tagCounts = new Map();
  memos.forEach((m) => {
    (m.tags || []).forEach((t) => {
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    });
  });

  const sortedTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tag]) => tag);

  // 如果当前选中的标签已不存在，回退到全部
  if (currentFilter.startsWith('tag:') && !tagCounts.has(currentFilter.slice(4))) {
    currentFilter = 'all';
  }

  const staticFilters = [
    { key: 'all', label: '全部' },
    { key: 'todo', label: '未完待办' },
    { key: 'image', label: '有图' }
  ];

  const chipsHtml = [
    ...staticFilters.map(
      (f) =>
        `<button class="filter-chip ${currentFilter === f.key ? 'active' : ''}" data-filter="${f.key}">${f.label}</button>`
    ),
    ...sortedTags.map((tag) => {
      const key = `tag:${tag}`;
      return `<button class="filter-chip ${currentFilter === key ? 'active' : ''}" data-filter="${escapeHtml(key)}">${escapeHtml(tag)}</button>`;
    })
  ].join('');

  filterStrip.innerHTML = chipsHtml;
}

function matchesFilter(memo) {
  if (currentFilter === 'todo' && !(memo.isTodo && !memo.done)) return false;
  if (currentFilter === 'image' && !(memo.images && memo.images.length > 0)) return false;
  if (currentFilter.startsWith('tag:')) {
    const targetTag = currentFilter.slice(4);
    if (!(memo.tags || []).includes(targetTag)) return false;
  }
  if (searchQuery.trim()) {
    const q = searchQuery.trim().toLowerCase();
    const inText = (memo.text || '').toLowerCase().includes(q);
    if (!inText) return false;
  }
  return true;
}

function renderAll(scrollToBottom = false) {
  // 按创建时间升序（像微信一样，最新在底部）
  memos.sort((a, b) => a.createdAt - b.createdAt);

  const openTodoCount = memos.filter((m) => m.isTodo && !m.done).length;
  memoCountEl.textContent = `${memos.length} 条碎片` + (openTodoCount ? ` · ${openTodoCount} 项待办` : '');

  renderFilterTags();

  const filtered = memos.filter(matchesFilter);

  // 置顶区（只在“全部”且无搜索词，或者置顶项命中筛选时显示）
  const pinnedMemos = filtered.filter((m) => m.pinned).sort((a, b) => (b.pinnedAt || b.createdAt) - (a.pinnedAt || a.createdAt));
  if (pinnedMemos.length > 0) {
    pinnedSection.classList.remove('hidden');
    pinnedCountEl.textContent = pinnedMemos.length;
    pinnedToggleBtn.textContent = pinnedCollapsed ? '展开' : '收起';
    pinnedListEl.classList.toggle('collapsed', pinnedCollapsed);
    pinnedListEl.innerHTML = pinnedMemos.map((m) => createMemoCardHtml(m, true)).join('');
  } else {
    pinnedSection.classList.add('hidden');
    pinnedListEl.innerHTML = '';
  }

  // 主时间线（非置顶项，如果处于搜索或特定筛选中也避免重复）
  const normalMemos = filtered.filter((m) => !m.pinned);

  if (filtered.length === 0) {
    feedListEl.innerHTML = '';
    emptyState.classList.remove('hidden');
    if (searchQuery.trim() || currentFilter !== 'all') {
      emptyTitle.textContent = '没有找到匹配的碎片';
      emptyDesc.textContent = '换个关键词或切换回「全部」试试看';
    } else {
      emptyTitle.textContent = '这里还空空的';
      emptyDesc.textContent = '在下方像发微信一样记下第一条想法，或者直接 Ctrl+V 粘贴截图吧';
    }
    return;
  }

  emptyState.classList.add('hidden');

  let lastDay = '';
  const chunks = [];
  normalMemos.forEach((m) => {
    const dayLabel = formatDayLabel(m.createdAt);
    if (dayLabel !== lastDay) {
      chunks.push(`<div class="date-divider"><span>${dayLabel}</span></div>`);
      lastDay = dayLabel;
    }
    chunks.push(createMemoCardHtml(m, false));
  });

  feedListEl.innerHTML = chunks.join('');

  if (scrollToBottom) {
    requestAnimationFrame(() => {
      feedContainer.scrollTop = feedContainer.scrollHeight;
    });
  }
}

// ================= 核心操作 =================
async function handleSend() {
  const text = memoInput.value.trim();
  if (!text && pendingImages.length === 0) {
    memoInput.focus();
    return;
  }

  const tags = extractTags(text);
  const isTodo = todoModeCheckbox.checked || tags.includes('#待办');

  const newMemo = {
    id: generateId(),
    text,
    tags,
    images: pendingImages.map((i) => i.dataUrl),
    isTodo,
    done: false,
    pinned: false,
    pinnedAt: null,
    createdAt: Date.now(),
    edited: false
  };

  await dbPut(newMemo);
  memos.push(newMemo);

  // 清空输入状态
  memoInput.value = '';
  autoResizeTextarea();
  pendingImages = [];
  renderPendingImages();
  todoModeCheckbox.checked = false;

  // 如果当前在看不见新消息的筛选里，切回全部
  if (currentFilter !== 'all' && !matchesFilter(newMemo)) {
    currentFilter = 'all';
  }

  renderAll(true);
  memoInput.focus();
}

async function handleCardAction(action, id) {
  const idx = memos.findIndex((m) => m.id === id);
  if (idx === -1) return;
  const memo = memos[idx];

  if (action === 'toggle-done') {
    memo.done = !memo.done;
    await dbPut(memo);
    renderAll(false);
    return;
  }

  if (action === 'toggle-pin') {
    memo.pinned = !memo.pinned;
    memo.pinnedAt = memo.pinned ? Date.now() : null;
    await dbPut(memo);
    if (memo.pinned) pinnedCollapsed = false;
    renderAll(false);
    showToast(memo.pinned ? '已置顶到顶部' : '已取消置顶');
    return;
  }

  if (action === 'toggle-todo') {
    memo.isTodo = !memo.isTodo;
    if (!memo.isTodo) memo.done = false;
    await dbPut(memo);
    renderAll(false);
    showToast(memo.isTodo ? '已转为待办事项' : '已取消待办');
    return;
  }

  if (action === 'copy') {
    if (!memo.text) {
      showToast('这条碎片没有文字内容');
      return;
    }
    try {
      await navigator.clipboard.writeText(memo.text);
      showToast('已复制到剪贴板');
    } catch {
      showToast('复制失败，请手动选中复制');
    }
    return;
  }

  if (action === 'edit') {
    editingMemoId = id;
    editTextarea.value = memo.text || '';
    editModal.classList.remove('hidden');
    setTimeout(() => editTextarea.focus(), 50);
    return;
  }

  if (action === 'delete') {
    lastDeletedMemo = { ...memo };
    memos.splice(idx, 1);
    await dbDelete(id);
    renderAll(false);
    showToast('已删除这条碎片', '撤销', async () => {
      if (lastDeletedMemo) {
        await dbPut(lastDeletedMemo);
        memos.push(lastDeletedMemo);
        lastDeletedMemo = null;
        renderAll(false);
      }
    });
  }
}

function autoResizeTextarea() {
  memoInput.style.height = 'auto';
  memoInput.style.height = Math.min(memoInput.scrollHeight, 130) + 'px';
}

// ================= 事件绑定 =================
function bindEvents() {
  // 发送
  sendBtn.addEventListener('click', handleSend);

  memoInput.addEventListener('input', autoResizeTextarea);

  memoInput.addEventListener('keydown', (e) => {
    // 桌面端 Enter 发送，Shift+Enter 换行（忽略输入法选词过程）
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  });

  // 支持直接 Ctrl+V / Cmd+V 粘贴截图
  document.addEventListener('paste', (e) => {
    // 编辑弹窗打开时不拦截
    if (!editModal.classList.contains('hidden')) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles = [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      addFilesToPending(imageFiles);
      showToast(`已粘贴 ${imageFiles.length} 张图片`);
    }
  });

  // 拖拽图片到输入区
  composerWrap.addEventListener('dragover', (e) => {
    e.preventDefault();
    composerWrap.classList.add('drag-over');
  });
  composerWrap.addEventListener('dragleave', () => {
    composerWrap.classList.remove('drag-over');
  });
  composerWrap.addEventListener('drop', (e) => {
    e.preventDefault();
    composerWrap.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      addFilesToPending(e.dataTransfer.files);
    }
  });

  // 选择图片按钮
  imagePickerBtn.addEventListener('click', () => imageFileInput.click());
  imageFileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      addFilesToPending(e.target.files);
      imageFileInput.value = '';
    }
  });

  // 移除待发送图片
  pendingImagesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-img]');
    if (!btn) return;
    const id = btn.dataset.removeImg;
    pendingImages = pendingImages.filter((i) => i.id !== id);
    renderPendingImages();
  });

  // 快捷标签点击
  document.querySelectorAll('.quick-tag-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.tag;
      const val = memoInput.value;
      if (!val.includes(tag)) {
        const prefix = val && !val.endsWith(' ') ? ' ' : '';
        memoInput.value = `${val}${prefix}${tag} `;
        if (tag === '#待办') todoModeCheckbox.checked = true;
      }
      autoResizeTextarea();
      memoInput.focus();
    });
  });

  // 搜索展开与实时过滤
  searchToggleBtn.addEventListener('click', () => {
    const isOpen = searchBar.classList.toggle('open');
    searchToggleBtn.classList.toggle('active', isOpen);
    if (isOpen) {
      searchInput.focus();
    } else if (searchQuery) {
      searchQuery = '';
      searchInput.value = '';
      clearSearchBtn.classList.add('hidden');
      renderAll(false);
    }
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    clearSearchBtn.classList.toggle('hidden', !searchQuery);
    renderAll(false);
  });

  clearSearchBtn.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    searchInput.focus();
    renderAll(false);
  });

  // 筛选条点击
  filterStrip.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (!chip) return;
    currentFilter = chip.dataset.filter;
    renderAll(true);
  });

  // 置顶区展开/收起
  pinnedToggleBtn.addEventListener('click', () => {
    pinnedCollapsed = !pinnedCollapsed;
    pinnedListEl.classList.toggle('collapsed', pinnedCollapsed);
    pinnedToggleBtn.textContent = pinnedCollapsed ? '展开' : '收起';
  });

  // 委托处理卡片内按钮、行内标签、图片点击（置顶区 + 主列表）
  const handleListClick = (e) => {
    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      handleCardAction(actionBtn.dataset.action, actionBtn.dataset.id);
      return;
    }

    const tagSpan = e.target.closest('[data-tag-click]');
    if (tagSpan) {
      const tag = tagSpan.dataset.tagClick;
      currentFilter = currentFilter === `tag:${tag}` ? 'all' : `tag:${tag}`;
      renderAll(true);
      return;
    }

    const imgEl = e.target.closest('[data-preview-src]');
    if (imgEl) {
      const src = imgEl.dataset.previewSrc;
      lightboxImg.src = src;
      lightboxDownload.href = src;
      lightbox.classList.remove('hidden');
    }
  };

  feedListEl.addEventListener('click', handleListClick);
  pinnedListEl.addEventListener('click', handleListClick);

  // 大图预览关闭
  lightboxClose.addEventListener('click', () => lightbox.classList.add('hidden'));
  lightbox.addEventListener('click', (e) => {
    if (e.target === lightbox) lightbox.classList.add('hidden');
  });

  // 编辑弹窗
  const closeEdit = () => {
    editModal.classList.add('hidden');
    editingMemoId = null;
  };
  editModalClose.addEventListener('click', closeEdit);
  editCancelBtn.addEventListener('click', closeEdit);
  editModal.addEventListener('click', (e) => {
    if (e.target === editModal) closeEdit();
  });
  editSaveBtn.addEventListener('click', async () => {
    if (!editingMemoId) return;
    const memo = memos.find((m) => m.id === editingMemoId);
    if (!memo) return;
    const newText = editTextarea.value.trim();
    if (!newText && (!memo.images || !memo.images.length)) {
      showToast('内容不能为空');
      return;
    }
    memo.text = newText;
    memo.tags = extractTags(newText);
    if (memo.tags.includes('#待办')) memo.isTodo = true;
    memo.edited = true;
    await dbPut(memo);
    closeEdit();
    renderAll(false);
    showToast('修改已保存');
  });

  // 备份与恢复弹窗
  backupBtn.addEventListener('click', () => backupModal.classList.remove('hidden'));
  backupModalClose.addEventListener('click', () => backupModal.classList.add('hidden'));
  backupModal.addEventListener('click', (e) => {
    if (e.target === backupModal) backupModal.classList.add('hidden');
  });

  exportDataBtn.addEventListener('click', () => {
    const payload = {
      app: 'shiguang-memo',
      version: 1,
      exportedAt: new Date().toISOString(),
      memos
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `拾光碎片备份-${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('备份文件已导出');
    backupModal.classList.add('hidden');
  });

  importDataBtn.addEventListener('click', () => importFileInput.click());
  importFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : parsed.memos;
      if (!Array.isArray(list)) throw new Error('格式不正确');

      let importedCount = 0;
      const existingIds = new Set(memos.map((m) => m.id));
      for (const item of list) {
        if (!item || !item.id) continue;
        await dbPut(item);
        if (!existingIds.has(item.id)) {
          memos.push(item);
        } else {
          const i = memos.findIndex((m) => m.id === item.id);
          memos[i] = item;
        }
        importedCount++;
      }
      renderAll(true);
      showToast(`已成功恢复 ${importedCount} 条碎片`);
      backupModal.classList.add('hidden');
    } catch {
      showToast('备份文件格式不正确，无法恢复');
    } finally {
      importFileInput.value = '';
    }
  });

  // ESC 关闭弹窗
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      lightbox.classList.add('hidden');
      backupModal.classList.add('hidden');
      editModal.classList.add('hidden');
    }
  });
}

// ================= 初始化引导数据 =================
async function seedWelcomeMemos() {
  const now = Date.now();
  const samples = [
    {
      id: generateId(),
      text: '欢迎来到「拾光碎片」✨\n这里就像你的私人微信文件传输助手，重要内容可以点击右下角 📌 置顶，永远不怕被刷走。',
      tags: [],
      images: [],
      isTodo: false,
      done: false,
      pinned: true,
      pinnedAt: now,
      createdAt: now - 120000,
      edited: false
    },
    {
      id: generateId(),
      text: '#待办 试试勾选左边的圆圈完成待办，或者按 Ctrl+V 直接粘贴一张截图发给自己',
      tags: ['#待办'],
      images: [],
      isTodo: true,
      done: false,
      pinned: false,
      pinnedAt: null,
      createdAt: now - 60000,
      edited: false
    },
    {
      id: generateId(),
      text: '#灵感 输入任意 #标签 就会自动归类到顶部筛选栏，点一下标签就能只看这一类记录。',
      tags: ['#灵感'],
      images: [],
      isTodo: false,
      done: false,
      pinned: false,
      pinnedAt: null,
      createdAt: now,
      edited: false
    }
  ];

  for (const s of samples) {
    await dbPut(s);
    memos.push(s);
  }
}

async function init() {
  bindEvents();
  try {
    db = await openDB();
    memos = await dbGetAll();
    if (memos.length === 0 && !localStorage.getItem(INIT_FLAG_KEY)) {
      await seedWelcomeMemos();
      localStorage.setItem(INIT_FLAG_KEY, '1');
    }
    renderAll(true);
    memoInput.focus();
  } catch (err) {
    console.error(err);
    showToast('本地存储初始化失败，请检查浏览器隐私设置');
  }
}

init();

// 注册离线缓存（仅在 http/https 网址访问时启用）
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
