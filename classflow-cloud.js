/* ===========================================================
   ClassFlow Cloud · 师生双向互动数据层（本地演示模式）
   说明：原原型使用 WorkBuddy 云数据库，考试/演示环境可能无法连接。
        本版本改用浏览器 localStorage 作为本地数据源，接口与原云端版完全一致，
        classflow.js 无需任何改动即可运行。
        所有数据仅存于本机浏览器，不连接云端、不写入任何生产数据。
   身份：课堂号 + 昵称；教师需口令，仅用于 UI 角色区分。
   同步：保留 2 秒轮询调度（同一浏览器多标签页通过 storage 事件/轮询共享）。
   =========================================================== */
(function(){
  "use strict";

  var CFG = {
    mode: "local",
    defaultRoom: "ISAD",
    pollMs: 2000,
    teacherCode: "isad-teacher-2026",
    storageKey: "isad_classflow_local_db_v1"
  };

  var ID_KEY = "isad_classflow_live_identity_v1";
  var state = { identity: null };

  /* ---------------- 本地存储数据层 ---------------- */
  function emptyDb(){ return { danmaku: [], questions: [], answers: [], seq: { danmaku: 0, questions: 0, answers: 0 } }; }
  function loadDb(){
    try {
      var raw = localStorage.getItem(CFG.storageKey);
      var db = raw ? JSON.parse(raw) : null;
      if(!db || !db.danmaku || !db.questions || !db.answers) return emptyDb();
      if(!db.seq) db.seq = { danmaku:0, questions:0, answers:0 };
      return db;
    } catch(e){ return emptyDb(); }
  }
  function saveDb(db){
    try { localStorage.setItem(CFG.storageKey, JSON.stringify(db)); } catch(e){}
  }
  function nextId(db, table){
    db.seq[table] = (db.seq[table] || 0) + 1;
    return db.seq[table];
  }
  function now(){ return new Date().toISOString(); }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function roomOf(){ return (state.identity && state.identity.room) || CFG.defaultRoom; }

  function loadIdentity(){
    try {
      var raw = localStorage.getItem(ID_KEY);
      var obj = raw ? JSON.parse(raw) : null;
      return obj && obj.role && obj.nickname ? obj : null;
    } catch(e){ return null; }
  }
  function setIdentity(role, room, nickname){
    state.identity = { role: role, room: trim(room) || CFG.defaultRoom, nickname: trim(nickname) || "同学" };
    try { localStorage.setItem(ID_KEY, JSON.stringify(state.identity)); } catch(e){}
    return state.identity;
  }
  function clearIdentity(){
    state.identity = null;
    try { localStorage.removeItem(ID_KEY); } catch(e){}
  }
  function checkTeacherCode(code){ return trim(code) === CFG.teacherCode; }

  /* ---------------- 弹幕 ---------------- */
  function sendDanmaku(text){
    var id = state.identity;
    if(!id) return Promise.reject(new Error("请先进入课堂"));
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    var db = loadDb();
    var row = { id: nextId(db, "danmaku"), room: id.room, content: content, nickname: id.nickname, visible: true, created_at: now() };
    db.danmaku.push(row);
    saveDb(db);
    return Promise.resolve([row]);
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    var db = loadDb();
    var rows = db.danmaku.filter(function(r){ return r.room === roomOf() && r.id > n; })
      .sort(function(a,b){ return a.id - b.id; })
      .slice(0, Math.min(parseInt(limit, 10) || 50, 100));
    return Promise.resolve(rows.slice());
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    var db = loadDb(), out = [];
    db.danmaku.forEach(function(r){ if(r.id === parseInt(id, 10)){ r.visible = false; out.push(r); } });
    saveDb(db);
    return Promise.resolve(out);
  }

  /* ---------------- 题目 ---------------- */
  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    var stem = trim(q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    var db = loadDb();
    var row = {
      id: nextId(db, "questions"),
      room: roomOf(),
      stem: stem,
      options: JSON.stringify((q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean)),
      answer_index: parseInt(q.answer_index, 10) >= 0 ? parseInt(q.answer_index, 10) : 0,
      explanation: trim(q.explanation || "").slice(0, 500),
      published: true,
      created_at: now(),
      updated_at: now()
    };
    db.questions.push(row);
    saveDb(db);
    return Promise.resolve([row]);
  }
  function fetchQuestions(sinceId, includeAnswer){
    var n = parseInt(sinceId, 10) || 0;
    if(includeAnswer === true && (!state.identity || state.identity.role !== "teacher")){
      return Promise.reject(new Error("仅教师可读取题目答案"));
    }
    var db = loadDb();
    var rows = db.questions.filter(function(r){ return r.room === roomOf() && r.published === true && r.id > n; })
      .sort(function(a,b){ return a.id - b.id; })
      .slice(0, 100)
      .map(function(r){
        var o = { id:r.id, room:r.room, stem:r.stem, options:r.options, published:r.published, created_at:r.created_at };
        if(includeAnswer === true) o.answer_index = r.answer_index;
        return o;
      });
    return Promise.resolve(rows);
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    var db = loadDb(), out = [];
    db.questions.forEach(function(r){
      if(r.id === parseInt(id, 10)){ r.published = false; r.updated_at = now(); out.push(r); }
    });
    saveDb(db);
    return Promise.resolve(out);
  }

  /* ---------------- 答卷 ---------------- */
  function submitAnswer(questionId, choice){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var qid = parseInt(questionId, 10);
    var idx = parseInt(choice, 10);
    if(!qid || idx < 0) return Promise.reject(new Error("作答无效"));
    var db = loadDb();
    var row = { id: nextId(db, "answers"), question_id: qid, room: roomOf(), display_name: state.identity.nickname, choice: idx, created_at: now() };
    db.answers.push(row);
    saveDb(db);
    return Promise.resolve([row]);
  }
  function fetchAnswers(questionId){
    var db = loadDb();
    var rows = db.answers.filter(function(r){ return r.room === roomOf() && r.question_id === parseInt(questionId, 10); })
      .sort(function(a,b){ return a.id - b.id; })
      .slice(0, 500);
    return Promise.resolve(rows.slice());
  }

  /* ---------------- 轮询调度 ---------------- */
  function poll(task, ms){
    var timer = null, stopped = false;
    function run(){
      if(stopped) return;
      Promise.resolve().then(task).catch(function(){});
    }
    run();
    timer = setInterval(run, ms || CFG.pollMs);
    return function(){ stopped = true; clearInterval(timer); };
  }

  /* ---------------- 本地数据管理（供演示/清空） ---------------- */
  function resetLocalData(){
    try { localStorage.removeItem(CFG.storageKey); } catch(e){}
    return true;
  }
  function getLocalData(){ return loadDb(); }

  state.identity = loadIdentity();

  window.ClassFlowCloud = {
    config: CFG,
    ready: function(){ return Promise.resolve(true); },
    getIdentity: function(){ return state.identity; },
    setIdentity: setIdentity,
    clearIdentity: clearIdentity,
    checkTeacherCode: checkTeacherCode,
    sendDanmaku: sendDanmaku,
    fetchDanmaku: fetchDanmaku,
    hideDanmaku: hideDanmaku,
    publishQuestion: publishQuestion,
    fetchQuestions: fetchQuestions,
    withdrawQuestion: withdrawQuestion,
    submitAnswer: submitAnswer,
    fetchAnswers: fetchAnswers,
    poll: poll,
    resetLocalData: resetLocalData,
    getLocalData: getLocalData
  };
})();
