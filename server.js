const express = require('express');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const ok = (res, data) => res.json({ ok: true, data });
const bad = (res, status, message) => res.status(status).json({ ok: false, message });

function inBounds(value, min, max, fallback) {
  const n = Number(value);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function recomputeTodo(todo) {
  const subs = Array.isArray(todo.subtasks) ? todo.subtasks : [];
  if (subs.length > 0) {
    const done = subs.filter((s) => s.done).length;
    todo.progress = Math.round((done / subs.length) * 100);
    if (todo.progress === 100) {
      todo.status = true;
      if (!todo.completedAt) todo.completedAt = new Date().toISOString();
    } else {
      todo.status = false;
      todo.completedAt = null;
    }
  }
  return todo;
}

function localDateStr() {
  const d = new Date();
  const p = (n) => String(n < 10 ? '0' + n : n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function decodeHtml(s) {
  return String(s).replace(/\\u0026/g, '&').replace(/\\"/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function parsePlaylistItems(html) {
  const items = [];
  try {
    const m = html.match(/ytInitialData\s*=\s*({.+?});\s*<\/script>/s);
    if (m) {
      const data = JSON.parse(m[1]);
      const tabs = (data.contents && data.contents.twoColumnBrowseResultsRenderer && data.contents.twoColumnBrowseResultsRenderer.tabs) || [];
      const content = (tabs[0] && tabs[0].tabRenderer && tabs[0].tabRenderer.content) || null;
      const secs = (content && content.sectionListRenderer && content.sectionListRenderer.contents) || [];
      for (const sec of secs) {
        const itemSec = sec.itemSectionRenderer && sec.itemSectionRenderer.contents;
        const listRenderer = itemSec && itemSec[0] && itemSec[0].playlistVideoListRenderer;
        const list = (listRenderer && listRenderer.contents) || [];
        for (const v of list) {
          const r = (v.playlistVideoRenderer || v.videoRenderer || {});
          const videoId = r.videoId;
          const title = (r.title && (r.title.runs && r.title.runs[0].text || r.title.simpleText)) || '';
          if (videoId && title) items.push({ videoId, title: String(title) });
        }
      }
    }
  } catch (e) { /* fall through to regex */ }
  if (items.length > 0) return items;

  const ids = [];
  const titles = [];
  const idRe = /"videoId":"([\w-]{11})"/g;
  let mm;
  while ((mm = idRe.exec(html)) !== null) ids.push(mm[1]);
  const titleRe = /"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
  while ((mm = titleRe.exec(html)) !== null) titles.push(decodeHtml(mm[1]).replace(/\\n/g, ''));
  const n = Math.max(ids.length, titles.length);
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    const videoId = ids[i];
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    items.push({ videoId, title: titles[i] || 'Video ' + (i + 1) });
  }
  return items;
}

async function fetchLessonItems(lesson) {
  if (lesson.kind === 'playlist' && lesson.parsedId) {
    const url = 'https://www.youtube.com/playlist?list=' + encodeURIComponent(lesson.parsedId);
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        'Cookie': 'CONSENT=YES+cb.20210328-17-p0.en+FX+419',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
    if (!res.ok) throw new Error('YouTube returned HTTP ' + res.status);
    const html = await res.text();
    const items = parsePlaylistItems(html);
    if (items.length === 0) throw new Error('could not read the playlist from YouTube');
    return items;
  }
  if (lesson.parsedId) {
    return [{ videoId: lesson.parsedId, title: lesson.label || 'Video' }];
  }
  return [];
}

app.get('/api/health', (req, res) => ok(res, { up: true }));

app.get('/api/todos', (req, res) => ok(res, store.get('todos')));
app.post('/api/todos', (req, res) => {
  const { title, category = 'general', deadline, notes = '' } = req.body || {};
  if (!title || typeof title !== 'string' || !title.trim()) {
    return bad(res, 400, 'title is required');
  }
  if (deadline && !/^\d{4}-\d{2}-\d{2}$/.test(deadline + '')) {
    return bad(res, 400, 'deadline must be YYYY-MM-DD');
  }
  const todo = store.insert('todos', {
    title: title.trim(),
    category,
    deadline: deadline || null,
    notes,
    progress: 0,
    status: false,
    completedAt: null
  });
  ok(res, todo);
});

app.patch('/api/todos/:id', (req, res) => {
  const { progress, status, title, category, deadline, notes } = req.body || {};
  const changes = {};
  if (progress !== undefined) {
    const p = inBounds(progress, 0, 100, 0);
    changes.progress = p;
    changes.status = p >= 100;
    if (p >= 100 && !req.body.forceKeep) changes.completedAt = new Date().toISOString();
    if (p < 100) changes.completedAt = null;
  }
  if (status !== undefined) {
    changes.status = !!status;
    changes.completedAt = status ? new Date().toISOString() : null;
  }
  if (title !== undefined) changes.title = title;
  if (category !== undefined) changes.category = category;
  if (deadline !== undefined) changes.deadline = deadline || null;
  if (notes !== undefined) changes.notes = notes;
  const updated = store.patch('todos', req.params.id, changes);
  if (!updated) return bad(res, 404, 'todo not found');
  ok(res, updated);
});

app.delete('/api/todos/:id', (req, res) => {
  if (!store.remove('todos', req.params.id)) return bad(res, 404, 'todo not found');
  ok(res, { deleted: true });
});

app.post('/api/todos/:id/subtasks', (req, res) => {
  const todo = store.get('todos').find((t) => t.id === req.params.id);
  if (!todo) return bad(res, 404, 'todo not found');
  const title = (req.body && req.body.title) || '';
  if (!title.trim()) return bad(res, 400, 'subtask title is required');
  const subtask = { id: require('crypto').randomUUID(), title: title.trim(), done: false };
  todo.subtasks = todo.subtasks || [];
  todo.subtasks.push(subtask);
  recomputeTodo(todo);
  store.save();
  ok(res, todo);
});

app.patch('/api/todos/:id/subtasks/:subId', (req, res) => {
  const todo = store.get('todos').find((t) => t.id === req.params.id);
  if (!todo) return bad(res, 404, 'todo not found');
  const sub = (todo.subtasks || []).find((s) => s.id === req.params.subId);
  if (!sub) return bad(res, 404, 'subtask not found');
  if (req.body && typeof req.body.done === 'boolean') sub.done = req.body.done;
  if (req.body && typeof req.body.title === 'string' && req.body.title.trim()) sub.title = req.body.title.trim();
  recomputeTodo(todo);
  store.save();
  ok(res, todo);
});

app.delete('/api/todos/:id/subtasks/:subId', (req, res) => {
  const todo = store.get('todos').find((t) => t.id === req.params.id);
  if (!todo) return bad(res, 404, 'todo not found');
  const before = (todo.subtasks || []).length;
  todo.subtasks = (todo.subtasks || []).filter((s) => s.id !== req.params.subId);
  if (todo.subtasks.length === before) return bad(res, 404, 'subtask not found');
  recomputeTodo(todo);
  store.save();
  ok(res, todo);
});

app.get('/api/lessons', (req, res) => ok(res, store.get('lessons')));
app.post('/api/lessons', (req, res) => {
  const { label, url, cover, kind = 'video', parsedId = '' } = req.body || {};
  if (!label || !url || typeof label !== 'string' || typeof url !== 'string') {
    return bad(res, 400, 'label and url are required');
  }
  const lesson = store.insert('lessons', {
    label: label.trim(),
    url: url.trim(),
    kind,
    parsedId,
    cover: cover || null,
    progress: {}
  });
  ok(res, lesson);
});

app.patch('/api/lessons/:id', (req, res) => {
  const { progress, label, url, cover } = req.body || {};
  const changes = {};
  if (progress && typeof progress === 'object') {
    const merged = { ...(store.get('lessons').find((l) => l.id === req.params.id) || {}).progress };
    for (const [videoId, seg] of Object.entries(progress)) {
      const cur = merged[videoId] || { duration: 0, watched: 0, days: {} };
      const curDays = cur.days || {};
      const inDays = seg.days || {};
      const days = { ...curDays };
      for (const [day, sec] of Object.entries(inDays)) {
        days[day] = (days[day] || 0) + Math.max(0, Number(sec) || 0);
      }
      merged[videoId] = {
        duration: inBounds(seg.duration, 0, 100000, cur.duration),
        watched: Math.max(inBounds(seg.watched, 0, 100000, cur.watched), cur.watched || 0),
        title: seg.title || cur.title || null,
        notes: typeof seg.notes === 'string' ? seg.notes : (cur.notes || '' ),
        days
      };
    }
    changes.progress = merged;
  } else if (progress !== undefined) {
    return bad(res, 400, 'progress must be an object of video segments');
  }
  if (label !== undefined) changes.label = label;
  if (url !== undefined) changes.url = url;
  if (cover !== undefined) changes.cover = cover;
  const updated = store.patch('lessons', req.params.id, changes);
  if (!updated) return bad(res, 404, 'lesson not found');
  ok(res, updated);
});

app.delete('/api/lessons/:id', (req, res) => {
  if (!store.remove('lessons', req.params.id)) return bad(res, 404, 'lesson not found');
  ok(res, { deleted: true });
});

app.get('/api/lessons/:id/items', async (req, res) => {
  const lesson = store.get('lessons').find((l) => l.id === req.params.id);
  if (!lesson) return bad(res, 404, 'lesson not found');
  try {
    const items = await fetchLessonItems(lesson);
    lesson.items = items;
    store.save();
    ok(res, items);
  } catch (e) {
    bad(res, 502, 'Could not load the video list: ' + e.message);
  }
});

app.patch('/api/lessons/:id/items/:videoId', (req, res) => {
  const lesson = store.get('lessons').find((l) => l.id === req.params.id);
  if (!lesson) return bad(res, 404, 'lesson not found');
  const item = (lesson.items || []).find((i) => i.videoId === req.params.videoId);
  if (!item) return bad(res, 404, 'video not in this playlist');
  const watched = req.body && typeof req.body.watched === 'boolean' ? req.body.watched : !item.watched;
  lesson.progress = lesson.progress || {};
  const node = lesson.progress[item.videoId] || (lesson.progress[item.videoId] = { duration: 0, watched: 0, days: {}, title: null, notes: '' });
  if (watched && node.duration > 0 && node.watched < node.duration) {
    node.watched = node.duration;
    node.days = node.days || {};
    node.days[localDateStr()] = (node.days[localDateStr()] || 0) + (node.duration - (node.watched || 0));
  }
  item.watched = watched;
  store.save();
  ok(res, lesson);
});

app.post('/api/lessons/:id/log', (req, res) => {
  const lesson = store.get('lessons').find((l) => l.id === req.params.id);
  if (!lesson) return bad(res, 404, 'lesson not found');
  const videoId = (req.body && req.body.videoId) || lesson.parsedId || null;
  if (!videoId) return bad(res, 400, 'no video id');
  const seconds = inBounds(req.body && req.body.seconds, 1, 86400, 60);
  lesson.progress = lesson.progress || {};
  const node = lesson.progress[videoId] || (lesson.progress[videoId] = { duration: 0, watched: 0, days: {}, title: null, notes: '' });
  node.watched = (node.watched || 0) + seconds;
  node.days = node.days || {};
  node.days[localDateStr()] = (node.days[localDateStr()] || 0) + seconds;
  const item = (lesson.items || []).find((i) => i.videoId === videoId);
  if (item && !item.watched && node.duration > 0 && node.watched >= node.duration) item.watched = true;
  store.save();
  ok(res, lesson);
});

app.get('/api/links', (req, res) => ok(res, store.get('links')));
app.post('/api/links', (req, res) => {
  const { title, url } = req.body || {};
  if (!title || !url || typeof title !== 'string' || typeof url !== 'string') {
    return bad(res, 400, 'title and url are required');
  }
  if (!/^https?:\/\//i.test(url)) return bad(res, 400, 'url must start with http(s)://');
  const link = store.insert('links', { title: title.trim(), url: url.trim() });
  ok(res, link);
});
app.delete('/api/links/:id', (req, res) => {
  if (!store.remove('links', req.params.id)) return bad(res, 404, 'link not found');
  ok(res, { deleted: true });
});

// ============ SEMESTER / ENGINEERING COURSES ============
app.get('/api/semester/courses', (req, res) => ok(res, store.get('semesterCourses')));
app.post('/api/semester/courses', (req, res) => {
  const { title, code, instructor, color } = req.body || {};
  if (!title || typeof title !== 'string' || !title.trim()) return bad(res, 400, 'title is required');
  const course = store.insert('semesterCourses', {
    title: title.trim(),
    code: (code || '').trim() || null,
    instructor: (instructor || '').trim() || null,
    color: color || null
  });
  ok(res, course);
});
app.patch('/api/semester/courses/:id', (req, res) => {
  const { title, code, instructor, color } = req.body || {};
  const changes = {};
  if (title !== undefined) {
    if (!title || !String(title).trim()) return bad(res, 400, 'title is required');
    changes.title = String(title).trim();
  }
  if (code !== undefined) changes.code = String(code).trim() || null;
  if (instructor !== undefined) changes.instructor = String(instructor).trim() || null;
  if (color !== undefined) changes.color = color || null;
  const updated = store.patch('semesterCourses', req.params.id, changes);
  if (!updated) return bad(res, 404, 'course not found');
  ok(res, updated);
});
app.delete('/api/semester/courses/:id', (req, res) => {
  if (!store.remove('semesterCourses', req.params.id)) return bad(res, 404, 'course not found');
  // cascade delete entries for this course
  const entries = store.get('semesterEntries');
  const remaining = entries.filter((e) => e.courseId !== req.params.id);
  if (remaining.length !== entries.length) {
    store.db.semesterEntries = remaining;
    store.save();
  }
  ok(res, { deleted: true });
});

app.get('/api/semester/entries', (req, res) => {
  const { courseId } = req.query || {};
  let entries = store.get('semesterEntries');
  if (courseId) entries = entries.filter((e) => e.courseId === courseId);
  ok(res, entries);
});
app.get('/api/semester/courses/:id/entries', (req, res) => {
  const course = store.get('semesterCourses').find((c) => c.id === req.params.id);
  if (!course) return bad(res, 404, 'course not found');
  const entries = store.get('semesterEntries').filter((e) => e.courseId === req.params.id);
  ok(res, entries);
});
app.post('/api/semester/courses/:id/entries', (req, res) => {
  const course = store.get('semesterCourses').find((c) => c.id === req.params.id);
  if (!course) return bad(res, 404, 'course not found');
  const { week, day, title, content, type } = req.body || {};
  let w = null;
  if (type === 'general' && (week === undefined || week === null || week === '')) {
    w = null;
  } else {
    const wn = Number(week);
    if (!Number.isInteger(wn) || wn < 1 || wn > 14) return bad(res, 400, 'week must be 1-14 (or omit for general note outside weeks)');
    w = wn;
  }
  let d = null;
  if (day !== undefined && day !== null && day !== '') {
    const dn = Number(day);
    if (!Number.isInteger(dn) || dn < 1 || dn > 7) return bad(res, 400, 'day must be 1-7 or empty for general note');
    d = dn;
  }
  let entryType = type;
  if (w === null) entryType = 'general';
  else if (d === null) entryType = 'general';
  else entryType = entryType === 'general' ? 'general' : 'daily';
  if (type === 'general') { entryType = 'general'; if (w === null) d = null; }
  if (w !== null && type === 'general' && d !== null) d = null;
  if (!content || typeof content !== 'string' || !content.trim()) return bad(res, 400, 'content is required');
  const entry = store.insert('semesterEntries', {
    courseId: req.params.id,
    week: w,
    day: d,
    title: (title || '').trim() || null,
    content: content.trim(),
    type: entryType
  });
  ok(res, entry);
});
app.patch('/api/semester/entries/:id', (req, res) => {
  const entry = store.get('semesterEntries').find((e) => e.id === req.params.id);
  if (!entry) return bad(res, 404, 'entry not found');
  const changes = {};
  if (req.body.week !== undefined) {
    if (req.body.week === null || req.body.week === '') changes.week = null;
    else {
      const w = Number(req.body.week);
      if (!Number.isInteger(w) || w < 1 || w > 14) return bad(res, 400, 'week must be 1-14 or null for general note');
      changes.week = w;
    }
  }
  if (req.body.day !== undefined) {
    if (req.body.day === null || req.body.day === '') changes.day = null;
    else {
      const dn = Number(req.body.day);
      if (!Number.isInteger(dn) || dn < 1 || dn > 7) return bad(res, 400, 'day must be 1-7');
      changes.day = dn;
    }
  }
  if (req.body.title !== undefined) changes.title = String(req.body.title).trim() || null;
  if (req.body.content !== undefined) {
    if (!String(req.body.content).trim()) return bad(res, 400, 'content is required');
    changes.content = String(req.body.content).trim();
  }
  if (req.body.type !== undefined) {
    if (req.body.type === 'general') { changes.type = 'general'; changes.day = null; }
    else if (req.body.type === 'daily') changes.type = 'daily';
  }
  // auto-adjust type based on day/week if not explicitly set
  if (changes.week === null) { changes.type = 'general'; changes.day = null; }
  if (changes.day === null && changes.type !== 'daily') changes.type = 'general';
  if (changes.day !== null && changes.day !== undefined && !changes.type && changes.week !== null) changes.type = 'daily';
  const updated = store.patch('semesterEntries', req.params.id, changes);
  ok(res, updated);
});
app.delete('/api/semester/entries/:id', (req, res) => {
  if (!store.remove('semesterEntries', req.params.id)) return bad(res, 404, 'entry not found');
  ok(res, { deleted: true });
});

// ============ SEMESTER CONFIG (Global schedule) ============
app.get('/api/semester/config', (req, res) => ok(res, store.get('semesterConfig')));
app.patch('/api/semester/config', (req, res) => {
  const { startDate, endDate, totalWeeks, vacations, examGaps } = req.body || {};
  const current = store.get('semesterConfig') || {};
  const changes = {};
  if (startDate !== undefined) changes.startDate = startDate || null;
  if (endDate !== undefined) changes.endDate = endDate || null;
  if (totalWeeks !== undefined) changes.totalWeeks = inBounds(totalWeeks, 1, 52, 14);
  if (vacations !== undefined && Array.isArray(vacations)) changes.vacations = vacations;
  if (examGaps !== undefined && Array.isArray(examGaps)) changes.examGaps = examGaps;
  if (current && current.id) {
    const updated = store.patch('semesterConfig', current.id, changes);
    return ok(res, updated);
  }
  // first time setup — use insert but as a single object
  const config = Object.assign({ id: 'singleton', startDate: null, endDate: null, totalWeeks: 14, vacations: [], examGaps: [] }, current, changes);
  if (!store.get('semesterConfig') || !store.get('semesterConfig').id) {
    store.db.semesterConfig = config;
    store.save();
  } else {
    store.patch('semesterConfig', 'singleton', changes);
  }
  ok(res, store.get('semesterConfig'));
});

// ============ SEMESTER ATTENDANCE ============
app.get('/api/semester/attendance', (req, res) => {
  const { courseId, week } = req.query || {};
  let entries = store.get('semesterAttendance');
  if (courseId) entries = entries.filter((e) => e.courseId === courseId);
  if (week !== undefined && week !== '') entries = entries.filter((e) => e.week === Number(week));
  ok(res, entries);
});
app.post('/api/semester/attendance', (req, res) => {
  const { courseId, week, day, date, attended, notes } = req.body || {};
  if (!courseId) return bad(res, 400, 'courseId is required');
  const wn = Number(week);
  if (!Number.isInteger(wn) || wn < 1 || wn > 14) return bad(res, 400, 'week must be 1-14');
  const dn = Number(day);
  if (!Number.isInteger(dn) || dn < 1 || dn > 7) return bad(res, 400, 'day must be 1-7');
  // check if attendance already exists for this course+week+day
  const existing = store.get('semesterAttendance').find((a) => a.courseId === courseId && a.week === wn && a.day === dn);
  if (existing) {
    // toggle or update
    const updated = store.patch('semesterAttendance', existing.id, {
      attended: attended !== undefined ? !!attended : !existing.attended,
      notes: notes !== undefined ? (notes || '').trim() : existing.notes,
      date: date || existing.date
    });
    return ok(res, updated);
  }
  const entry = store.insert('semesterAttendance', {
    courseId,
    week: wn,
    day: dn,
    date: date || null,
    attended: attended !== undefined ? !!attended : true,
    notes: (notes || '').trim() || ''
  });
  ok(res, entry);
});
app.patch('/api/semester/attendance/:id', (req, res) => {
  const entry = store.get('semesterAttendance').find((a) => a.id === req.params.id);
  if (!entry) return bad(res, 404, 'attendance record not found');
  const changes = {};
  if (req.body.attended !== undefined) changes.attended = !!req.body.attended;
  if (req.body.notes !== undefined) changes.notes = (req.body.notes || '').trim();
  if (req.body.date !== undefined) changes.date = req.body.date;
  const updated = store.patch('semesterAttendance', req.params.id, changes);
  ok(res, updated);
});
app.delete('/api/semester/attendance/:id', (req, res) => {
  if (!store.remove('semesterAttendance', req.params.id)) return bad(res, 404, 'attendance record not found');
  ok(res, { deleted: true });
});

app.listen(PORT, () => {
  console.log(`TodoTrack running at http://localhost:${PORT}`);
});