(() => {
  'use strict';

  const state = { todos: [], lessons: [], links: [], semesterCourses: [], semesterEntries: [], semesterConfig: null, semesterAttendance: [], notified: {}, catColors: {} };

  const api = {
    async req(method, p, body) {
      const res = await fetch('/api' + p, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => null);
      if (json && json.ok === true) return json.data;
      const err = new Error((json && json.message) || ('Request failed (' + res.status + ')'));
      err.status = res.status;
      throw err;
    },
    get: (p) => api.req('GET', p),
    post: (p, body) => api.req('POST', p, body),
    patch: (p, body) => api.req('PATCH', p, body),
    del: (p) => api.req('DELETE', p),
  };

  const $id = (sel) => document.querySelector(sel);
  function on(sel, ev, fn) {
    const el = $id(sel);
    if (el) el.addEventListener(ev, fn);
  }

  // ---------------- helpers ----------------
  const pad = (n) => String(n < 10 ? '0' + n : n);
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h > 0) return h + 'h ' + pad(m) + 'm';
    if (m > 0 && s > 0) return m + 'm ' + pad(s) + 's';
    if (m > 0) return m + 'm';
    return s + 's';
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const palette = ['#7c5cff', '#0e7490', '#db2777', '#b45309', '#15803d', '#dc2626'];
  function catColor(cat) {
    const key = (cat || 'general').toLowerCase();
    if (!state.catColors[key]) state.catColors[key] = palette[Object.keys(state.catColors).length % palette.length];
    return state.catColors[key];
  }

  // ---------------- toast + notifications ----------------
  function toast(msg, type = 'info', sub) {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.appendChild(Object.assign(document.createElement('b'), { textContent: msg }));
    if (sub) el.appendChild(Object.assign(document.createElement('span'), { textContent: sub }));
    $id('#toasts').appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 350); }, 5000);
  }
  function maybeNotify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body }); } catch (e) {}
  }
  function requestNotifyPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }

  // ---------------- derived helpers ----------------
  const isDone = (t) => t && t.status === true;
  const openSubs = new Set();
  const openLessons = new Set();
  function lessonSummary(l) {
    const segs = Object.values(l.progress || {});
    const total = segs.reduce((s, x) => s + (x.duration || 0), 0);
    const watched = segs.reduce((s, x) => s + (x.watched || 0), 0);
    let pct = total > 0 ? Math.min(100, (watched / total) * 100) : 0;
    const items = l.items || [];
    if (items.length > 0) {
      const doneItems = items.filter((i) => i.watched).length;
      pct = Math.max(pct, (doneItems / items.length) * 100);
    }
    return { total, watched, pct, videos: items.length || segs.length, items };
  }
  function lessonMinutes(l) {
    return Object.values(l.progress || {}).reduce((s, x) => s + (x.watched || 0), 0) / 60;
  }
  function taskPct(t) {
    const subs = t.subtasks || [];
    if (subs.length > 0) {
      return Math.round((subs.filter((s) => s.done).length / subs.length) * 100);
    }
    return t.progress || 0;
  }
  function computeXP() {
    const todoXP = state.todos.reduce((s, t) => s + (taskPct(t) / 100) * 10, 0);
    const videoXP = state.lessons.reduce((s, l) => s + lessonMinutes(l), 0);
    return Math.round(todoXP + videoXP);
  }

  // ====================== NAV ======================
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      $id('#view-' + btn.dataset.view).classList.add('active');
      // Show intro overlay every time semester tab is visited
      if (btn.dataset.view === 'semester') {
        showSemesterIntro();
      }
    });
  });

  // ====================== TODOS ======================
  function dueInfo(t) {
    if (isDone(t)) return { label: 'done', cls: 'ok' };
    if (!t.deadline) return { label: 'no deadline', cls: 'cat' };
    const diff = (new Date(t.deadline + 'T23:59:59') - Date.now()) / 86400000;
    if (diff < 0) return { label: Math.ceil(-diff) + 'd overdue', cls: 'over' };
    if (diff < 0.01) return { label: 'due today', cls: 'due' };
    if (diff <= 1) return { label: 'due in <1d', cls: 'due' };
    return { label: 'in ' + Math.ceil(diff) + 'd', cls: 'cat' };
  }

  function replaceTodo(t, res) {
    if (!res || res.id !== t.id) return;
    const i = state.todos.findIndex((x) => x.id === t.id);
    if (i >= 0) state.todos[i] = res;
  }

  function renderTodos() {
    const tasks = [...state.todos].sort((a, b) => {
      if (isDone(a) !== isDone(b)) return isDone(a) ? 1 : -1;
      const da = a.deadline ? new Date(a.deadline).getTime() : Infinity;
      const db = b.deadline ? new Date(b.deadline).getTime() : Infinity;
      return da - db;
    });

    const list = $id('#todo-list');
    list.innerHTML = '';
    const empty = $id('#todo-empty');
    if (tasks.length === 0) { empty.classList.remove('hidden'); return; }
    empty.classList.add('hidden');

    for (const t of tasks) {
      const d = dueInfo(t);
      const subs = t.subtasks || [];
      const auto = subs.length > 0;
      const doneSubs = auto ? subs.filter((s) => s.done).length : 0;
      const pct = taskPct(t);
      const panelOpen = openSubs.has(t.id);

      const card = document.createElement('div');
      card.className = 'todo' + (isDone(t) ? ' done' : '');
      card.innerHTML =
        '<div class="todo-row">' +
          '<button class="todo-check" title="Toggle done"></button>' +
          '<div class="todo-body">' +
            '<div class="todo-title"></div>' +
            '<div class="todo-meta">' +
              '<span class="badge cat"></span>' +
              '<span class="badge ' + d.cls + ' badge-due"></span>' +
              (auto ? '<span class="badge due sub-count"></span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="todo-progress">' +
            '<div class="bar"><div class="fill" style="width:' + pct + '%"></div></div>' +
            '<div class="pct"></div>' +
            (auto ? '' : '<input type="range" class="slider" min="0" max="100" step="1">') +
          '</div>' +
          '<div class="todo-actions">' +
            '<button class="mini sub-toggle">Topics</button>' +
            '<button class="mini todo-edit">Edit</button>' +
            '<button class="mini todo-del">Delete</button>' +
          '</div>' +
        '</div>' +
        '<div class="sub-panel' + (panelOpen ? '' : ' hidden') + '"></div>';

      card.querySelector('.todo-title').textContent = t.title;
      card.querySelector('.badge.cat').textContent = t.category || 'general';
      card.querySelector('.badge-due').textContent = d.label;
      const pctEl = card.querySelector('.pct');
      pctEl.textContent = auto ? doneSubs + '/' + subs.length + ' · ' + pct + '%' : pct + '%';
      const subCountEl = card.querySelector('.sub-count');
      if (subCountEl) subCountEl.textContent = doneSubs + '/' + subs.length + ' topics';

      const subPanel = card.querySelector('.sub-panel');
      buildSubPanel(subPanel, t);

      const topicsBtn = card.querySelector('.sub-toggle');
      topicsBtn.addEventListener('click', () => {
        subPanel.classList.toggle('hidden');
        if (subPanel.classList.contains('hidden')) openSubs.delete(t.id);
        else openSubs.add(t.id);
      });
      card.querySelector('.todo-check').addEventListener('click', async () => {
        const res = await api.patch('/todos/' + t.id, { status: !isDone(t) });
        replaceTodo(t, res);
        if (res && isDone(res)) toast('Completed!', 'success', t.title);
        render();
      });
      card.querySelector('.todo-edit').addEventListener('click', () => openTodoModal(t));
      card.querySelector('.todo-del').addEventListener('click', async () => {
        if (!confirm('Delete "' + t.title + '"?')) return;
        await api.del('/todos/' + t.id);
        state.todos = state.todos.filter((x) => x.id !== t.id);
        render();
      });

      const slider = card.querySelector('.slider');
      if (slider) {
        slider.value = pct;
        const fill = card.querySelector('.fill');
        const pctLbl = card.querySelector('.pct');
        slider.addEventListener('input', () => {
          const v = Number(slider.value);
          t.progress = v;
          fill.style.width = v + '%';
          pctLbl.textContent = v + '%';
          renderXP(); renderStats();
        });
        slider.addEventListener('change', async () => {
          const res = await api.patch('/todos/' + t.id, { progress: Number(slider.value) });
          replaceTodo(t, res);
        });
      }

      list.appendChild(card);
    }
  }

  function buildSubPanel(panel, t) {
    const subs = t.subtasks || [];
    let inner = '<div class="subs">';
    if (subs.length === 0) inner += '<div class="sub-hint">Break the task into small topics. Each checked item raises progress.</div>';
    for (const s of subs) {
      inner += '<div class="sub">' +
        '<button class="sub-check' + (s.done ? ' on' : '') + '"></button>' +
        '<span class="sub-title' + (s.done ? ' done' : '') + '">' + esc(s.title) + '</span>' +
        '<button class="sub-del" title="Remove">x</button>' +
        '</div>';
    }
    inner += '</div>';
    inner += '<form class="sub-add">' +
      '<input class="sub-input" placeholder="Add a sub-topic e.g. Episode 1, unit 2..." maxlength="120" />' +
      '<button type="submit" class="mini">Add</button></form>';
    panel.innerHTML = inner;

    const addForm = panel.querySelector('.sub-add');
    addForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = panel.querySelector('.sub-input');
      const title = input.value.trim();
      if (!title) return;
      const res = await api.post('/todos/' + t.id + '/subtasks', { title });
      replaceTodo(t, res);
      render();
    });

    const checks = panel.querySelectorAll('.sub-check');
    checks.forEach((chk, i) => {
      chk.addEventListener('click', async () => {
        const sub = subs[i];
        if (!sub) return;
        const res = await api.patch('/todos/' + t.id + '/subtasks/' + sub.id, { done: !sub.done });
        replaceTodo(t, res);
        render();
      });
    });
    const dels = panel.querySelectorAll('.sub-del');
    dels.forEach((btn, i) => {
      btn.addEventListener('click', async () => {
        const sub = subs[i];
        if (!sub) return;
        const res = await api.del('/todos/' + t.id + '/subtasks/' + sub.id);
        replaceTodo(t, res);
        render();
      });
    });
  }

  // -------- todo modal --------
  let editingTodoId = null;
  function openTodoModal(t) {
    editingTodoId = t ? t.id : null;
    $id('#modal-title').textContent = t ? 'Edit task' : 'New task';
    $id('#f-title').value = t ? t.title : '';
    $id('#f-category').value = t ? (t.category || '') : '';
    $id('#f-deadline').value = t ? (t.deadline || '') : '';
    $id('#f-notes').value = t ? (t.notes || '') : '';
    $id('#modal-submit').textContent = t ? 'Save task' : 'Add task';
    setHidden($id('#modal'), false);
    if (!t) $id('#f-title').focus();
  }
  function setHidden(el, hidden) { el.classList.toggle('hidden', hidden); }

  on('#open-todo', 'click', () => { requestNotifyPermission(); openTodoModal(); });
  on('#modal-close', 'click', () => setHidden($id('#modal'), true));
  on('#modal-cancel', 'click', () => setHidden($id('#modal'), true));
  on('#modal-lesson-close', 'click', () => setHidden($id('#modal-lesson'), true));
  on('#modal-lesson-cancel', 'click', () => setHidden($id('#modal-lesson'), true));
  on('#modal-link-close', 'click', () => setHidden($id('#modal-link'), true));
  on('#modal-link-cancel', 'click', () => setHidden($id('#modal-link'), true));
  on('#modal', 'click', (e) => { if (e.target === $id('#modal')) setHidden($id('#modal'), true); });
  on('#modal-lesson', 'click', (e) => { if (e.target === $id('#modal-lesson')) setHidden($id('#modal-lesson'), true); });
  on('#modal-link', 'click', (e) => { if (e.target === $id('#modal-link')) setHidden($id('#modal-link'), true); });

  on('#modal-form', 'submit', async (e) => {
    e.preventDefault();
    const body = {
      title: $id('#f-title').value.trim(),
      category: $id('#f-category').value.trim() || 'general',
      deadline: $id('#f-deadline').value || null,
      notes: $id('#f-notes').value.trim(),
    };
    if (!body.title) { toast('Title is required', 'error'); return; }
    if (editingTodoId) {
      const res = await api.patch('/todos/' + editingTodoId, body);
      const i = state.todos.findIndex((t) => t.id === editingTodoId);
      if (res && i >= 0) Object.assign(state.todos[i], res);
    } else {
      const created = await api.post('/todos', body);
      state.todos.push(created);
      toast('Task added', 'success', body.title);
    }
    setHidden($id('#modal'), true);
    render();
  });

  // ====================== LESSONS ======================
  function parseYouTube(url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    const host = u.hostname.replace(/^www\./, '');
    if (!['youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) return null;
    const list = u.searchParams.get('list');
    if (list) return { kind: 'playlist', id: list };
    const id = u.searchParams.get('v')
      || (u.pathname.match(/\/(?:embed|shorts|live|watch)\/([\w-]{11})/) || [])[1]
      || (host === 'youtu.be' ? u.pathname.slice(1).split('/')[0] : null);
    return id ? { kind: 'video', id } : null;
  }

  function buildLessonVideos(panel, l) {
    const items = (l.items || []).filter((i) => i.videoId);
    if (l.kind === 'video' && !l.parsedId) {
      panel.innerHTML = '<div class="sub-hint">Nothing to list for this lesson.</div>';
      return;
    }
    if (items.length === 0 && l.kind === 'playlist') {
      panel.innerHTML = '<div class="sub-hint">Turn this playlist into a to-do list of videos.</div>' +
        '<button type="button" class="mini vid-load">Load playlist videos</button>';
      panel.querySelector('.vid-load').addEventListener('click', async () => {
        try {
          const data = await api.get('/lessons/' + l.id + '/items');
          if (Array.isArray(data)) l.items = data;
          render();
        } catch (e) {
          toast('Could not load videos: ' + e.message, 'error');
        }
      });
      return;
    }
    if (items.length === 0 && l.kind === 'video') {
      items.push({ videoId: l.parsedId, title: l.label || 'Video' });
    }

    let inner = '<div class="subs vid-list">';
    for (const it of items) {
      const node = (l.progress || {})[it.videoId] || {};
      const watched = (node.watched || 0) / 60;
      inner += '<div class="sub vid-row' + (it.watched ? ' done' : '') + '">' +
        '<button class="sub-check' + (it.watched ? ' on' : '') + '" title="Mark as watched"></button>' +
        '<span class="sub-title' + (it.watched ? ' done' : '') + '">' + esc(it.title) + '</span>' +
        (watched > 0 ? '<span class="vid-time">' + (Math.floor(watched) || 0) + 'm</span>' : '') +
        '<button class="mini vid-log" title="Log watch time (you watched this on another device)">+ min</button>' +
        '</div>';
    }
    inner += '</div>';
    inner += '<div class="sub-hint">Tick a video to mark it watched. Use "+ min" to log time you watched on your phone / another device.</div>';
    panel.innerHTML = inner;

    const checks = panel.querySelectorAll('.vid-row .sub-check');
    checks.forEach((chk, i) => {
      const it = items[i];
      if (!it) return;
      chk.addEventListener('click', async () => {
        try {
          const res = await api.patch('/lessons/' + l.id + '/items/' + it.videoId, { watched: !it.watched });
          const idx = state.lessons.findIndex((x) => x.id === l.id);
          if (res && idx >= 0) state.lessons[idx] = res;
          render();
        } catch (e) {
          toast(e.message, 'error');
        }
      });
    });
    const logs = panel.querySelectorAll('.vid-row .vid-log');
    logs.forEach((btn, i) => {
      const it = items[i];
      if (!it) return;
      btn.addEventListener('click', async () => {
        const minutes = prompt('How many minutes did you watch of "' + it.title + '"?', '15');
        if (minutes === null || minutes === '') return;
        const sec = Math.round(Number(minutes) * 60);
        if (!(sec > 0)) { toast('Enter a valid number of minutes', 'error'); return; }
        try {
          const res = await api.post('/lessons/' + l.id + '/log', { videoId: it.videoId, seconds: sec });
          const idx = state.lessons.findIndex((x) => x.id === l.id);
          if (res && idx >= 0) state.lessons[idx] = res;
          toast('Watch time logged', 'success', minutes + 'm for "' + it.title + '"');
          render();
        } catch (e) {
          toast(e.message, 'error');
        }
      });
    });
  }

  function renderLessons() {
    const list = $id('#lesson-list');
    list.innerHTML = '';
    if (state.lessons.length === 0) {
      $id('#lesson-empty').classList.remove('hidden');
      return;
    }
    $id('#lesson-empty').classList.add('hidden');
    for (const l of state.lessons) {
      const s = lessonSummary(l);
      const videosOpen = openLessons.has(l.id);
      const card = document.createElement('div');
      card.className = 'lesson';
      card.innerHTML =
        '<div class="lesson-head">' +
          '<div><div class="lesson-title"></div><div class="lesson-kind"></div></div>' +
          '<div class="lesson-mods">' +
            '<button class="mini" data-watch>Watch</button>' +
            '<a class="mini ext" target="_blank" rel="noopener">Open in YT</a>' +
            '<button class="mini" data-videos>Videos</button>' +
            '<button class="mini" data-del>Delete</button>' +
          '</div>' +
        '</div>' +
        '<div class="bar"><div class="fill" style="width:' + s.pct + '%"></div></div>' +
        '<div class="lesson-meta"><span><b class="pctv">0%</b> complete</span><span class="viewed"></span></div>' +
        '<div class="lesson-videos' + (videosOpen ? '' : ' hidden') + '"></div>';
      card.querySelector('.lesson-title').textContent = l.label;
      card.querySelector('.lesson-kind').textContent = (l.kind === 'playlist' ? 'playlist' : 'video') + (s.videos ? ' · ' + s.videos + ' video(s)' : '');
      card.querySelector('.pctv').textContent = s.pct.toFixed(0) + '%';
      card.querySelector('.viewed').textContent = s.videos ? fmtDur(s.watched) + ' / ' + fmtDur(s.total) : 'not started';

      const ext = card.querySelector('.ext');
      ext.href = l.url || '#';
      card.querySelector('[data-watch]').addEventListener('click', () => openLesson(l));
      card.querySelector('[data-videos]').addEventListener('click', () => {
        const panel = card.querySelector('.lesson-videos');
        panel.classList.toggle('hidden');
        if (panel.classList.contains('hidden')) openLessons.delete(l.id);
        else {
          openLessons.add(l.id);
          if (!panel.dataset.built) {
            buildLessonVideos(panel, l);
            panel.dataset.built = '1';
          }
        }
      });
      card.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Remove "' + l.label + '"?')) return;
        await api.del('/lessons/' + l.id);
        state.lessons = state.lessons.filter((x) => x.id !== l.id);
        openLessons.delete(l.id);
        if (active.lessonId === l.id) stopLesson();
        render();
      });
      const panel = card.querySelector('.lesson-videos');
      if (videosOpen) buildLessonVideos(panel, l);
      list.appendChild(card);
    }
  }

  on('#open-lesson', 'click', () => {
    requestNotifyPermission();
    setHidden($id('#modal-lesson'), false);
    $id('#l-label').focus();
  });

  on('#lesson-form', 'submit', async (e) => {
    e.preventDefault();
    const url = $id('#l-url').value.trim();
    const parsed = parseYouTube(url);
    if (!parsed) {
      toast('That does not look like a YouTube link', 'error');
      return;
    }
    const label = $id('#l-label').value.trim() || 'YouTube lesson';
    const created = await api.post('/lessons', { label, url, kind: parsed.kind, parsedId: parsed.id });
    if (created && parsed.kind === 'video') created.items = [{ videoId: parsed.id, title: label }];
    state.lessons.push(created);
    setHidden($id('#modal-lesson'), true);
    $id('#l-label').value = ''; $id('#l-url').value = '';
    toast('Lesson added', 'success', label);
    render();
  });

  // ================= YOUTUBE PLAYER & TRACKING ==================
  const YT_STATE = { ENDED: 0, PLAYING: 1, PAUSED: 2 };
  let apiReady = false;
  let player = null;
  const active = { lessonId: null };
  let lastCur = null;
  let dirty = {};   // videoId -> {watched, duration, title, notes, days}
  let saveTimer = null;
  let lastNotesVideo = null;

  function ensureYtApi() {
    if (window.YT && YT.Player) { apiReady = true; return; }
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onload = () => { if (window.YT && YT.Player) apiReady = true; };
    s.onerror = () => {};
    document.head.appendChild(s);
  }
  window.onYouTubeIframeAPIReady = () => { apiReady = true; };
  ensureYtApi();

  function createPlayer(readyCb) {
    try {
      player = new YT.Player('player-box', {
        width: '100%', height: '100%',
        videoId: 'dQw4w9WgXcQ',
        playerVars: { playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: () => { if (readyCb) readyCb(); },
          onStateChange: (ev) => {
            if (ev.data === YT_STATE.PLAYING) { lastCur = null; }
            else if (ev.data === YT_STATE.PAUSED || ev.data === YT_STATE.ENDED) { saveDirty(true); }
          },
        },
      });
    } catch (e) {
      toast('Could not start the YouTube player', 'error');
    }
  }

  function ensurePlayer(cb, attempt) {
    attempt = attempt || 0;
    if (apiReady && player) { cb(); return; }
    if (apiReady && !player) { createPlayer(cb); return; }
    if (attempt > 40) {
      toast('YouTube player could not load (offline?). Use "Open in YT" instead.', 'error');
      return;
    }
    setTimeout(() => ensurePlayer(cb, attempt + 1), 300);
  }

  function applyLoad(ref) {
    try {
      if (ref.kind === 'playlist') {
        player.loadPlaylist({ list: ref.id, listType: 'playlist' });
      } else {
        player.loadVideoById({ videoId: ref.id });
      }
    } catch (e) { toast('Could not load that video', 'error'); }
  }

  function openLesson(l) {
    requestNotifyPermission();
    active.lessonId = l.id;
    lastNotesVideo = null;
    $id('#dock-label').textContent = l.label;
    $id('#dock-now').textContent = 'Loading...';
    setHidden($id('#player-dock'), false);
    const ref = { kind: l.kind, id: l.parsedId };
    ensurePlayer(() => applyLoad(ref));
  }

  function currentVideoId() {
    try {
      const d = player && player.getVideoData ? player.getVideoData() : null;
      return (d && d.video_id) || null;
    } catch (e) { return null; }
  }

  function markDirty(v, node, extra) {
    const n = node || {};
    dirty[v] = dirty[v] || {};
    const d = dirty[v];
    if (n.watched != null) d.watched = Math.max(d.watched || 0, n.watched || 0);
    if (n.duration != null) d.duration = Math.max(d.duration || 0, n.duration || 0);
    if (n.title) d.title = n.title;
    if (extra) Object.assign(d, extra);
    return d;
  }

  function captureSegment() {
    if (!active.lessonId || !player) return;
    const v = currentVideoId();
    if (!v) return;
    const lesson = state.lessons.find((x) => x.id === active.lessonId);
    if (!lesson) return;

    let t = 0, dur = 0;
    try { t = player.getCurrentTime() || 0; dur = player.getDuration() || 0; } catch (e) {}

    const node = lesson.progress[v] || (lesson.progress[v] = { duration: 0, watched: 0, title: null, days: {}, notes: '' });
    node.duration = Math.max(node.duration || 0, dur);
    node.watched = Math.max(node.watched || 0, Math.round(t));
    try { const g = player.getVideoData(); if (g && g.title && !node.title) node.title = g.title; } catch (e) {}

    const delta = lastCur === null ? 0 : Math.min(Math.max(t - lastCur, 0), 5);
    lastCur = t;

    const day = todayStr();
    markDirty(v, node, { days: { [day]: delta } });

    const pct = dur > 0 ? clamp((t / dur) * 100, 0, 100) : 0;
    $id('#dock-now').textContent = node.title || '';
    $id('#dock-fill').style.width = pct + '%';
    $id('#dock-time').textContent = fmtClock(t) + ' / ' + (dur > 0 ? fmtClock(dur) : '...');
    $id('#dock-pct').textContent = pct.toFixed(0) + '%';

    if (lastNotesVideo !== v) { $id('#dock-notes').value = node.notes || ''; lastNotesVideo = v; }

    scheduleSave();
    renderStats();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveDirty(false), 2500);
  }

  async function saveDirty(now) {
    const ids = Object.keys(dirty);
    if (ids.length === 0 || !active.lessonId) return;
    const payload = { progress: {} };
    for (const v of ids) payload.progress[v] = Object.assign({}, dirty[v]);
    if (now) clearTimeout(saveTimer);
    try {
      const res = await api.patch('/lessons/' + active.lessonId, payload);
      if (res && res.progress) {
        const lesson = state.lessons.find((x) => x.id === active.lessonId);
        if (lesson) lesson.progress = res.progress || lesson.progress;
      }
      dirty = {};
    } catch (e) { /* keep to retry */ }
  }

  // per-video notes
  on('#dock-notes', 'input', () => {
    if (!active.lessonId) return;
    const v = currentVideoId();
    if (!v) return;
    const lesson = state.lessons.find((x) => x.id === active.lessonId);
    if (!lesson) return;
    const node = lesson.progress[v] || (lesson.progress[v] = { duration: 0, watched: 0, title: null, days: {}, notes: '' });
    node.notes = $id('#dock-notes').value;
    markDirty(v, node, { notes: node.notes });
    scheduleSave();
  });

  setInterval(() => {
    if (active.lessonId && player && player.getPlayerState && player.getPlayerState() === YT_STATE.PLAYING) {
      captureSegment();
    } else {
      lastCur = null;
    }
  }, 1000);

  on('#dock-close', 'click', () => {
    saveDirty(true);
    stopLesson();
  });

  function stopLesson() {
    active.lessonId = null;
    try { if (player && player.stopVideo) player.stopVideo(); } catch (e) {}
    setHidden($id('#player-dock'), true);
  }

  // ====================== QUICK LINKS (FB / INSTA) ======================
  function renderLinks() {
    const list = $id('#link-list');
    list.innerHTML = '';
    if (state.links.length === 0) {
      $id('#link-empty').classList.remove('hidden');
      list.style.display = 'none';
      return;
    }
    $id('#link-empty').classList.add('hidden');
    list.style.display = '';
    for (const link of state.links) {
      const card = document.createElement('div');
      card.className = 'link-card';
      card.innerHTML =
        '<div class="link-info">' +
          '<div class="lesson-title"></div>' +
          '<div class="link-url"></div>' +
        '</div>' +
        '<div class="lesson-mods">' +
          '<a class="mini ext" target="_blank" rel="noopener">Open</a>' +
          '<button class="mini" data-del>Delete</button>' +
        '</div>';
      card.querySelector('.lesson-title').textContent = link.title;
      card.querySelector('.link-url').textContent = link.url;
      card.querySelector('.ext').href = link.url;
      card.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this link?')) return;
        await api.del('/links/' + link.id);
        state.links = state.links.filter((x) => x.id !== link.id);
        renderLinks();
      });
      list.appendChild(card);
    }
  }

  on('#open-link', 'click', () => { setHidden($id('#modal-link'), false); $id('#ln-label').focus(); });
  on('#link-form', 'submit', async (e) => {
    e.preventDefault();
    const body = {
      title: $id('#ln-label').value.trim(),
      url: $id('#ln-url').value.trim(),
    };
    if (!/^https?:\/\//.test(body.url)) { toast('URL must start with http:// or https://', 'error'); return; }
    const created = await api.post('/links', body);
    state.links.push(created);
    setHidden($id('#modal-link'), true);
    $id('#ln-label').value = ''; $id('#ln-url').value = '';
    toast('Link saved', 'success', body.title);
    renderLinks();
  });

  // ====================== SEMESTER ======================
  const openSemesterCourses = new Set();
  const openSemesterWeeks = new Set(); // key = courseId + ':' + week
  let editingCourseId = null;
  let editingEntryId = null;
  let entryCourseId = null;
  let entryPresetWeek = null;
  let entryPresetDay = null;

  function semesterStats() {
    const totalEntries = state.semesterEntries.length;
    const weeks = new Set(state.semesterEntries.filter((e)=>e.week!=null && e.day!=null).map((e) => e.courseId + ':' + e.week));
    $id('#sem-courses').textContent = state.semesterCourses.length;
    $id('#sem-entries').textContent = totalEntries;
    const attPct = getTotalAttendancePct();
    $id('#sem-attendance').textContent = attPct + '%';
    $id('#sem-line').textContent = state.semesterCourses.length
      ? totalEntries + ' notes across ' + weeks.size + ' weeks — keep it up!'
      : '14 weeks — track what you learn every day.';
    renderSemesterConfig();
  }

  function entriesFor(courseId, week, day) {
    return state.semesterEntries.filter((e) => e.courseId === courseId && e.week === week && (day == null ? e.day == null : e.day === day));
  }
  function countForWeek(courseId, week) {
    return state.semesterEntries.filter((e) => e.courseId === courseId && e.week === week && e.day != null).length;
  }
  function generalEntriesForCourse(courseId) {
    return state.semesterEntries.filter((e) => e.courseId === courseId && e.type === 'general');
  }

  function renderSemester() {
    semesterStats();
    const list = $id('#semester-list');
    const empty = $id('#semester-empty');
    list.innerHTML = '';
    if (state.semesterCourses.length === 0) { empty.classList.remove('hidden'); return; }
    empty.classList.add('hidden');
    const sorted = [...state.semesterCourses].sort((a,b) => new Date(b.createdAt)-new Date(a.createdAt));
    for (const course of sorted) {
      const total = state.semesterEntries.filter((e) => e.courseId === course.id).length;
      const weekEntries = state.semesterEntries.filter((e)=>e.courseId===course.id && e.week!=null && e.day!=null);
      const weeksCovered = new Set(weekEntries.map((e)=>e.week)).size;
      const generalCount = generalEntriesForCourse(course.id).length;
      const isOpen = openSemesterCourses.has(course.id);
      const card = document.createElement('div');
      card.className = 'semester-course';
      card.innerHTML =
        '<div class="sem-head">' +
          '<div class="sem-info">' +
            '<div class="sem-title"></div>' +
            '<div class="sem-meta"></div>' +
            '<div class="sem-progress"><div class="bar"><div class="fill" style="width:' + Math.min(100, Math.round((weeksCovered/14)*100)) + '%"></div></div><span>' + weeksCovered + '/14 weeks · ' + total + ' entries' + (generalCount ? ' · ' + generalCount + ' general' : '') + '</span></div>' +
          '</div>' +
          '<div class="sem-actions">' +
            '<button class="mini sem-toggle">' + (isOpen ? 'Hide weeks' : 'Open weeks') + '</button>' +
            '<button class="mini sem-edit">Edit</button>' +
            '<button class="mini sem-del">Delete</button>' +
          '</div>' +
        '</div>' +
        '<div class="sem-body' + (isOpen ? '' : ' hidden') + '"></div>';
      card.querySelector('.sem-title').textContent = course.title;
      const metaParts = [];
      if (course.code) metaParts.push(course.code);
      if (course.instructor) metaParts.push(course.instructor);
      card.querySelector('.sem-meta').textContent = metaParts.join(' · ') || 'No code / instructor';
      const body = card.querySelector('.sem-body');
      // General notes OUTSIDE weeks
      const generalBox = document.createElement('div');
      generalBox.className = 'sem-general';
      const genEntries = generalEntriesForCourse(course.id);
      generalBox.innerHTML = '<div class="general-head"><b>General notes</b><span class="badge cat">' + genEntries.length + '</span><button class="mini gen-add">＋ Add general note</button></div>' +
        '<div class="general-desc">Extra material, summaries, or notes not tied to any week/day — outside the 14-week calendar.</div>';
      generalBox.querySelector('.gen-add').addEventListener('click', () => openEntryModal(course.id, null, null, true));
      const genList = document.createElement('div');
      genList.className = 'general-list';
      if (genEntries.length === 0) {
        genList.innerHTML = '<div class="day-empty">No general notes yet.</div>';
      } else {
        for (const e of genEntries) {
          const c = document.createElement('div');
          c.className = 'entry-card general';
          c.innerHTML = (e.title ? '<b>' + esc(e.title) + '</b>' : '') +
            '<div class="entry-content">' + esc(e.content) + '</div>' +
            '<div class="entry-actions"><button class="mini gen-edit">Edit</button><button class="mini gen-del">Delete</button></div>';
          c.querySelector('.gen-edit').addEventListener('click', () => openEntryModal(course.id, null, null, true, e));
          c.querySelector('.gen-del').addEventListener('click', async () => {
            if (!confirm('Delete this general note?')) return;
            await api.del('/semester/entries/' + e.id);
            state.semesterEntries = state.semesterEntries.filter((x) => x.id !== e.id);
            renderSemester();
          });
          genList.appendChild(c);
        }
      }
      generalBox.appendChild(genList);
      body.appendChild(generalBox);
      const weeksBox = document.createElement('div');
      weeksBox.className = 'sem-weeks';
      body.appendChild(weeksBox);
      buildWeeksPanel(weeksBox, course);
      card.querySelector('.sem-toggle').addEventListener('click', () => {
        if (openSemesterCourses.has(course.id)) openSemesterCourses.delete(course.id);
        else openSemesterCourses.add(course.id);
        renderSemester();
      });
      card.querySelector('.sem-edit').addEventListener('click', () => openCourseModal(course));
      card.querySelector('.sem-del').addEventListener('click', async () => {
        if (!confirm('Delete course "' + course.title + '" and all its entries?')) return;
        await api.del('/semester/courses/' + course.id);
        state.semesterCourses = state.semesterCourses.filter((c) => c.id !== course.id);
        state.semesterEntries = state.semesterEntries.filter((e) => e.courseId !== course.id);
        openSemesterCourses.delete(course.id);
        renderSemester();
      });
      list.appendChild(card);
    }
  }

  function buildWeeksPanel(container, course) {
    const weeksGrid = document.createElement('div');
    weeksGrid.className = 'weeks-grid';
    const cal = getCalendarInfo();
    for (let w = 1; w <= 14; w++) {
      const cnt = countForWeek(course.id, w);
      const key = course.id + ':' + w;
      const isOpen = openSemesterWeeks.has(key);
      const isCurrentWeek = cal && cal.isSemesterActive && cal.currentWeek === w;
      const btn = document.createElement('button');
      btn.className = 'week-pill' + (cnt>0 ? ' has' : '') + (isOpen ? ' open' : '') + (isCurrentWeek ? ' current-week' : '');
      btn.innerHTML = '<b>Week ' + w + '</b><span class="week-count">' + (cnt? cnt+' notes' : '0 notes') + (isCurrentWeek ? ' · <span style="color:var(--green)">NOW</span>' : '') + '</span>';
      btn.addEventListener('click', () => {
        if (openSemesterWeeks.has(key)) openSemesterWeeks.delete(key);
        else openSemesterWeeks.add(key);
        renderSemester();
      });
      weeksGrid.appendChild(btn);
    }
    container.appendChild(weeksGrid);

    // expanded week details - with attendance and click handlers
    for (let w = 1; w <= 14; w++) {
      const key = course.id + ':' + w;
      if (!openSemesterWeeks.has(key)) continue;
      const weekDetail = document.createElement('div');
      weekDetail.className = 'week-detail';
      weekDetail.innerHTML =
        '<div class="week-detail-head"><b>Week ' + w + '</b>' +
        '<button class="mini week-add-day">＋ Day note</button></div>' +
        '<div class="day-grid"></div>';
      weekDetail.querySelector('.week-add-day').addEventListener('click', () => openEntryModal(course.id, w, 1, false));
      const dayGrid = weekDetail.querySelector('.day-grid');
      const dayNames = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
      for (let d = 1; d <= 7; d++) {
        const dayEntries = entriesFor(course.id, w, d);
        const attendance = getAttendanceForDay(course.id, w, d);
        const isAttended = attendance && attendance.attended;
        const isToday = cal && cal.isSemesterActive && cal.currentWeek === w && cal.currentDay === d;
        const dayCol = document.createElement('div');
        dayCol.className = 'day-col' + (dayEntries.length ? ' has' : '') + (isAttended ? ' attended' : '') + (isToday ? ' today-col' : '');
        let entriesHtml = '';
        if (dayEntries.length === 0) entriesHtml = '<div class="day-empty">No notes</div>';
        else {
          entriesHtml = dayEntries.map((e) => {
            const title = e.title ? '<b>' + esc(e.title) + '</b>' : '';
            return '<div class="entry-card">' + title + '<div class="entry-content">' + esc(e.content) + '</div>' +
              '<div class="entry-actions"><button class="mini entry-edit" data-id="' + e.id + '">Edit</button><button class="mini entry-del" data-id="' + e.id + '">Delete</button></div></div>';
          }).join('');
        }
        let attBadge = '';
        if (isAttended) attBadge = '<span class="day-att-badge">✓ Present</span>';
        else if (isToday) attBadge = '<span class="day-att-badge" style="background:rgba(14,116,144,0.12);color:var(--cyan);">Today</span>';
        dayCol.innerHTML = '<div class="day-col-head"><span>Day ' + d + ' · ' + dayNames[d-1] + '</span>' + attBadge + '<button class="mini day-add">＋</button></div>' + entriesHtml;

        // Add button click
        dayCol.querySelector('.day-add').addEventListener('click', () => openEntryModal(course.id, w, d, false));

        // Single click on day column = open Keep Notes modal
        let clickTimer = null;
        dayCol.addEventListener('click', (e) => {
          if (e.target.closest('.day-add') || e.target.closest('.entry-edit') || e.target.closest('.entry-del') || e.target.closest('.entry-card')) return;
          if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; return; } // prevent double click from firing single
          clickTimer = setTimeout(() => {
            clickTimer = null;
            openKeepNotesModal(course.id, w, d);
          }, 250);
        });

        // Double click on day column = toggle attendance
        dayCol.addEventListener('dblclick', (e) => {
          if (e.target.closest('.day-add') || e.target.closest('.entry-edit') || e.target.closest('.entry-del')) return;
          if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
          e.preventDefault();
          toggleAttendance(course.id, w, d);
        });

        // attach edit/delete for entries in this day
        dayCol.querySelectorAll('.entry-edit').forEach((btn) => {
          const eid = btn.getAttribute('data-id');
          btn.addEventListener('click', () => {
            const entry = state.semesterEntries.find((x) => x.id === eid);
            if (entry) openEntryModal(course.id, entry.week, entry.day, false, entry);
          });
        });
        dayCol.querySelectorAll('.entry-del').forEach((btn) => {
          const eid = btn.getAttribute('data-id');
          btn.addEventListener('click', async () => {
            if (!confirm('Delete this entry?')) return;
            await api.del('/semester/entries/' + eid);
            state.semesterEntries = state.semesterEntries.filter((x) => x.id !== eid);
            renderSemester();
          });
        });
        dayGrid.appendChild(dayCol);
      }
      container.appendChild(weekDetail);
    }
  }

  async function toggleAttendance(courseId, week, day) {
    const existing = getAttendanceForDay(courseId, week, day);
    const cal = getCalendarInfo();
    const dateStr = cal ? todayStr() : todayStr();
    try {
      if (existing) {
        const res = await api.patch('/semester/attendance/' + existing.id, { attended: !existing.attended });
        const idx = state.semesterAttendance.findIndex(a => a.id === existing.id);
        if (idx >= 0) state.semesterAttendance[idx] = res;
        toast(res.attended ? 'Marked present ✓' : 'Attendance removed', res.attended ? 'success' : 'info');
      } else {
        const res = await api.post('/semester/attendance', { courseId, week, day, date: dateStr, attended: true });
        state.semesterAttendance.push(res);
        toast('Marked present ✓', 'success', 'Week ' + week + ', Day ' + day);
      }
      renderSemester();
    } catch (err) {
      toast('Failed: ' + err.message, 'error');
    }
  }

  function openCourseModal(course) {
    editingCourseId = course ? course.id : null;
    $id('#course-modal-title').textContent = course ? 'Edit course' : 'Add course';
    $id('#c-title').value = course ? course.title : '';
    $id('#c-code').value = course ? (course.code || '') : '';
    $id('#c-instructor').value = course ? (course.instructor || '') : '';
    $id('#course-submit').textContent = course ? 'Save course' : 'Add course';
    setHidden($id('#modal-course'), false);
    $id('#c-title').focus();
  }
  function openEntryModal(courseId, week, day, isGeneral, entry) {
    editingEntryId = entry ? entry.id : null;
    entryCourseId = courseId;
    entryPresetWeek = week;
    entryPresetDay = day;
    const effectiveIsGeneral = isGeneral || (entry && entry.week == null) || (week == null);
    $id('#entry-modal-title').textContent = entry ? 'Edit entry' : (effectiveIsGeneral ? 'Add general note (outside weeks)' : 'Add day note');
    // populate week options
    const weekSel = $id('#e-week');
    weekSel.innerHTML = '<option value="">— No week (general course note, outside 14 weeks) —</option>';
    for (let w=1; w<=14; w++) {
      const opt = document.createElement('option');
      opt.value = w; opt.textContent = 'Week ' + w;
      if (w === (entry ? entry.week : week)) opt.selected = true;
      weekSel.appendChild(opt);
    }
    if (effectiveIsGeneral && (entry ? entry.week == null : week == null)) weekSel.value = '';
    const daySel = $id('#e-day');
    daySel.innerHTML = '<option value="">— No day —</option>';
    for (let d=1; d<=7; d++) {
      const opt = document.createElement('option');
      opt.value = d; opt.textContent = 'Day ' + d;
      if (!effectiveIsGeneral && d === (entry ? entry.day : day)) opt.selected = true;
      daySel.appendChild(opt);
    }
    if (effectiveIsGeneral) {
      daySel.value = '';
      $id('#e-general').checked = true;
      daySel.disabled = true;
      weekSel.disabled = true;
    } else {
      $id('#e-general').checked = false;
      daySel.disabled = false;
      weekSel.disabled = false;
      if (day) daySel.value = day;
    }
    $id('#e-title').value = entry ? (entry.title || '') : '';
    $id('#e-content').value = entry ? entry.content : '';
    setHidden($id('#modal-entry'), false);
    $id('#e-content').focus();
  }

  function setupSemesterModals() {
    on('#open-course', 'click', () => openCourseModal(null));
    on('#modal-course-close', 'click', () => setHidden($id('#modal-course'), true));
    on('#modal-course-cancel', 'click', () => setHidden($id('#modal-course'), true));
    on('#modal-course', 'click', (e) => { if (e.target === $id('#modal-course')) setHidden($id('#modal-course'), true); });
    on('#course-form', 'submit', async (e) => {
      e.preventDefault();
      const body = { title: $id('#c-title').value.trim(), code: $id('#c-code').value.trim(), instructor: $id('#c-instructor').value.trim() };
      if (!body.title) { toast('Course name is required', 'error'); return; }
      if (editingCourseId) {
        const res = await api.patch('/semester/courses/' + editingCourseId, body);
        const idx = state.semesterCourses.findIndex((c)=>c.id===editingCourseId);
        if (idx>=0) state.semesterCourses[idx]=res;
        toast('Course updated', 'success', body.title);
      } else {
        const created = await api.post('/semester/courses', body);
        state.semesterCourses.push(created);
        openSemesterCourses.add(created.id);
        toast('Course added', 'success', body.title);
      }
      setHidden($id('#modal-course'), true);
      renderSemester();
    });

    on('#modal-entry-close', 'click', () => setHidden($id('#modal-entry'), true));
    on('#modal-entry-cancel', 'click', () => setHidden($id('#modal-entry'), true));
    on('#modal-entry', 'click', (e) => { if (e.target === $id('#modal-entry')) setHidden($id('#modal-entry'), true); });
    on('#e-general', 'change', () => {
      const checked = $id('#e-general').checked;
      $id('#e-day').disabled = checked;
      $id('#e-week').disabled = checked;
      if (checked) { $id('#e-day').value = ''; $id('#e-week').value = ''; }
    });
    on('#entry-form', 'submit', async (e) => {
      e.preventDefault();
      const weekVal = $id('#e-week').value;
      const week = weekVal === '' ? null : Number(weekVal);
      const isGeneral = $id('#e-general').checked;
      const dayVal = $id('#e-day').value;
      const day = isGeneral ? null : (dayVal ? Number(dayVal) : null);
      const title = $id('#e-title').value.trim();
      const content = $id('#e-content').value.trim();
      if (!isGeneral && !(week>=1 && week<=14)) { toast('Pick a week 1-14','error'); return; }
      if (!content) { toast('Content is required','error'); return; }
      const effectiveWeek = isGeneral ? null : week;
      if (editingEntryId) {
        const body = { week: effectiveWeek, day, title, content, type: isGeneral ? 'general' : (day ? 'daily' : 'general') };
        const res = await api.patch('/semester/entries/' + editingEntryId, body);
        const idx = state.semesterEntries.findIndex((x)=>x.id===editingEntryId);
        if (idx>=0) state.semesterEntries[idx]=res;
        toast('Entry updated','success');
      } else {
        const body = { week: effectiveWeek, day, title, content, type: isGeneral ? 'general' : (day ? 'daily' : 'general') };
        const res = await api.post('/semester/courses/' + entryCourseId + '/entries', body);
        state.semesterEntries.push(res);
        openSemesterCourses.add(entryCourseId);
        if (effectiveWeek != null) openSemesterWeeks.add(entryCourseId + ':' + effectiveWeek);
        toast('Entry saved','success', isGeneral ? 'general note' : 'Week ' + effectiveWeek + (day ? ' Day ' + day : ''));
      }
      setHidden($id('#modal-entry'), true);
      renderSemester();
    });
  }
  setupSemesterModals();

  // ====================== SEMESTER INTRO OVERLAY ======================
  function showSemesterIntro() {
    const intro = $id('#sem-intro');
    if (intro) {
      intro.classList.remove('hidden');
    }
  }

  on('#sem-intro-dismiss', 'click', () => {
    setHidden($id('#sem-intro'), true);
  });

  // ====================== SEMESTER CONFIG ======================
  let editingVacationIdx = null;
  let editingExamIdx = null;

  function renderSemesterConfig() {
    const cfg = state.semesterConfig;
    const infoEl = $id('#sem-config-info');
    if (!cfg || !cfg.startDate) {
      infoEl.innerHTML = '<span class="config-hint">Set your semester start/end dates to auto-track which week & day you\'re in. <b>Currently: manual mode (14 static weeks)</b></span>';
      return;
    }
    const start = new Date(cfg.startDate);
    const end = new Date(cfg.endDate);
    const today = new Date();
    const totalWeeks = cfg.totalWeeks || 14;

    // calculate current week
    const msPerWeek = 7 * 24 * 60 * 60 * 1000;
    const weeksSinceStart = Math.floor((today - start) / msPerWeek);
    const currentWeek = clamp(weeksSinceStart + 1, 1, totalWeeks);

    // calculate current day of week (1=Mon..7=Sun)
    const dayOfWeek = today.getDay(); // 0=Sun
    const currentDay = dayOfWeek === 0 ? 7 : dayOfWeek;

    // check if today is a vacation or exam gap
    const todayStr2 = todayStr();
    const isVacation = (cfg.vacations || []).some(v => todayStr2 >= v.start && todayStr2 <= v.end);
    const isExamGap = (cfg.examGaps || []).some(e => todayStr2 >= e.start && todayStr2 <= e.end);

    let statusBadge = '';
    if (isVacation) statusBadge = '<span class="cfg-current-badge" style="background:rgba(180,83,9,0.12);color:var(--amber);">🏖️ Vacation</span>';
    else if (isExamGap) statusBadge = '<span class="cfg-current-badge" style="background:rgba(219,39,119,0.12);color:var(--pink);">📝 Exam Gap</span>';
    else if (today >= start && today <= end) statusBadge = '<span class="cfg-current-badge">📅 Current: Week ' + currentWeek + ', Day ' + currentDay + '</span>';
    else if (today > end) statusBadge = '<span class="cfg-current-badge" style="background:rgba(220,38,38,0.12);color:var(--red);">Semester ended</span>';
    else statusBadge = '<span class="cfg-current-badge" style="background:rgba(14,116,144,0.12);color:var(--cyan);">Semester starts ' + cfg.startDate + '</span>';

    let html = '<div class="sem-config-detail">' +
      '<div class="cfg-item"><b>Start</b><span>' + cfg.startDate + '</span></div>' +
      '<div class="cfg-item"><b>End</b><span>' + cfg.endDate + '</span></div>' +
      '<div class="cfg-item"><b>Weeks</b><span>' + totalWeeks + '</span></div>' +
      '</div>' + statusBadge;

    if ((cfg.vacations || []).length > 0) {
      html += '<div style="margin-top:8px;font-size:12px;color:var(--muted);">Vacations: ' +
        cfg.vacations.map(v => v.label + ' (' + v.start + ' → ' + v.end + ')').join(', ') + '</div>';
    }
    if ((cfg.examGaps || []).length > 0) {
      html += '<div style="margin-top:4px;font-size:12px;color:var(--muted);">Exam gaps: ' +
        cfg.examGaps.map(e => e.label + ' (' + e.start + ' → ' + e.end + ')').join(', ') + '</div>';
    }

    infoEl.innerHTML = html;
  }

  function openSemConfigModal() {
    const cfg = state.semesterConfig || {};
    $id('#cfg-start').value = cfg.startDate || '';
    $id('#cfg-end').value = cfg.endDate || '';
    $id('#cfg-weeks').value = cfg.totalWeeks || 14;
    // render vacations
    renderCfgVacations(cfg.vacations || []);
    renderCfgExamGaps(cfg.examGaps || []);
    setHidden($id('#modal-sem-config'), false);
  }

  function renderCfgVacations(list) {
    const container = $id('#cfg-vacations');
    container.innerHTML = '';
    list.forEach((v, i) => {
      const row = document.createElement('div');
      row.className = 'cfg-row';
      row.innerHTML = '<input class="vac-label" placeholder="Label" value="' + esc(v.label || '') + '" />' +
        '<input class="vac-start" type="date" value="' + (v.start || '') + '" />' +
        '<input class="vac-end" type="date" value="' + (v.end || '') + '" />' +
        '<button type="button" class="mini cfg-rm" data-idx="' + i + '">✕</button>';
      row.querySelector('.cfg-rm').addEventListener('click', () => {
        list.splice(i, 1);
        renderCfgVacations(list);
      });
      container.appendChild(row);
    });
  }

  function renderCfgExamGaps(list) {
    const container = $id('#cfg-exam-gaps');
    container.innerHTML = '';
    list.forEach((e, i) => {
      const row = document.createElement('div');
      row.className = 'cfg-row';
      row.innerHTML = '<input class="exam-label" placeholder="Label" value="' + esc(e.label || '') + '" />' +
        '<input class="exam-start" type="date" value="' + (e.start || '') + '" />' +
        '<input class="exam-end" type="date" value="' + (e.end || '') + '" />' +
        '<button type="button" class="mini cfg-rm" data-idx="' + i + '">✕</button>';
      row.querySelector('.cfg-rm').addEventListener('click', () => {
        list.splice(i, 1);
        renderCfgExamGaps(list);
      });
      container.appendChild(row);
    });
  }

  on('#open-sem-config', 'click', () => openSemConfigModal());
  on('#modal-sem-config-close', 'click', () => setHidden($id('#modal-sem-config'), true));
  on('#modal-sem-config-cancel', 'click', () => setHidden($id('#modal-sem-config'), true));
  on('#modal-sem-config', 'click', (e) => { if (e.target === $id('#modal-sem-config')) setHidden($id('#modal-sem-config'), true); });

  on('#cfg-add-vacation', 'click', () => {
    const cfg = state.semesterConfig || {};
    const vacs = cfg.vacations || [];
    vacs.push({ label: '', start: '', end: '' });
    cfg.vacations = vacs;
    renderCfgVacations(vacs);
  });

  on('#cfg-add-exam', 'click', () => {
    const cfg = state.semesterConfig || {};
    const exams = cfg.examGaps || [];
    exams.push({ label: '', start: '', end: '' });
    cfg.examGaps = exams;
    renderCfgExamGaps(exams);
  });

  on('#sem-config-form', 'submit', async (e) => {
    e.preventDefault();
    const startDate = $id('#cfg-start').value;
    const endDate = $id('#cfg-end').value;
    const totalWeeks = Number($id('#cfg-weeks').value) || 14;
    if (!startDate || !endDate) { toast('Start and end dates are required', 'error'); return; }
    if (startDate > endDate) { toast('Start date must be before end date', 'error'); return; }

    // collect vacations
    const vacRows = $id('#cfg-vacations').querySelectorAll('.cfg-row');
    const vacations = [];
    vacRows.forEach(row => {
      const label = row.querySelector('.vac-label').value.trim();
      const start = row.querySelector('.vac-start').value;
      const end = row.querySelector('.vac-end').value;
      if (start && end) vacations.push({ label, start, end });
    });

    // collect exam gaps
    const examRows = $id('#cfg-exam-gaps').querySelectorAll('.cfg-row');
    const examGaps = [];
    examRows.forEach(row => {
      const label = row.querySelector('.exam-label').value.trim();
      const start = row.querySelector('.exam-start').value;
      const end = row.querySelector('.exam-end').value;
      if (start && end) examGaps.push({ label, start, end });
    });

    const body = { startDate, endDate, totalWeeks, vacations, examGaps };
    try {
      const res = await api.patch('/semester/config', body);
      state.semesterConfig = res;
      setHidden($id('#modal-sem-config'), true);
      toast('Semester schedule saved', 'success');
      render();
    } catch (err) {
      toast('Failed to save: ' + err.message, 'error');
    }
  });

  // ====================== CALENDAR HELPERS ======================
  function getCalendarInfo() {
    const cfg = state.semesterConfig;
    if (!cfg || !cfg.startDate || !cfg.endDate) return null;
    const start = new Date(cfg.startDate + 'T00:00:00');
    const end = new Date(cfg.endDate + 'T23:59:59');
    const today = new Date();
    const totalWeeks = cfg.totalWeeks || 14;
    const msPerWeek = 7 * 24 * 60 * 60 * 1000;
    const weeksSinceStart = Math.floor((today - start) / msPerWeek);
    const currentWeek = clamp(weeksSinceStart + 1, 1, totalWeeks);
    const dayOfWeek = today.getDay();
    const currentDay = dayOfWeek === 0 ? 7 : dayOfWeek;
    const todayS = todayStr();
    const isVacation = (cfg.vacations || []).some(v => todayS >= v.start && todayS <= v.end);
    const isExamGap = (cfg.examGaps || []).some(e => todayS >= e.start && todayS <= e.end);
    const isSemesterActive = today >= start && today <= end;
    return { currentWeek, currentDay, isVacation, isExamGap, isSemesterActive, startDate: cfg.startDate, endDate: cfg.endDate };
  }

  function getAttendanceForDay(courseId, week, day) {
    return state.semesterAttendance.find(a => a.courseId === courseId && a.week === week && a.day === day);
  }

  function getAttendanceCount(courseId) {
    return state.semesterAttendance.filter(a => a.courseId === courseId && a.attended).length;
  }

  function getTotalAttendancePct() {
    if (!state.semesterCourses.length) return 0;
    const cal = getCalendarInfo();
    if (!cal || !cal.isSemesterActive) return 0;
    let totalPossible = 0;
    let totalAttended = 0;
    for (const course of state.semesterCourses) {
      const attended = state.semesterAttendance.filter(a => a.courseId === course.id && a.attended).length;
      totalAttended += attended;
      totalPossible += cal.currentWeek * 5; // assume 5 class days per week
    }
    if (totalPossible === 0) return 0;
    return Math.round((totalAttended / totalPossible) * 100);
  }

  // ====================== KEEP NOTES MODAL ======================
  let keepNotesCourseId = null;
  let keepNotesWeek = null;
  let keepNotesDay = null;

  function openKeepNotesModal(courseId, week, day) {
    keepNotesCourseId = courseId;
    keepNotesWeek = week;
    keepNotesDay = day;
    const course = state.semesterCourses.find(c => c.id === courseId);
    $id('#modal-keep-notes').querySelector('h3').textContent =
      'Keep Notes — ' + (course ? course.title : '') + ' (Week ' + week + ', Day ' + day + ')';
    $id('#kn-title').value = '';
    $id('#kn-content').value = '';
    setHidden($id('#modal-keep-notes'), false);
    $id('#kn-content').focus();
  }

  on('#modal-keep-notes-close', 'click', () => setHidden($id('#modal-keep-notes'), true));
  on('#modal-keep-notes-cancel', 'click', () => setHidden($id('#modal-keep-notes'), true));
  on('#modal-keep-notes', 'click', (e) => { if (e.target === $id('#modal-keep-notes')) setHidden($id('#modal-keep-notes'), true); });

  on('#keep-notes-form', 'submit', async (e) => {
    e.preventDefault();
    const title = $id('#kn-title').value.trim();
    const content = $id('#kn-content').value.trim();
    if (!content) { toast('Content is required', 'error'); return; }
    try {
      const body = { week: keepNotesWeek, day: keepNotesDay, title, content, type: 'daily' };
      const res = await api.post('/semester/courses/' + keepNotesCourseId + '/entries', body);
      state.semesterEntries.push(res);
      openSemesterCourses.add(keepNotesCourseId);
      openSemesterWeeks.add(keepNotesCourseId + ':' + keepNotesWeek);
      setHidden($id('#modal-keep-notes'), true);
      toast('Note saved', 'success');
      render();
    } catch (err) {
      toast('Failed to save: ' + err.message, 'error');
    }
  });

  // ======================= STATS =======================
  function renderStats() {
    const minutes = state.lessons.reduce((s, l) => s + lessonMinutes(l), 0);
    $id('#st-focus').textContent = Math.round(minutes) + 'm';

    const done = state.todos.filter((t) => isDone(t)).length;
    const rate = state.todos.length ? Math.round((done / state.todos.length) * 100) : 0;
    $id('#st-rate').textContent = rate + '%';

    const week = [];
    const daysIdx = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const key = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
      week.push({ key, label: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getDay()], seconds: 0 });
      daysIdx[key] = week.length - 1;
    }
    for (const l of state.lessons) {
      for (const seg of Object.values(l.progress || {})) {
        if (!seg.days) continue;
        for (const [day, sec] of Object.entries(seg.days)) {
          if (day in daysIdx) week[daysIdx[day]].seconds += sec;
        }
      }
    }
    const maxSec = Math.max(1, ...week.map((w) => w.seconds));
    $id('#week-chart').innerHTML = week.map((d) =>
      '<div class="col' + (d.key === todayStr() ? ' today' : '') + '">' +
        '<span class="day">' + d.label + '</span>' +
        '<span class="colbar" style="height:' + Math.round(clamp(d.seconds / maxSec, 0, 1) * 100) + '%"></span>' +
        '<span class="day">' + (d.seconds > 0 ? Math.round(d.seconds / 60) : '') + '</span>' +
      '</div>'
    ).join('');

    const statsList = $id('#stats-lessons');
    statsList.innerHTML = '';
    const hasLessons = state.lessons.length > 0;
    $id('#stats-empty').classList.toggle('hidden', hasLessons);
    statsList.style.display = hasLessons ? '' : 'none';
    for (const l of state.lessons) {
      const s = lessonSummary(l);
      const el = document.createElement('div');
      el.className = 'lesson';
      el.innerHTML =
        '<div class="lesson-head"><div><div class="lesson-title"></div><span class="lesson-kind">' + s.pct.toFixed(0) + '%</span></div></div>' +
        '<div class="bar"><div class="fill" style="width:' + s.pct + '%"></div></div>' +
        '<div class="lesson-meta"><span>' + s.videos + ' video(s)</span><span><b>watched ' + fmtDur(s.watched) + '</b></span></div>';
      el.querySelector('.lesson-title').textContent = l.label;
      statsList.appendChild(el);
    }

    const cats = {};
    for (const t of state.todos) {
      const c = t.category || 'general';
      cats[c] = cats[c] || { total: 0, done: 0 };
      cats[c].total += 1;
      if (isDone(t)) cats[c].done += 1;
    }
    const catBars = Object.entries(cats).sort((a, b) => b[1].total - a[1].total);
    $id('#cat-bars').innerHTML = catBars.length
      ? catBars.map(([c, v]) => {
          const filled = Math.round((v.done / v.total) * 100);
          const col = catColor(c);
          return '<div class="cat-row">' +
            '<span class="cat-name">' + esc(c) + '</span>' +
            '<div class="bar"><div class="fill" style="width:' + filled + '%;background:linear-gradient(90deg,' + col + ',' + col + 'cc)"></div></div>' +
            '<span class="cat-count">' + v.done + '/' + v.total + '</span>' +
          '</div>';
        }).join('')
      : '<div class="empty">No tasks yet to analyze.</div>';
  }

  // ======================= DUE CHECK =======================
  function checkDue() {
    const today = todayStr();
    const due = [];
    for (const t of state.todos) {
      if (isDone(t) || !t.deadline) continue;
      const hours = (new Date(t.deadline + 'T23:59:59') - Date.now()) / 3600000;
      if (hours < 0 || hours <= 72) {
        const key = t.id + '|' + today;
        if (!state.notified[key]) {
          state.notified[key] = true;
          due.push(t);
        }
      }
    }
    if (due.length === 1) {
      toast('Due soon', 'info', '"' + due[0].title + '" — ' + dueInfo(due[0]).label);
      maybeNotify('TodoTrack: task due soon', '"' + due[0].title + '" ' + dueInfo(due[0]).label);
    } else if (due.length > 1) {
      toast(due.length + ' tasks due soon', 'info', due.map((t) => t.title).join(' • '));
      maybeNotify('TodoTrack: tasks due soon', due.map((t) => t.title).join(', '));
    }
  }

  // ======================= HERO =======================
  function renderHero() {
    const h = new Date().getHours();
    const greeting = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    $id('#greeting').textContent = greeting;
    const overdue = state.todos.filter((t) => !isDone(t) && t.deadline && t.deadline < todayStr()).length;
    if (overdue > 0) {
      $id('#hero-line').textContent = overdue + ' task(s) overdue. Chip away at them!';
    } else {
      $id('#hero-line').textContent = 'Add your first goal and start earning XP.';
    }
    $id('#s-due').textContent = overdue;
    $id('#s-done').textContent = state.todos.filter((t) => isDone(t)).length;
    $id('#s-live').textContent = state.todos.filter((t) => !isDone(t) && taskPct(t) > 0).length;
  }

  function renderXP() {
    const xp = computeXP();
    $id('#xp').textContent = xp;
    $id('#st-xp').textContent = xp;
  }

  // ======================= MAIN =======================
  function render() {
    renderXP();
    renderHero();
    renderTodos();
    renderLessons();
    renderLinks();
    renderSemester();
    renderStats();
    checkDue();
  }

  async function loadPlaylistItems() {
    for (const l of state.lessons) {
      if (l.kind !== 'playlist' || (l.items && l.items.length)) continue;
      try {
        const data = await api.get('/lessons/' + l.id + '/items');
        if (Array.isArray(data)) {
          l.items = data;
          render();
        }
      } catch (e) { /* leave the Load button available */ }
    }
  }

  async function init() {
    try {
      const [todos, lessons, links, courses, entries, config, attendance] = await Promise.all([
        api.get('/todos'), api.get('/lessons'), api.get('/links'),
        api.get('/semester/courses'), api.get('/semester/entries'),
        api.get('/semester/config'), api.get('/semester/attendance'),
      ]);
      if (Array.isArray(todos)) state.todos = todos;
      if (Array.isArray(lessons)) state.lessons = lessons;
      if (Array.isArray(links)) state.links = links;
      if (Array.isArray(courses)) state.semesterCourses = courses;
      if (Array.isArray(entries)) state.semesterEntries = entries;
      if (config && typeof config === 'object') state.semesterConfig = config;
      if (Array.isArray(attendance)) state.semesterAttendance = attendance;
    } catch (e) {
      toast('Could not reach the local server.', 'error');
    }
    render();
    setInterval(checkDue, 60000);
    loadPlaylistItems();
  }

  init();
})();