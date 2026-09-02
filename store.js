const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');

const DEFAULT_DB = { todos: [], lessons: [], links: [], semesterCourses: [], semesterEntries: [], semesterConfig: null, semesterAttendance: [] };

function uid() {
  return crypto.randomUUID();
}

function normalizeTodo(t) {
  if (t && typeof t.status !== 'boolean') {
    t.status = t.status === true || t.status === 'true' || t.status === 'done' || t.status === 'completed';
  }
  if (t && !Array.isArray(t.subtasks)) t.subtasks = [];
  return t;
}

function load() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const data = JSON.parse(raw);
      return {
        todos: (Array.isArray(data.todos) ? data.todos : []).map(normalizeTodo),
        lessons: Array.isArray(data.lessons) ? data.lessons : [],
        links: Array.isArray(data.links) ? data.links : [],
        semesterCourses: Array.isArray(data.semesterCourses) ? data.semesterCourses : [],
        semesterEntries: Array.isArray(data.semesterEntries) ? data.semesterEntries : [],
        semesterConfig: data.semesterConfig || null,
        semesterAttendance: Array.isArray(data.semesterAttendance) ? data.semesterAttendance : []
      };
    }
  } catch (err) {
    console.error('Could not read data file, starting fresh:', err.message);
  }
  return { todos: [], lessons: [], links: [], semesterCourses: [], semesterEntries: [], semesterConfig: null, semesterAttendance: [] };
}

class Store {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.db = load();
    if (!Array.isArray(this.db.semesterCourses)) this.db.semesterCourses = [];
    if (!Array.isArray(this.db.semesterEntries)) this.db.semesterEntries = [];
    if (!Array.isArray(this.db.semesterAttendance)) this.db.semesterAttendance = [];
    this.save();
  }

  save() {
    fs.writeFileSync(DATA_FILE, JSON.stringify(this.db, null, 2));
  }

  get(key) {
    return this.db[key];
  }

  insert(key, record) {
    if (!record.id) record.id = uid();
    record.createdAt = record.createdAt || new Date().toISOString();
    record.updatedAt = new Date().toISOString();
    this.db[key].push(record);
    this.save();
    return record;
  }

  patch(key, id, changes) {
    const item = this.db[key].find((r) => r.id === id);
    if (!item) return null;
    Object.assign(item, changes, { updatedAt: new Date().toISOString() });
    this.save();
    return item;
  }

  remove(key, id) {
    const before = this.db[key].length;
    this.db[key] = this.db[key].filter((r) => r.id !== id);
    if (this.db[key].length === before) return false;
    this.save();
    return true;
  }
}

module.exports = new Store();