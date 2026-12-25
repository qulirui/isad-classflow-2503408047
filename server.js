'use strict';
/* ===========================================================
   ClassFlow 局域网共享服务
   - 零依赖：仅使用 Node.js 内置模块，无需 npm install
   - 一个进程做两件事：
       1) 静态托管整个教材站点（浏览器从本服务打开，天然同源，无跨域问题）
       2) 提供共享 REST API：题目 / 答卷 / 弹幕，数据持久化到 data/classflow-db.json
   - 教师机运行本服务，所有电脑访问同一个地址，作答即可汇总统计
   启动：node server.js   停止：Ctrl+C
   =========================================================== */

var http = require('http');
var fs = require('fs');
var path = require('path');
var os = require('os');

var PORT = parseInt(process.env.PORT || '8080', 10);
var HOST = '0.0.0.0';
var ROOT = __dirname;                                  // 静态站根目录 = server.js 所在目录的上层需用户自行放置
var STATIC_ROOT = path.resolve(ROOT, '..');            // 默认站点在 server.js 的上一级（即仓库根目录）
if (process.env.CF_STATIC_ROOT) STATIC_ROOT = path.resolve(process.env.CF_STATIC_ROOT);
var DATA_DIR = path.join(ROOT, 'data');
var DB_PATH = path.join(DATA_DIR, 'classflow-db.json');

/* ---------------- 数据层 ---------------- */
function emptyDb() {
  return {
    seq: { danmaku: 0, questions: 0, answers: 0 },
    danmaku: [], questions: [], answers: [],
    updated_at: null
  };
}
function loadDb() {
  try {
    if (!fs.existsSync(DB_PATH)) return emptyDb();
    var d = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    if (!d || !Array.isArray(d.danmaku) || !Array.isArray(d.questions) || !Array.isArray(d.answers)) return emptyDb();
    if (!d.seq) d.seq = { danmaku: 0, questions: 0, answers: 0 };
    return d;
  } catch (e) { return emptyDb(); }
}
function saveDb(db) {
  db.updated_at = new Date().toISOString();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  var tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_PATH);
}
function nextId(db, table) { db.seq[table] = (db.seq[table] || 0) + 1; return db.seq[table]; }
function now() { return new Date().toISOString(); }
function clean(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 500); }

/* ---------------- HTTP 工具 ---------------- */
var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, x-cf-role',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};
function sendJson(res, code, obj) {
  var body = JSON.stringify(obj);
  var h = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' };
  Object.keys(CORS).forEach(function(k){ h[k] = CORS[k]; });
  res.writeHead(code, h);
  res.end(body);
}
function readBody(req) {
  return new Promise(function(resolve, reject) {
    var data = '';
    req.on('data', function(c) { data += c; if (data.length > 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); } });
    req.on('end', function() {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}
function parseUrl(req) {
  var u = new URL(req.url, 'http://localhost');
  return { path: decodeURIComponent(u.pathname), query: u.searchParams };
}

/* ---------------- 静态文件 ---------------- */
var MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel', '.woff': 'font/woff', '.woff2': 'font/woff2'
};
function serveStatic(res, pathname) {
  var rel = pathname === '/' ? '/index.html' : pathname;
  var filePath = path.resolve(STATIC_ROOT, '.' + rel);
  if (filePath.indexOf(STATIC_ROOT) !== 0) { res.writeHead(403); return res.end('Forbidden'); }
  function output(fp) {
    var ext = path.extname(fp).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(fp).pipe(res);
  }
  fs.stat(filePath, function(err, st) {
    if (!err && st.isFile()) return output(filePath);
    var idx = path.join(filePath, 'index.html');
    if (fs.existsSync(idx) && fs.statSync(idx).isFile()) return output(idx);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found: ' + pathname);
  });
}

/* ---------------- API ---------------- */
async function handleApi(req, res, pathname, query) {
  var method = req.method;
  var role = String(req.headers['x-cf-role'] || query.get('role') || '');
  var isTeacher = role === 'teacher';

  if (pathname === '/api/health') return sendJson(res, 200, { ok: true, mode: 'lan', time: now() });
  if (pathname === '/api/state' && method === 'GET') return sendJson(res, 200, loadDb());

  /* 弹幕 */
  if (pathname === '/api/danmaku' && method === 'GET') {
    var since = parseInt(query.get('since'), 10) || 0;
    var limit = Math.min(parseInt(query.get('limit'), 10) || 50, 100);
    var db = loadDb();
    var rows = db.danmaku.filter(function(r){ return r.id > since; }).sort(function(a,b){ return a.id - b.id; }).slice(0, limit);
    return sendJson(res, 200, rows);
  }
  if (pathname === '/api/danmaku' && method === 'POST') {
    var b = await readBody(req);
    var content = clean(b.content, 200);
    if (!content) return sendJson(res, 400, { error: '弹幕内容不能为空' });
    var db = loadDb();
    var row = { id: nextId(db, 'danmaku'), content: content, nickname: clean(b.nickname, 40) || '同学', visible: true, created_at: now() };
    db.danmaku.push(row); saveDb(db);
    return sendJson(res, 200, [row]);
  }
  var dmHide = pathname.match(/^\/api\/danmaku\/(\d+)\/hide$/);
  if (dmHide && method === 'POST') {
    if (!isTeacher) return sendJson(res, 403, { error: '仅教师可隐藏弹幕' });
    var id = parseInt(dmHide[1], 10);
    var db = loadDb(); var out = [];
    db.danmaku.forEach(function(r){ if (r.id === id) { r.visible = false; out.push(r); } });
    saveDb(db); return sendJson(res, 200, out);
  }

  /* 题目 */
  if (pathname === '/api/questions' && method === 'GET') {
    var since = parseInt(query.get('since'), 10) || 0;
    var withAnswer = query.get('withAnswer') === '1';
    if (withAnswer && !isTeacher) return sendJson(res, 403, { error: '仅教师可读取题目答案' });
    var db = loadDb();
    var rows = db.questions.filter(function(r){ return r.published !== false && r.id > since; })
      .sort(function(a,b){ return a.id - b.id; }).slice(0, 100).map(function(r){
        var o = { id: r.id, room: r.room, stem: r.stem, options: r.options, published: r.published, created_at: r.created_at };
        if (withAnswer) o.answer_index = r.answer_index;
        return o;
      });
    return sendJson(res, 200, rows);
  }
  if (pathname === '/api/questions' && method === 'POST') {
    if (!isTeacher) return sendJson(res, 403, { error: '仅教师可发布题目' });
    var b = await readBody(req);
    var stem = clean(b.stem, 500);
    if (!stem) return sendJson(res, 400, { error: '题干不能为空' });
    var options = Array.isArray(b.options) ? b.options.map(function(o){ return clean(o, 120); }).filter(Boolean) : [];
    if (options.length < 2) return sendJson(res, 400, { error: '至少填写两个选项' });
    var db = loadDb();
    var ai = parseInt(b.answer_index, 10);
    var row = { id: nextId(db, 'questions'), room: clean(b.room, 40) || 'ISAD', stem: stem, options: JSON.stringify(options), answer_index: ai >= 0 ? ai : 0, explanation: clean(b.explanation, 500), published: true, created_at: now(), updated_at: now() };
    db.questions.push(row); saveDb(db);
    return sendJson(res, 200, [row]);
  }
  var qWithdraw = pathname.match(/^\/api\/questions\/(\d+)\/withdraw$/);
  if (qWithdraw && method === 'POST') {
    if (!isTeacher) return sendJson(res, 403, { error: '仅教师可撤回题目' });
    var id = parseInt(qWithdraw[1], 10);
    var db = loadDb(); var out = [];
    db.questions.forEach(function(r){ if (r.id === id) { r.published = false; r.updated_at = now(); out.push(r); } });
    saveDb(db); return sendJson(res, 200, out);
  }

  /* 答卷（所有人共享，教师据此统计） */
  if (pathname === '/api/answers' && method === 'GET') {
    var qid = parseInt(query.get('questionId'), 10);
    var db = loadDb();
    var rows = db.answers;
    if (qid) rows = rows.filter(function(r){ return r.question_id === qid; });
    rows = rows.slice().sort(function(a,b){ return a.id - b.id; }).slice(0, 2000);
    return sendJson(res, 200, rows);
  }
  if (pathname === '/api/answers' && method === 'POST') {
    var b = await readBody(req);
    var qid = parseInt(b.questionId, 10), choice = parseInt(b.choice, 10);
    if (!qid || isNaN(choice) || choice < 0) return sendJson(res, 400, { error: '作答无效' });
    var db = loadDb();
    var room = clean(b.room, 40) || 'ISAD';
    var name = clean(b.display_name, 40) || '同学';
    /* 每人每题只能提交一次：以 课堂号+昵称+题号 作为唯一键 */
    var dup = db.answers.filter(function(r){ return r.question_id === qid && r.room === room && r.display_name === name; })[0];
    if (dup) return sendJson(res, 409, { error: '你已提交过本题答案，不能重复提交', duplicate: true, existing: dup });
    var row = { id: nextId(db, 'answers'), question_id: qid, room: room, display_name: name, choice: choice, created_at: now() };
    db.answers.push(row); saveDb(db);
    return sendJson(res, 200, [row]);
  }

  /* 教师清空数据（演示复位） */
  if (pathname === '/api/reset' && method === 'POST') {
    if (!isTeacher) return sendJson(res, 403, { error: '仅教师可清空数据' });
    saveDb(emptyDb()); return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

/* ---------------- 主入口 ---------------- */
var server = http.createServer(async function(req, res) {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  var pathname, query;
  try { var u = parseUrl(req); pathname = u.path; query = u.query; }
  catch (e) { return sendJson(res, 400, { error: 'URL 解析失败' }); }
  if (pathname.indexOf('/api/') === 0) {
    try { return await handleApi(req, res, pathname, query); }
    catch (e) { return sendJson(res, 500, { error: e.message || '服务器错误' }); }
  }
  return serveStatic(res, pathname);
});

function lanIps() {
  var out = [];
  var ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(function(name){
    (ifs[name] || []).forEach(function(i){ if (i.family === 'IPv4' && !i.internal) out.push(i.address); });
  });
  return out;
}
server.listen(PORT, HOST, function() {
  console.log('==============================================');
  console.log(' ClassFlow 局域网共享服务已启动');
  console.log('==============================================');
  console.log(' 本机访问:   http://localhost:' + PORT + '/');
  lanIps().forEach(function(ip){ console.log(' 局域网访问: http://' + ip + ':' + PORT + '/   <-- 发给大家'); });
  console.log(' 静态目录:   ' + STATIC_ROOT);
  console.log(' 数据文件:   ' + DB_PATH);
  console.log(' 停止服务:   按 Ctrl+C');
  console.log('==============================================');
});
