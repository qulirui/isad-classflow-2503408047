/* ===========================================================
   ClassFlow Cloud · 师生双向互动数据层（局域网共享版）
   说明：本页面与数据都由局域网服务器（server.js）提供，同源访问。
        所有题目 / 答卷 / 弹幕都读写服务器共享数据库，
        因此所有电脑看到的是同一份数据，教师端可汇总全部作答。
        对外接口与云端版 / 本地演示版完全一致，classflow.js 无需改动。
   身份：课堂号 + 昵称存浏览器本地；教师需口令，仅用于 UI 角色区分。
   安全边界：教师写操作带 x-cf-role 头，服务端校验；口令为教学演示级，非生产鉴权。
   =========================================================== */
(function(){
  "use strict";

  var CFG = {
    mode: "lan",
    defaultRoom: "ISAD",
    pollMs: 2000,
    teacherCode: "isad-teacher-2026"
  };

  var ID_KEY = "isad_classflow_live_identity_v1";
  var state = { identity: null };

  function trim(v){ return String(v == null ? "" : v).trim(); }
  function now(){ return new Date().toISOString(); }

  /* ---------------- 统一请求 ---------------- */
  function api(path, opts){
    opts = opts || {};
    var headers = { "Content-Type": "application/json" };
    if(state.identity && state.identity.role === "teacher") headers["x-cf-role"] = "teacher";
    var init = { method: opts.method || "GET", headers: headers };
    if(opts.body) init.body = JSON.stringify(opts.body);
    var base = ""; // 同源：页面与 API 同一台服务器
    return fetch(base + path, init).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if(!r.ok) throw new Error(j.error || ("请求失败 " + r.status));
        return j;
      });
    }).catch(function(e){
      if(e && e.message) throw e;
      throw new Error("无法连接局域网服务器，请确认服务器已启动且地址正确");
    });
  }

  /* ---------------- 身份 ---------------- */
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
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    return api("/api/danmaku", { method:"POST", body:{ content:content, nickname:state.identity.nickname, room:state.identity.room } });
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    return api("/api/danmaku?since=" + n + "&limit=" + (parseInt(limit, 10) || 50));
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    return api("/api/danmaku/" + parseInt(id, 10) + "/hide", { method:"POST" });
  }

  /* ---------------- 题目 ---------------- */
  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    var stem = trim(q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    var options = (q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean);
    if(options.length < 2) return Promise.reject(new Error("至少填写两个选项"));
    return api("/api/questions", { method:"POST", body:{
      stem:stem, options:options, answer_index:q.answer_index, explanation:q.explanation, room:state.identity.room
    }});
  }
  function fetchQuestions(sinceId, includeAnswer){
    var n = parseInt(sinceId, 10) || 0;
    var withAnswer = includeAnswer === true ? "&withAnswer=1" : "";
    return api("/api/questions?since=" + n + withAnswer);
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    return api("/api/questions/" + parseInt(id, 10) + "/withdraw", { method:"POST" });
  }

  /* ---------------- 答卷 ---------------- */
  function submitAnswer(questionId, choice){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var qid = parseInt(questionId, 10), idx = parseInt(choice, 10);
    if(!qid || idx < 0) return Promise.reject(new Error("作答无效"));
    return api("/api/answers", { method:"POST", body:{
      questionId:qid, choice:idx, display_name:state.identity.nickname, room:state.identity.room
    }});
  }
  function fetchAnswers(questionId){
    var qid = parseInt(questionId, 10) || 0;
    return api("/api/answers?questionId=" + qid);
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

  /* ---------------- 兼容旧接口 ---------------- */
  function resetLocalData(){ clearIdentity(); return true; }
  function getLocalData(){ return { mode:"lan", note:"数据存于局域网服务器" }; }

  state.identity = loadIdentity();

  window.ClassFlowCloud = {
    config: CFG,
    ready: function(){ return api("/api/health").then(function(){ return true; }); },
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
