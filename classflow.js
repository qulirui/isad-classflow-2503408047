/* ===========================================================
   ClassFlow · 《信息系统分析与设计》课堂悬浮条
   功能：名单导入 / 考勤状态标记 / 选课名单.json 生成 · 弹幕 · 练习入口
   依赖：无（原生 JS）；样式见 style.css 末尾 ClassFlow 段
   =========================================================== */
(function(){
  "use strict";

  var STORE_KEY  = "isad_classflow_roster_v1";
  var SESSION_KEY = "isad_classflow_prompted_v1";
  var ROSTER_URL = "../%E9%80%89%E8%AF%BE%E5%90%8D%E5%8D%95.json";
  var REPO_FILE = "选课名单.json";
  var XLSX_LIB = "../vendor/xlsx.full.min.js";
  var DB_NAME = "isad-classflow";
  var GH_API = "https://api.github.com/repos/qulirui/isad-classflow-2503408047";
  var GH_BRANCH = "main";
  var GH_TOKEN_KEY = "isad_classflow_github_token_v1";
  var STATUS = ["正常", "请假", "缺勤", "迟到", "早退", "其他"];
  var STATUS_CODE = {"正常":"normal", "请假":"leave", "缺勤":"absent", "迟到":"late", "早退":"early", "其他":"other"};
  var SEEDS = [
    "欢迎来到《信息系统分析与设计》课堂",
    "ClassFlow 弹幕已开启，请文明发言",
    "有疑问可以课后在课程仓库提 Issue",
    "第 1—9 章实验共用同一项目主线",
    "记得保存学习进度与练习证据"
  ];

  var state = {
    roster: {课程:"信息系统分析与设计", 更新时间:"", 学生:[]},
    modal: null,
    lastFocus: null,
    toastTimer: null,
    danmakuOn: false,
    danmakuTimer: null,
    rosterView: {filter:"全部", keyword:""},
    xlsxPromise: null,
    githubToken: "",
    live: {dmStop:null, qStop:null, lastDm:0, lastQ:0, currentQ:0, dmList:[]},
    lastStats: null
  };

  function cloud(){ return window.ClassFlowCloud || null; }

  /* ---------------- 通用工具 ---------------- */
  function esc(v){
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function byId(id){ return document.getElementById(id); }
  function baseHref(){
    try { return decodeURIComponent(location.pathname).indexOf("html教材") > -1 ? "" : "../html教材/"; }
    catch(e){ return ""; }
  }
  function isHomepage(){
    return /index\.html$/.test(location.pathname) && decodeURIComponentSafe(location.pathname).indexOf("html教材") > -1;
  }
  function decodeURIComponentSafe(s){
    try { return decodeURIComponent(s); } catch(e){ return s; }
  }
  function toast(msg, type){
    var t = byId("cfToast");
    if(!t){
      t = document.createElement("div");
      t.id = "cfToast";
      t.className = "cf-toast";
      t.setAttribute("role", "status");
      t.setAttribute("aria-live", "polite");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "cf-toast show" + (type ? " " + type : "");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function(){ t.className = "cf-toast"; }, 3200);
  }

  /* ---------------- 名单解析 ---------------- */
  function detectDelimiter(line){
    var s = String(line || "");
    var tabs = (s.match(/\t/g) || []).length;
    var commas = (s.match(/,/g) || []).length;
    var cn = (s.match(/，/g) || []).length;
    var semi = (s.match(/;/g) || []).length;
    var best = null, max = 0;
    if(tabs > max){ best = "\t"; max = tabs; }
    if(commas > max){ best = ","; max = commas; }
    if(cn > max){ best = "，"; max = cn; }
    if(semi > max){ best = ";"; max = semi; }
    return best;
  }
  function parseCsvLine(line){
    var out = [], cur = "", quoted = false;
    for(var i = 0; i < line.length; i++){
      var c = line.charAt(i);
      if(c === '"'){
        if(quoted && line.charAt(i + 1) === '"'){ cur += '"'; i++; }
        else quoted = !quoted;
      }else if(c === "," && !quoted){
        out.push(cur.trim()); cur = "";
      }else cur += c;
    }
    out.push(cur.trim());
    return out;
  }
  function splitLine(line, delim){
    if(delim === null) return line.trim().split(/\s{2,}/).map(trim);
    if(delim === ",") return parseCsvLine(line);
    return line.split(delim).map(trim);
  }
  function pick(o, keys){
    for(var i = 0; i < keys.length; i++){
      var v = o[keys[i]];
      if(v !== undefined && v !== null && v !== "") return v;
    }
    return "";
  }
  function normalizeData(data){
    var arr = Array.isArray(data) ? data : ((data && (data.学生 || data.students || data.data)) || []);
    if(!Array.isArray(arr)) return [];
    return arr.map(function(o){
      return {
        序号: pick(o, ["序号", "no", "NO", "index", "order"]),
        学号: pick(o, ["学号", "studentId", "student_id", "sid", "id", "ID"]),
        姓名: pick(o, ["姓名", "name", "Name"]),
        专业: pick(o, ["专业", "major", "Major", "院系"]),
        状态: pick(o, ["状态", "status", "statusText"]),
        备注: pick(o, ["备注", "note", "remark"])
      };
    });
  }
  function parseRosterText(text){
    var t = String(text || "").trim();
    if(!t) return {header:[], rows:[], hasHeader:false};
    if(t.charAt(0) === "[" || t.charAt(0) === "{"){
      var data;
      try { data = JSON.parse(t); }
      catch(e){ throw new Error("JSON 解析失败：" + e.message); }
      var arr = normalizeData(data);
      if(!arr.length) throw new Error("JSON 中没有读到学生记录");
      var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
      return {
        header: keys,
        rows: arr.map(function(s){ return keys.map(function(k){ return s[k] || ""; }); }),
        hasHeader: true,
        json: true
      };
    }
    var lines = t.split(/\r?\n/).filter(function(l){ return l.trim(); });
    var delim = detectDelimiter(lines[0]);
    var matrix = lines.map(function(l){ return splitLine(l, delim); });
    var width = 0;
    matrix.forEach(function(r){ if(r.length > width) width = r.length; });
    if(width > 12) width = 12;
    matrix.forEach(function(r){ while(r.length < width) r.push(""); });
    var hasHeader = matrix[0].some(function(c){
      return /学号|姓名|专业|序号|student|name|major|^id$|^no\.?$/i.test(trim(c));
    });
    var header = hasHeader ? matrix[0].slice(0, width) : [];
    if(!hasHeader){ for(var i = 0; i < width; i++) header.push("第" + (i + 1) + "列"); }
    var rows = hasHeader ? matrix.slice(1) : matrix;
    return {header:header, rows:rows, hasHeader:hasHeader, delimiter:delim};
  }
  function guessMapping(parsed){
    var g = {};
    var patterns = {
      学号: /学号|student\s*id|^id$|^sno$|^no\./i,
      姓名: /姓名|名字|^name$/i,
      专业: /专业|major|院系/i,
      状态: /状态|考勤|status/i,
      备注: /备注|说明|note|remark/i,
      序号: /序号|^no\.?$|编号|index|序/i
    };
    ["学号", "姓名", "专业", "状态", "备注", "序号"].forEach(function(k){
      for(var i = 0; i < parsed.header.length; i++){
        if(g[k] === undefined && patterns[k].test(trim(parsed.header[i]))) g[k] = i;
      }
    });
    if(!parsed.hasHeader){
      if(parsed.header.length >= 4){ g.序号 = 0; g.学号 = 1; g.姓名 = 2; g.专业 = 3; }
      else if(parsed.header.length === 3){ g.学号 = 0; g.姓名 = 1; g.专业 = 2; }
      else if(parsed.header.length === 2){ g.学号 = 0; g.姓名 = 1; }
    }
    return g;
  }

    /* ---------------- A1：名单校验与 A4：统计工具 ---------------- */
  function isValidStudentId(value){
    return /^\d{8,12}$/.test(trim(value));
  }
  function normalizeMajor(value){
    var v = trim(value);
    return v ? v : "未填写";
  }
  function optionLabel(index){
    var n = parseInt(index, 10);
    if(isNaN(n) || n < 0) return "—";
    return n < 26 ? String.fromCharCode(65 + n) : "#" + (n + 1);
  }
  function validateRosterRow(row, mapping, seen, line){
    var errors = [];
    var sid = mapping.学号 !== undefined ? trim(row[mapping.学号]) : "";
    var name = mapping.姓名 !== undefined ? trim(row[mapping.姓名]) : "";
    if(!sid && !name){
      errors.push({line:line, field:"学号/姓名", type:"EMPTY_ROW", message:"第 " + line + " 行学号和姓名均为空，已跳过"});
      return {student:null, errors:errors, skip:true};
    }
    if(mapping.学号 !== undefined){
      if(!sid){
        errors.push({line:line, field:"学号", type:"MISSING_ID", message:"第 " + line + " 行学号为空，已跳过"});
        return {student:null, errors:errors, skip:true};
      }
      if(!isValidStudentId(sid)){
        errors.push({line:line, field:"学号", type:"INVALID_ID", message:"第 " + line + " 行学号“" + sid + "”不是 8–12 位数字，已跳过"});
        return {student:null, errors:errors, skip:true};
      }
      if(seen[sid]){
        errors.push({line:line, field:"学号", type:"DUPLICATE_ID", message:"第 " + line + " 行学号“" + sid + "”重复，已跳过"});
        return {student:null, errors:errors, skip:true};
      }
    }
    var rawMajor = mapping.专业 !== undefined ? trim(row[mapping.专业]) : "";
    if(mapping.专业 !== undefined && !rawMajor){
      errors.push({line:line, field:"专业", type:"MISSING_MAJOR", message:"第 " + line + " 行专业为空，已填写“未填写”"});
    }
    var rawStatus = mapping.状态 !== undefined ? trim(row[mapping.状态]) : "";
    var remark = mapping.备注 !== undefined ? trim(row[mapping.备注]) : "";
    var no = mapping.序号 !== undefined ? trim(row[mapping.序号]) : "";
    if(sid) seen[sid] = true;
    return {
      student:{
        序号: no || "",
        学号: sid || ("—" + line),
        姓名: name || "（未填）",
        专业: normalizeMajor(rawMajor),
        状态: STATUS.indexOf(rawStatus) > -1 ? rawStatus : "正常",
        备注: remark
      },
      errors:errors,
      skip:false
    };
  }
  function validateRosterRows(rows, mapping, existingIds){
    var list = Array.isArray(rows) ? rows : [];
    var seen = {};
    (Array.isArray(existingIds) ? existingIds : []).forEach(function(id){
      var key = trim(id);
      if(key) seen[key] = true;
    });
    var validRows = [];
    var errors = [];
    var skipped = 0;
    list.forEach(function(row, index){
      var line = index + 1;
      var result = validateRosterRow(row, mapping, seen, line);
      result.errors.forEach(function(e){ errors.push(e); });
      if(result.skip) skipped++;
      else validRows.push(result.student);
    });
    return {
      validRows: validRows,
      errors: errors,
      summary: {total:list.length, success:validRows.length, skipped:skipped}
    };
  }
  function errorTypeLabel(type){
    return {
      INVALID_ID:"学号格式非法",
      MISSING_ID:"学号为空",
      DUPLICATE_ID:"学号重复",
      EMPTY_ROW:"空行",
      MISSING_MAJOR:"专业缺失（已规范化）"
    }[type] || "其他问题";
  }
  function renderImportSummary(summary, errors){
    var all = Array.isArray(errors) ? errors : [];
    var counts = {};
    all.forEach(function(e){ counts[e.type] = (counts[e.type] || 0) + 1; });
    var details = Object.keys(counts).map(function(type){
      return errorTypeLabel(type) + " " + counts[type] + " 项";
    }).join(" · ");
    var lines = all.slice(0, 8).map(function(e){
      return '<li>' + esc(e.message || ("第 " + e.line + " 行：" + errorTypeLabel(e.type))) + '</li>';
    }).join("");
    return '<div class="cf-import-summary" role="status">' +
      '<b>成功 ' + (summary ? summary.success : 0) + ' 行 / 跳过 ' + (summary ? summary.skipped : 0) + ' 行</b>' +
      (details ? '<p class="cf-sub">问题统计：' + esc(details) + '</p>' : '<p class="cf-sub">未发现数据质量问题。</p>') +
      (lines ? '<ul class="cf-error-list">' + lines + '</ul>' : '') +
      '</div>';
  }

/* ---------------- 存取与 JSON ---------------- */
  function loadLocal(){
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return data && Array.isArray(data.学生) ? data : null;
    } catch(e){ return null; }
  }
  function saveLocal(){
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state.roster));
      return true;
    } catch(e){
      toast("本机存储不可用，状态可能无法保留", "warn");
      return false;
    }
  }
  function hasRoster(){ return state.roster.学生.length > 0; }
  function rosterJson(){
    return JSON.stringify({
      课程: state.roster.课程 || "信息系统分析与设计",
      更新时间: state.roster.更新时间 || "",
      学生: state.roster.学生.map(function(s){
        return {
          序号: Number(s.序号) || 0,
          学号: String(s.学号 || ""),
          姓名: String(s.姓名 || ""),
          专业: String(s.专业 || ""),
          状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
          备注: String(s.备注 || "")
        };
      })
    }, null, 2);
  }
  function downloadJson(text){
    try {
      var blob = new Blob([text], {type:"application/json;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "选课名单.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch(e){ return false; }
  }
  /* ---- 导出到仓库：绑定目录后可一键写入 ---- */
  function openDb(){
    return new Promise(function(resolve, reject){
      if(!window.indexedDB){ reject(new Error("浏览器不支持目录记忆")); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function(){ req.result.createObjectStore("settings"); };
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ reject(req.error || new Error("数据库打开失败")); };
    });
  }
  function getRepoHandle(){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var req = db.transaction("settings", "readonly").objectStore("settings").get("repoDir");
        req.onsuccess = function(){ resolve(req.result || null); };
        req.onerror = function(){ reject(req.error); };
      });
    }).catch(function(){ return null; });
  }
  function setRepoHandle(handle){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put(handle, "repoDir");
        tx.oncomplete = function(){ resolve(true); };
        tx.onerror = function(){ reject(tx.error); };
      });
    }).catch(function(){ return false; });
  }
  function canWrite(handle){
    if(!handle || !handle.queryPermission) return Promise.resolve(false);
    return handle.queryPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function askWrite(handle){
    if(!handle || !handle.requestPermission) return Promise.resolve(false);
    return handle.requestPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function writeToDir(handle, text){
    return handle.getFileHandle(REPO_FILE, {create:true})
      .then(function(fh){ return fh.createWritable(); })
      .then(function(w){ return w.write(text).then(function(){ return w.close(); }); });
  }
  function updateRepoState(){
    var el = byId("cfRepoState");
    if(!el) return;
    if(!window.showDirectoryPicker){ el.textContent = "本地目录：当前浏览器不支持直接写入，可使用下载方式。"; return; }
    getRepoHandle().then(function(h){
      if(!h){ el.textContent = "本地目录：尚未绑定，点「写入本地目录」时选择 ISAD 仓库根目录。"; return; }
      canWrite(h).then(function(ok){
        el.textContent = ok ? "本地目录：已绑定，可一键写入 " + REPO_FILE + "。" : "本地目录：已绑定，写入时会请求重新授权。";
      });
    });
  }
  function saveToRepo(forcePick){
    var text = rosterJson();
    if(!hasRoster()){ openImport(); return; }
    if(!window.showDirectoryPicker){
      downloadJson(text);
      toast("当前浏览器不支持直接写入目录，已下载 " + REPO_FILE);
      return;
    }
    getRepoHandle().then(function(handle){
      if(forcePick || !handle) return null;
      return canWrite(handle).then(function(ok){
        if(ok) return handle;
        return askWrite(handle).then(function(ok2){ return ok2 ? handle : null; });
      });
    }).then(function(handle){
      if(handle) return handle;
      return window.showDirectoryPicker({id:"isad-repo", mode:"readwrite"}).then(function(picked){
        return setRepoHandle(picked).then(function(){ return picked; });
      });
    }).then(function(handle){
      if(!handle) return;
      return writeToDir(handle, text).then(function(){
        toast("已写入仓库目录：" + REPO_FILE);
        updateRepoState();
      });
    }).catch(function(e){
      if(e && e.name === "AbortError"){ toast("已取消导出", "warn"); return; }
      downloadJson(text);
      toast("直接写入失败，已改为下载 JSON", "warn");
    });
  }
  function loadXlsxLib(){
    if(window.XLSX) return Promise.resolve(window.XLSX);
    if(state.xlsxPromise) return state.xlsxPromise;
    state.xlsxPromise = new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = XLSX_LIB;
      s.onload = function(){ window.XLSX ? resolve(window.XLSX) : reject(new Error("解析库未就绪")); };
      s.onerror = function(){ state.xlsxPromise = null; reject(new Error("解析库加载失败")); };
      document.head.appendChild(s);
    });
    return state.xlsxPromise;
  }
  function loadFromRepo(silent){
    return fetch(ROSTER_URL + "?t=" + Date.now(), {cache:"no-store"})
      .then(function(r){ if(!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function(data){
        var arr = normalizeData(data);
        if(!arr.length) throw new Error("仓库名单为空");
        state.roster.学生 = arr.map(function(s, i){
          return {
            序号: s.序号 || (i + 1),
            学号: trim(s.学号),
            姓名: trim(s.姓名),
            专业: trim(s.专业),
            状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
            备注: trim(s.备注)
          };
        });
        state.roster.更新时间 = (data && data.更新时间) || new Date().toLocaleString("zh-CN");
        saveLocal();
        refreshRosterRows();
        if(!silent) toast("已从仓库载入 " + arr.length + " 人");
        return arr.length;
      })
      .catch(function(e){
        if(!silent) toast("读取仓库名单失败：" + e.message, "warn");
        throw e;
      });
  }

  /* ---------------- 上传到线上仓库（GitHub Contents API） ---------------- */
  function toBase64(str){
    if(window.TextEncoder){
      var bytes = new TextEncoder().encode(str), bin = "";
      for(var i = 0; i < bytes.length; i += 0x8000){
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }
  function ghHeaders(token){
    return {
      "Authorization": "Bearer " + token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    };
  }
  function ghPath(){ return encodeURIComponent(REPO_FILE); }
  function getOnlineSha(token){
    return fetch(GH_API + "/contents/" + ghPath() + "?ref=" + GH_BRANCH, {headers:ghHeaders(token)})
      .then(function(r){
        if(r.status === 200) return r.json().then(function(j){ return j.sha || null; });
        if(r.status === 404) return null;
        if(r.status === 401) throw new Error("令牌无效或已过期");
        if(r.status === 403) throw new Error("没有访问权限或请求过于频繁");
        throw new Error("HTTP " + r.status);
      });
  }
  function putOnline(token, text, sha){
    var payload = {message:"ClassFlow: 更新选课名单", content:toBase64(text), branch:GH_BRANCH};
    if(sha) payload.sha = sha;
    return fetch(GH_API + "/contents/" + ghPath(), {
      method:"PUT", headers:ghHeaders(token), body:JSON.stringify(payload)
    }).then(function(r){
      return r.json().then(function(j){
        var failed = (typeof r.status === "number") ? (r.status >= 400) : !r.ok;
        if(failed) throw new Error(j.message || ("HTTP " + (r.status || "")));
        return j;
      });
    });
  }
  function getToken(){
    if(state.githubToken) return state.githubToken;
    try { return sessionStorage.getItem(GH_TOKEN_KEY) || ""; } catch(e){ return ""; }
  }
  function openUploadModal(){
    var token = getToken();
    var body =
      '<p class="cf-sub">将当前名单直接提交到线上仓库 <code>DSDH-Python/ISAD</code> → <code>' + REPO_FILE + '</code>（<code>' + GH_BRANCH + '</code> 分支）。</p>' +
      '<label class="cf-field"><span>GitHub Personal Access Token</span>' +
        '<input type="password" id="cfToken" autocomplete="off" spellcheck="false" placeholder="ghp_… 或 github_pat_…" value="' + esc(token) + '">' +
      '</label>' +
      '<label class="cf-check"><input type="checkbox" id="cfRememberToken"' + (token ? " checked" : "") + '> 本次会话记住令牌（只存于浏览器会话，不写入本地文件）</label>' +
      '<p class="cf-sub">令牌需对该仓库有 Contents 写权限：经典 token 勾选 <code>repo</code>；fine-grained token 授予该仓库 <code>Contents: write</code>。' +
        '<a href="https://github.com/settings/tokens/new?scopes=repo&description=ISAD%20ClassFlow" target="_blank" rel="noopener noreferrer">创建令牌 →</a></p>' +
      '<p class="cf-sub" id="cfUploadStatus">令牌只用于调用 GitHub API，不会随名单内容上传。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doUpload">上传并提交</button>';
    openModal("上传到线上仓库", body, foot);
  }
  function performUpload(){
    var input = byId("cfToken");
    var token = input ? input.value.trim() : "";
    if(!token){ toast("请输入 GitHub 令牌", "warn"); return; }
    state.githubToken = token;
    try {
      if(byId("cfRememberToken").checked) sessionStorage.setItem(GH_TOKEN_KEY, token);
      else sessionStorage.removeItem(GH_TOKEN_KEY);
    } catch(e){}
    var status = byId("cfUploadStatus");
    status.textContent = "正在检查线上文件…";
    var text = rosterJson();
    getOnlineSha(token).then(function(sha){
      status.textContent = "正在提交到 GitHub…";
      return putOnline(token, text, sha);
    }).then(function(res){
      var url = res.html_url || ("https://github.com/DSDH-Python/ISAD/blob/" + GH_BRANCH + "/" + ghPath());
      status.innerHTML = '✓ 已上传并提交 · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">查看线上文件 →</a>';
      status.className = "cf-sub cf-ok-inline";
      toast("已上传到线上仓库");
    }).catch(function(e){
      var msg = (e && e.message) || "未知错误";
      if(msg.indexOf("fetch") > -1 || msg.indexOf("Failed") > -1) msg = "网络请求失败，请检查网络后重试";
      status.textContent = "上传失败：" + msg;
      status.className = "cf-sub";
      toast("上传失败：" + msg, "warn");
    });
  }

  /* ---------------- 悬浮条 ---------------- */
  function initDock(){
    if(byId("cfDock")) return;
    var dock = document.createElement("aside");
    dock.id = "cfDock";
    dock.className = "cf-dock";
    dock.setAttribute("aria-label", "ClassFlow 课堂工具");
    dock.innerHTML =
      '<div class="cf-tools" id="cfTools" hidden>' +
        '<button type="button" class="cf-tool" data-cf="roster"><span class="cf-ico">名</span><span>名单</span></button>' +
        '<button type="button" class="cf-tool" data-cf="live"><span class="cf-ico">互</span><span>互动</span></button>' +
        '<button type="button" class="cf-tool" data-cf="danmaku" aria-pressed="false"><span class="cf-ico">弹</span><span>弹幕</span></button>' +
        '<button type="button" class="cf-tool" data-cf="practice"><span class="cf-ico">练</span><span>练习</span></button>' +
        '<button type="button" class="cf-tool" data-cf="export" title="上传到线上仓库（GitHub）"><span class="cf-ico">云</span><span>上传</span></button>' +
      '</div>' +
      '<button type="button" class="cf-toggle" id="cfToggle" aria-expanded="false" aria-controls="cfTools" aria-label="展开 ClassFlow 课堂工具">' +
        '<span class="cf-mark">CF</span><span class="cf-name">ClassFlow</span><span class="cf-arrow" aria-hidden="true">›</span>' +
      '</button>';
    document.body.appendChild(dock);

    byId("cfToggle").addEventListener("click", function(){
      var tools = byId("cfTools");
      var open = tools.hidden;
      tools.hidden = !open;
      dock.classList.toggle("open", open);
      this.setAttribute("aria-expanded", String(open));
      this.setAttribute("aria-label", (open ? "收起" : "展开") + " ClassFlow 课堂工具");
      if(open && !hasRoster() && isHomepage()){
        var prompted = false;
        try { prompted = sessionStorage.getItem(SESSION_KEY) === "1"; } catch(e){}
        if(!prompted){
          try { sessionStorage.setItem(SESSION_KEY, "1"); } catch(e){}
          openImport();
        }
      }
    });

    dock.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest(".cf-tool") : null;
      if(!btn) return;
      var action = btn.getAttribute("data-cf");
      if(action === "roster"){ hasRoster() ? openRoster() : openImport(); }
      else if(action === "live") openLiveEntry();
      else if(action === "danmaku") toggleDanmaku(btn);
      else if(action === "practice") openPractice();
      else if(action === "export") openUploadModal();
    });
  }

  /* ---------------- 弹窗 ---------------- */
  function ensureModal(){
    if(state.modal) return state.modal;
    var m = document.createElement("div");
    m.className = "cf-modal";
    m.id = "cfModal";
    m.hidden = true;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "cfModalTitle");
    m.innerHTML =
      '<div class="cf-modal-card">' +
        '<header class="cf-modal-head"><h3 class="cf-modal-title" id="cfModalTitle"></h3>' +
        '<button type="button" class="cf-modal-close" data-cf-modal="close" aria-label="关闭弹窗">×</button></header>' +
        '<div class="cf-modal-body"></div><footer class="cf-modal-foot"></footer>' +
      '</div>';
    document.body.appendChild(m);
    state.modal = m;
    m.addEventListener("click", function(e){
      if(e.target === m) closeModal();
    });
    m.querySelector(".cf-modal-close").addEventListener("click", closeModal);
    document.addEventListener("keydown", function(e){
      if(!state.modal || state.modal.hidden) return;
      if(e.key === "Escape"){ closeModal(); return; }
      if(e.key !== "Tab") return;
      var f = state.modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]');
      if(!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
    });
    return m;
  }
  function wireFoot(){
    var foot = state.modal.querySelector(".cf-modal-foot");
    function handle(e){
      var b = e.target.closest ? e.target.closest("[data-cf-modal]") : null;
      if(!b) return;
      var a = b.getAttribute("data-cf-modal");
      if(a === "close") closeModal();
      else if(a === "liveEnter") enterLive();
      else if(a === "liveSwitch"){ cloud().clearIdentity(); stopLiveSync(); closeModal(); openLiveEntry(); }
      else if(a === "livePublish"){
        var stem = byId("cfQStem"), opts = byId("cfQOpts"), ans = byId("cfQAnswer");
        if(!stem || !stem.value.trim()){ toast("请输入题干", "warn"); return; }
        var list = opts.value.split(/\r?\n/).map(function(x){ return x.trim(); }).filter(Boolean);
        if(list.length < 2){ toast("至少填写两个选项", "warn"); return; }
        cloud().publishQuestion({stem:stem.value, options:list, answer_index:ans.value}).then(function(){
          toast("题目已发布给学生端"); stem.value = ""; opts.value = ""; refreshTeacherList();
        }).catch(function(err){ toast(err.message, "warn"); });
      }
      else if(a === "liveSend") sendLive();
      else if(a === "liveBack") openTeacherPanel(liveIdentity());
      else if(a === "exportStats") exportStatsCsv(state.lastStats);
      else if(a === "demoStats") showDemoStats(0);
      else if(a === "demoNext") showDemoStats((state.demoIndex || 0) + 1);
      else if(a === "demoPrev") showDemoStats((state.demoIndex || 0) - 1);
      else if(a === "save") openUploadModal();
      else if(a === "doUpload") performUpload();
      else if(a === "localSave") saveToRepo();
      else if(a === "download"){ downloadJson(rosterJson()); toast("已下载 选课名单.json"); }
      else if(a === "roster") openRoster();
      else if(a === "import") openImport();
      else if(a === "reload") loadFromRepo(false).catch(function(){});
      else if(a === "rebind") saveToRepo(true);  /* 本地目录备用路径 */
      else if(a === "send"){
        var input = byId("cfDanmakuText");
        if(input && input.value.trim()){ shoot(input.value.trim()); input.value = ""; input.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
      else if(a === "stop"){
        var dockBtn = document.querySelector('#cfDock [data-cf="danmaku"]');
        closeModal();
        toggleDanmaku(dockBtn);
      }
      else if(a === "clear"){
        if(confirm("确定清空本机名单吗？仓库中的 JSON 文件不会被删除。")){
          state.roster.学生 = [];
          state.roster.更新时间 = "";
          saveLocal();
          closeModal();
          toast("名单已清空");
        }
      }
    }
    foot.onclick = handle;
    var mb = state.modal.querySelector(".cf-modal-body");
    if(mb) mb.addEventListener("click", handle);
  }
  function openModal(title, bodyHtml, footHtml){
    var m = ensureModal();
    state.lastFocus = document.activeElement;
    m.querySelector(".cf-modal-title").textContent = title;
    var oldBody = m.querySelector(".cf-modal-body");
    var freshBody = oldBody.cloneNode(false);
    oldBody.parentNode.replaceChild(freshBody, oldBody);
    freshBody.innerHTML = bodyHtml;
    m.querySelector(".cf-modal-foot").innerHTML = footHtml || "";
    m.hidden = false;
    document.body.classList.add("cf-lock");
    wireFoot();
    var f = m.querySelector(".cf-modal-body button, .cf-modal-body input, .cf-modal-body textarea, .cf-modal-body select");
    if(f) f.focus();
    return m;
  }
  function closeModal(){
    if(!state.modal || state.modal.hidden) return;
    state.modal.hidden = true;
    document.body.classList.remove("cf-lock");
    if(state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus();
    state.lastFocus = null;
  }

  /* ---------------- 导入名单 ---------------- */
  function openImport(){
    var body =
      '<p class="cf-sub">支持 Excel 复制粘贴（制表符分隔）、<b>.xls / .xlsx</b> 工作簿、CSV / TSV / TXT / JSON 文件；首行可以是表头。导入后生成 <code>选课名单.json</code>。</p>' +
      '<label class="cf-field"><span>粘贴名单</span><textarea id="cfInput" rows="8" spellcheck="false" placeholder="序号,学号,姓名,专业&#10;1,2503408001,张三,信息资源管理&#10;2,2503408002,李四,图书馆学"></textarea></label>' +
      '<label class="cf-field"><span>或选择文件（.xls / .xlsx / .csv / .tsv / .txt / .json）</span><input type="file" id="cfFile" accept=".xls,.xlsx,.csv,.tsv,.txt,.json,text/csv,application/json,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>' +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<div id="cfPreview" class="cf-preview" hidden></div>';
    var foot =
      '<label class="cf-check"><input type="radio" name="cfMode" value="replace" checked> 替换现有名单</label>' +
      '<label class="cf-check"><input type="radio" name="cfMode" value="append"' + (hasRoster() ? "" : " disabled") + '> 追加到现有名单</label>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" id="cfParse">解析并预览</button>';
    var m = openModal("导入选课名单", body, foot);
    updateRepoState();

    byId("cfFile").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if(!file) return;
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      if(/\.(xls|xlsx)$/.test(name)){
        reader.onload = function(){
          loadXlsxLib().then(function(XLSX){
            var wb = XLSX.read(new Uint8Array(reader.result), {type:"array"});
            var sheet = wb.SheetNames[0];
            if(!sheet) throw new Error("工作簿中没有工作表");
            var csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheet], {blankrows:false});
            byId("cfInput").value = csv;
            toast("已读取工作表“" + sheet + "”，请点击“解析并预览”");
          }).catch(function(err){
            toast("Excel 读取失败：" + err.message + "；可另存为 CSV 后导入", "warn");
          });
        };
        reader.onerror = function(){ toast("文件读取失败", "warn"); };
        reader.readAsArrayBuffer(file);
        return;
      }
      reader.onload = function(){ byId("cfInput").value = String(reader.result || ""); toast("文件已读入，请点击“解析并预览”"); };
      reader.onerror = function(){ toast("文件读取失败", "warn"); };
      reader.readAsText(file, "UTF-8");
    });
    byId("cfParse").addEventListener("click", function(){
      var text = byId("cfInput").value;
      if(!text.trim()){ toast("请先粘贴名单或选择文件", "warn"); return; }
      var parsed;
      try { parsed = parseRosterText(text); }
      catch(err){ toast(err.message, "warn"); return; }
      if(!parsed.rows.length){ toast("没有读到数据行", "warn"); return; }
      renderPreview(parsed);
    });
  }
    function renderPreview(parsed){
    var box = byId("cfPreview");
    if(!box) return;
    var guess = guessMapping(parsed);
    var validation = validateRosterRows(parsed.rows, guess, []);
    var byLine = {};
    validation.errors.forEach(function(e){
      if(!byLine[e.line]) byLine[e.line] = [];
      byLine[e.line].push(e);
    });
    var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
    var selects = parsed.header.map(function(h, i){
      return '<select data-col="' + i + '" aria-label="第' + (i + 1) + '列映射">' +
        '<option value="">不使用</option>' +
        keys.map(function(k){ return '<option value="' + k + '"' + (guess[k] === i ? " selected" : "") + '>' + k + "</option>"; }).join("") +
        "</select>";
    }).join("");
    var head = "<tr><th>数据行</th>" + selects + "</tr><tr><th>行号</th>" + parsed.header.map(function(h){ return "<th>" + esc(h) + "</th>"; }).join("") + "</tr>";
    var body = parsed.rows.slice(0, 8).map(function(row, rowIndex){
      var line = rowIndex + 1;
      var lineErrors = byLine[line] || [];
      var hasBlockingError = lineErrors.some(function(e){ return e.type !== "MISSING_MAJOR"; });
      var cells = row.map(function(c, colIndex){
        var raw = trim(c);
        var cls = "";
        var title = "";
        var display = esc(c);
        var idError = lineErrors.some(function(e){ return e.field === "学号" && (e.type === "INVALID_ID" || e.type === "DUPLICATE_ID" || e.type === "MISSING_ID"); });
        if(guess.学号 === colIndex && idError){
          cls = ' class="cf-cell-invalid"';
          title = ' title="' + esc(errorTypeLabel(lineErrors.filter(function(e){ return e.field === "学号"; })[0].type)) + '"';
        }
        if(guess.专业 === colIndex && !raw){
          cls = ' class="cf-cell-default"';
          title = ' title="专业为空，导入时自动填写未填写"';
          display = "未填写";
        }
        return "<td" + cls + title + ">" + display + "</td>";
      }).join("");
      return '<tr' + (hasBlockingError ? ' class="cf-row-invalid"' : "") + '><td>' + line + "</td>" + cells + "</tr>";
    }).join("");
    box.innerHTML =
      '<div class="cf-preview-head">识别到 ' + parsed.rows.length + " 行 · 请在第一行下拉框确认列对应关系（下方预览前 8 行；行号从数据第 1 行开始）</div>" +
      renderImportSummary(validation.summary, validation.errors) +
      '<div class="cf-table-scroll"><table class="cf-table cf-preview-table"><thead>' + head + "</thead><tbody>" + body + "</tbody></table></div>" +
      '<p class="cf-sub">以上问题按自动列映射预估；点击“确认导入”时将按你最终选择的列映射重新校验。</p>' +
      '<button type="button" class="cf-btn" id="cfConfirm">确认导入</button>';
    box.hidden = false;
    byId("cfConfirm").addEventListener("click", function(){ confirmImport(parsed); });
    box.scrollIntoView({behavior:"smooth", block:"nearest"});
  }
  function confirmImport(parsed){
    var mapping = {};
    var sels = byId("cfPreview").querySelectorAll("select[data-col]");
    Array.prototype.forEach.call(sels, function(s){
      if(s.value) mapping[s.value] = parseInt(s.getAttribute("data-col"), 10);
    });
    if(mapping.学号 === undefined && mapping.姓名 === undefined){
      toast("请至少指定“学号”或“姓名”列", "warn"); return;
    }
    var mode = "replace";
    var checked = document.querySelector('input[name="cfMode"]:checked');
    if(checked) mode = checked.value;
    if(mode === "append" && !hasRoster()) mode = "replace";

    var existing = mode === "append" ? state.roster.学生.slice() : [];
    var existingIds = existing.map(function(s){ return String(s.学号 || ""); });
    var validation = validateRosterRows(parsed.rows, mapping, existingIds);
    if(!validation.validRows.length){
      showImportSuccess(validation.summary, null, validation.errors);
      return;
    }
    validation.validRows.forEach(function(s, i){ s.序号 = i + 1; });
    state.roster.学生 = validation.validRows;
    state.roster.更新时间 = new Date().toLocaleString("zh-CN");
    saveLocal();
    var json = rosterJson();
    downloadJson(json);
    showImportSuccess(validation.summary, json, validation.errors);
  }
  function showImportSuccess(summary, json, errors){
    var m = state.modal;
    var ok = summary && summary.success > 0;
    m.querySelector(".cf-modal-title").textContent = ok ? "导入完成" : "未导入有效数据";
    m.querySelector(".cf-modal-body").innerHTML =
      '<div class="cf-ok"><b>' + (ok ? "✓ 名单校验完成" : "请检查名单数据") + '</b>' +
      renderImportSummary(summary, errors) +
      (ok ? "<p>已生成 <code>选课名单.json</code>，包含序号、学号、姓名、专业（另含状态、备注），并自动下载了一份。</p>" : "<p>没有可导入的有效行，原有名单未被修改。</p>") +
      (ok ? '<p class="cf-sub">点击下方「上传到线上仓库」，用有写权限的 GitHub 令牌即可把 <code>选课名单.json</code> 提交到线上仓库；也可写入本地目录或下载后手动提交。</p>' : "") + "</div>" +
      (ok && json ? '<pre class="cf-json-preview">' + esc(json.slice(0, 1200)) + (json.length > 1200 ? "\n…" : "") + "</pre>" : "");
    m.querySelector(".cf-modal-foot").innerHTML = ok ?
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">重新下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="roster">查看全班名单</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>' :
      '<button type="button" class="cf-btn ghost" data-cf-modal="import">重新导入</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    wireFoot();
  }

/* ---------------- 全班名单与考勤状态 ---------------- */
  function statsHtml(){
    var c = {全部:state.roster.学生.length};
    STATUS.forEach(function(s){ c[s] = 0; });
    state.roster.学生.forEach(function(s){
      var k = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      c[k]++;
    });
    var keys = ["全部"].concat(STATUS);
    return '<div class="cf-stats">' + keys.map(function(k){
      return '<span class="cf-stat">' + k + " <b>" + c[k] + "</b></span>";
    }).join("") + "</div>";
  }
  function rowsHtml(){
    var kw = state.rosterView.keyword.toLowerCase();
    var filter = state.rosterView.filter;
    var rows = [];
    state.roster.学生.forEach(function(s, i){
      if(filter !== "全部" && (STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常") !== filter) return;
      var hay = [s.序号, s.学号, s.姓名, s.专业, s.备注].join(" ").toLowerCase();
      if(kw && hay.indexOf(kw) < 0) return;
      rows.push({i:i, s:s});
    });
    if(!rows.length) return '<tr><td colspan="6" class="cf-empty">没有符合条件的学生</td></tr>';
    return rows.map(function(r){
      var s = r.s, st = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      return "<tr>" +
        "<td>" + esc(s.序号) + "</td>" +
        "<td>" + esc(s.学号) + "</td>" +
        "<td><b>" + esc(s.姓名) + "</b></td>" +
        "<td>" + esc(s.专业) + "</td>" +
        '<td><select class="cf-status cf-s-' + STATUS_CODE[st] + '" data-status="' + r.i + '" aria-label="' + esc(s.姓名) + '的考勤状态">' +
          STATUS.map(function(k){ return '<option value="' + k + '"' + (k === st ? " selected" : "") + ">" + k + "</option>"; }).join("") +
        "</select></td>" +
        '<td><input class="cf-remark" data-remark="' + r.i + '" value="' + esc(s.备注) + '" placeholder="备注" aria-label="' + esc(s.姓名) + '的备注"></td>' +
      "</tr>";
    }).join("");
  }
  function refreshRosterRows(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var body = m.querySelector(".cf-modal-body");
    var tbody = byId("cfRosterRows");
    if(!body || !tbody) return;
    tbody.innerHTML = rowsHtml();
    var stats = byId("cfStats");
    if(stats) stats.innerHTML = statsHtml();
    Array.prototype.forEach.call(body.querySelectorAll(".cf-chip"), function(chip){
      chip.classList.toggle("on", chip.getAttribute("data-filter") === state.rosterView.filter);
    });
  }
  function openRoster(){
    state.rosterView = {filter:"全部", keyword:""};
    var body =
      '<div id="cfStats">' + statsHtml() + "</div>" +
      '<div class="cf-toolbar"><input id="cfSearch" class="cf-search" type="search" placeholder="搜索学号 / 姓名 / 专业" aria-label="搜索名单">' +
      '<div class="cf-chips">' + ["全部"].concat(STATUS).map(function(k){
        return '<button type="button" class="cf-chip' + (k === "全部" ? " on" : "") + '" data-filter="' + k + '">' + k + "</button>";
      }).join("") + "</div></div>" +
      '<div class="cf-table-scroll"><table class="cf-table"><thead><tr>' +
        "<th>序号</th><th>学号</th><th>姓名</th><th>专业</th><th>状态</th><th>备注</th>" +
      "</tr></thead><tbody id=\"cfRosterRows\">" + rowsHtml() + "</tbody></table></div>" +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<p class="cf-sub">状态与备注保存在本机浏览器；上传到线上仓库后全班可见。更新时间：' + esc(state.roster.更新时间 || "—") + "</p>";
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="rebind">换本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="reload">从仓库载入</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="import">重新导入</button>' +
      '<button type="button" class="cf-btn danger" data-cf-modal="clear">清空名单</button>';
    var m = openModal("全班名单 · 考勤标记", body, foot);
    updateRepoState();
    var mb = m.querySelector(".cf-modal-body");
    mb.addEventListener("input", function(e){
      if(e.target.id === "cfSearch"){
        state.rosterView.keyword = e.target.value.trim();
        refreshRosterRows();
      }
      if(e.target.matches && e.target.matches("[data-remark]")){
        var i = parseInt(e.target.getAttribute("data-remark"), 10);
        if(state.roster.学生[i]){
          state.roster.学生[i].备注 = e.target.value;
          state.roster.更新时间 = new Date().toLocaleString("zh-CN");
          saveLocal();
        }
      }
    });
    mb.addEventListener("change", function(e){
      if(!e.target.matches || !e.target.matches("[data-status]")) return;
      var i = parseInt(e.target.getAttribute("data-status"), 10);
      var s = state.roster.学生[i];
      if(!s) return;
      s.状态 = e.target.value;
      s.备注 = s.备注 || "";
      state.roster.更新时间 = new Date().toLocaleString("zh-CN");
      saveLocal();
      e.target.className = "cf-status cf-s-" + (STATUS_CODE[s.状态] || "other");
      refreshRosterRows();
      toast(s.姓名 + " 已标记为“" + s.状态 + "”");
    });
    mb.addEventListener("click", function(e){
      var chip = e.target.closest ? e.target.closest("[data-filter]") : null;
      if(!chip) return;
      state.rosterView.filter = chip.getAttribute("data-filter");
      refreshRosterRows();
    });
  }

  /* ---------------- 云端师生互动 ---------------- */
  function hasCloud(){ return !!cloud(); }
  function liveIdentity(){ return hasCloud() ? cloud().getIdentity() : null; }

  function openLiveEntry(){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    var id = liveIdentity();
    if(id){ openLivePanel(); return; }
    var body =
      '<p class="cf-sub">输入课堂号与昵称即可进入；同一课堂号内学生弹幕与答题实时汇聚到教师端（约 2 秒同步）。</p>' +
      '<label class="cf-field"><span>身份</span><select id="cfLiveRole">' +
        '<option value="student">学生（发弹幕 / 答题）</option>' +
        '<option value="teacher">教师（发布题目 / 管理弹幕）</option>' +
      '</select></label>' +
      '<label class="cf-field"><span>课堂号</span><input id="cfLiveRoom" type="text" maxlength="24" value="' + esc(cloud().config.defaultRoom) + '" placeholder="ISAD"></label>' +
      '<label class="cf-field"><span>昵称 / 姓名</span><input id="cfLiveName" type="text" maxlength="40" placeholder="例如：张三"></label>' +
      '<div id="cfTeacherGate" hidden><label class="cf-field"><span>教师口令</span><input id="cfTeacherCode" type="password" autocomplete="off" placeholder="教师演示口令"></label>' +
      '<p class="cf-sub">教师口令仅用于本机切换演示角色，不写入云端、不作安全鉴权。</p></div>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveEnter">进入课堂</button>';
    openModal("进入课堂互动", body, foot);
    var role = byId("cfLiveRole");
    role.addEventListener("change", function(){ byId("cfTeacherGate").hidden = role.value !== "teacher"; });
  }
  function enterLive(){
    var role = byId("cfLiveRole").value;
    var room = byId("cfLiveRoom").value.trim();
    var name = byId("cfLiveName").value.trim();
    if(!name){ toast("请输入昵称", "warn"); return; }
    if(role === "teacher" && !cloud().checkTeacherCode(byId("cfTeacherCode").value)){
      toast("教师口令不正确", "warn"); return;
    }
    cloud().setIdentity(role, room, name);
    startLiveSync();
    openLivePanel();
    toast("已进入课堂：" + (room || cloud().config.defaultRoom));
  }
  function stopLiveSync(){
    if(state.live.dmStop){ state.live.dmStop(); state.live.dmStop = null; }
    if(state.live.qStop){ state.live.qStop(); state.live.qStop = null; }
  }
  function startLiveSync(){
    stopLiveSync();
    var id = liveIdentity();
    if(!id || !hasCloud()) return;
    state.live.lastDm = 0;
    state.live.lastQ = 0;
    state.live.dmStop = cloud().poll(function(){
      return cloud().fetchDanmaku(state.live.lastDm).then(function(rows){
        if(!rows.length) return;
        rows.forEach(function(r){
          state.live.lastDm = Math.max(state.live.lastDm, r.id);
          if(r.visible !== false && (id.role === "teacher" || r.nickname !== id.nickname)) shoot(r.content);
        });
        if(id.role === "teacher") refreshTeacherList();
        else refreshStudentFeed();
      });
    });
    state.live.qStop = cloud().poll(function(){
      return cloud().fetchQuestions(state.live.lastQ).then(function(rows){
        if(!rows.length) return;
        rows.forEach(function(r){ state.live.lastQ = Math.max(state.live.lastQ, r.id); });
        if(id.role === "student") showIncomingQuestion(rows[rows.length - 1]);
        else refreshTeacherList();
      });
    });
  }
  function refreshTeacherList(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var box = byId("cfLiveDmList");
    if(box){
      cloud().fetchDanmaku(0, 100).then(function(rows){
        box.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.nickname) + "</span>" +
            '<span class="cf-dm-text">' + esc(r.content) + "</span>" +
            (r.visible !== false ? '<button type="button" class="cf-dm-hide" data-hide="' + r.id + '">隐藏</button>' : '<span class="cf-dm-hidden">已隐藏</span>') +
            "</div>";
        }).join("") : '<div class="cf-empty">暂无弹幕</div>';
      }).catch(function(){});
    }
    var qbox = byId("cfLiveQuestionList");
    if(qbox){
      cloud().fetchQuestions(0).then(function(rows){
        qbox.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          var opts = parseOptions(r.options);
          return '<div class="cf-q-row"><b>#' + r.id + " " + esc(r.stem) + "</b>" +
            '<span class="cf-sub">' + opts.map(function(o, i){ return "ABCD"[i] + ". " + esc(o); }).join(" · ") + "</span>" +
            '<button type="button" class="cf-btn ghost" data-stats="' + r.id + '">答题统计</button>' +
            '<button type="button" class="cf-btn ghost" data-withdraw="' + r.id + '">撤回</button></div>';
        }).join("") : '<div class="cf-empty">暂无已发布题目</div>';
      }).catch(function(){});
    }
  }
  function parseOptions(raw){
    if(Array.isArray(raw)) return raw;
    try { var a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch(e){ return []; }
  }
  function openLivePanel(){
    var id = liveIdentity();
    if(!id) return openLiveEntry();
    if(id.role === "teacher") openTeacherPanel(id);
    else openStudentPanel(id);
  }
  function openTeacherPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge teacher">教师端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<h4 class="cf-h4">发布随堂题</h4>' +
      '<label class="cf-field"><span>题干</span><textarea id="cfQStem" rows="2" maxlength="500" placeholder="例如：需求分析阶段的核心产出是什么？"></textarea></label>' +
      '<label class="cf-field"><span>选项（每行一个，A/B/C/D）</span><textarea id="cfQOpts" rows="4" placeholder="需求规格说明书&#10;项目计划&#10;测试报告&#10;用户手册"></textarea></label>' +
      '<label class="cf-field"><span>正确答案</span><select id="cfQAnswer"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布题目</button>' +
      '<div class="cf-demo-box"><p class="cf-sub">云端不可用时，用内置虚拟数据演示统计与导出（全部离线，不连接云端、不写入生产数据）。</p>' +
      '<button type="button" class="cf-btn" data-cf-modal="demoStats">本地演示数据（离线）</button></div>' +
      '<h4 class="cf-h4">弹幕管理</h4><div id="cfLiveDmList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">已发布题目</h4><div id="cfLiveQuestionList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>';
    var foot = '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    openModal("课堂互动 · 教师端", body, foot);
    refreshTeacherList();
    var mb = state.modal.querySelector(".cf-modal-body");
    mb.addEventListener("click", function(e){
      var t = e.target;
      if(t.matches && t.matches("[data-hide]")){
        cloud().hideDanmaku(t.getAttribute("data-hide")).then(function(){ toast("已隐藏该弹幕"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches && t.matches("[data-withdraw]")){
        cloud().withdrawQuestion(t.getAttribute("data-withdraw")).then(function(){ toast("题目已撤回"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches && t.matches("[data-stats]")) showStats(t.getAttribute("data-stats"));
    });
  }
    function fetchQuestionMeta(questionId){
    var id = parseInt(questionId, 10);
    var fallback = {id:id, stem:"", options:[], answer_index:-1};
    if(!cloud()) return Promise.resolve(fallback);
    return cloud().fetchQuestions(0, true).then(function(rows){
      for(var i = 0; i < rows.length; i++){
        if(parseInt(rows[i].id, 10) === id){
          return {
            id:id,
            stem:rows[i].stem || "",
            options:parseOptions(rows[i].options),
            answer_index:parseInt(rows[i].answer_index, 10)
          };
        }
      }
      return fallback;
    });
  }
  function calculateQuestionStats(rows, question){
    var list = Array.isArray(rows) ? rows : [];
    var q = question || {};
    var options = Array.isArray(q.options) && q.options.length ? q.options.slice() : ["A", "B", "C", "D"];
    var counts = options.map(function(){ return 0; });
    var validCount = 0;
    var invalidCount = 0;
    list.forEach(function(r){
      var choice = parseInt(r && r.choice, 10);
      if(!isNaN(choice) && choice >= 0 && choice < counts.length){
        counts[choice]++;
        validCount++;
      }else{
        invalidCount++;
      }
    });
    var percentages = counts.map(function(n){
      return validCount ? Math.round(n * 1000 / validCount) / 10 : 0;
    });
    var answerIndex = parseInt(q.answer_index, 10);
    if(isNaN(answerIndex) || answerIndex < 0 || answerIndex >= counts.length) answerIndex = -1;
    var correctRate = validCount > 0 && answerIndex >= 0
      ? Math.round(counts[answerIndex] * 1000 / validCount) / 10
      : null;
    return {
      questionId: parseInt(q.id, 10),
      stem: q.stem || "",
      options: options,
      counts: counts,
      percentages: percentages,
      validCount: validCount,
      invalidCount: invalidCount,
      answerIndex: answerIndex,
      correctRate: correctRate,
      answers: list
    };
  }
  function csvCell(value){
    var text = String(value == null ? "" : value);
    if(/^[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  function buildStatsCsv(stats){
    if(!stats) return "";
    var lines = [];
    function push(cells){ lines.push(cells.map(csvCell).join(",")); }
    push(["题号", "题干", "选项", "人数", "占比(%)", "是否正确"]);
    stats.options.forEach(function(opt, i){
      push([
        stats.questionId == null ? "" : stats.questionId,
        stats.stem,
        optionLabel(i) + ". " + opt,
        stats.counts[i],
        stats.percentages[i],
        stats.answerIndex === i ? "是" : "否"
      ]);
    });
    push(["有效作答", stats.validCount]);
    push(["无效作答", stats.invalidCount]);
    push(["正确答案", stats.answerIndex >= 0 ? optionLabel(stats.answerIndex) : "未设置"]);
    push(["正确率(%)", stats.correctRate == null ? "—" : stats.correctRate]);
    return "\uFEFF" + lines.join("\r\n");
  }
  function exportStatsCsv(stats){
    if(!stats){ toast("请先查看一道题的答题统计", "warn"); return false; }
    try{
      var text = buildStatsCsv(stats);
      var blob = new Blob([text], {type:"text/csv;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "答题统计-题" + (stats.questionId || 0) + ".csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      toast("已导出答题统计 CSV");
      return true;
    }catch(e){
      toast("CSV 导出失败：" + e.message, "warn");
      return false;
    }
  }
  function renderStatsPanel(stats, subtitle, extraHtml){
    state.lastStats = stats;
    var optionsHtml = stats.options.map(function(opt, i){
      return '<li><b>' + esc(optionLabel(i)) + '. ' + esc(opt) + '</b>：' + stats.counts[i] + ' 人（' + stats.percentages[i] + '%）' +
        (stats.answerIndex === i ? ' <span class="cf-badge teacher">正确答案</span>' : '') + '</li>';
    }).join("");
    var answerHtml = stats.validCount
      ? stats.answers.slice(-20).map(function(r){
          var choice = parseInt(r && r.choice, 10);
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r && r.display_name) + '</span><span class="cf-dm-text">' + esc(optionLabel(choice)) + '</span></div>';
        }).join("")
      : '<div class="cf-empty">暂无作答数据</div>';
    var rateText = stats.correctRate == null ? "—" : stats.correctRate + "%";
    var head = '<p class="cf-sub">' + esc(subtitle) + ' · 有效作答 ' + stats.validCount + ' 份 · 无效答卷 ' + stats.invalidCount + ' 份</p>';
    if(subtitle.indexOf("本地演示") > -1){
      head = '<div class="cf-notice">本地演示数据 · 未连接云端 · 未写入任何生产数据</div>' + head;
    }
    var body = head + (extraHtml || "") +
      '<div class="cf-import-summary"><b>正确率：' + rateText + '</b><p class="cf-sub">正确答案：' + esc(stats.answerIndex >= 0 ? optionLabel(stats.answerIndex) : "未设置") + '</p></div>' +
      '<ul class="cf-error-list">' + optionsHtml + '</ul>' +
      '<h4 class="cf-h4">最近作答</h4><div class="cf-live-list">' + answerHtml + '</div>';
    var foot = '<button type="button" class="cf-btn" data-cf-modal="exportStats">导出 CSV</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="liveBack">返回教师端</button>';
    openModal("答题统计", body, foot);
  }
  function showStats(qid){
    if(!cloud()){ toast("云端互动模块未加载", "warn"); return; }
    Promise.all([
      cloud().fetchAnswers(qid),
      fetchQuestionMeta(qid).catch(function(){ return {id:parseInt(qid, 10), stem:"", options:[], answer_index:-1}; })
    ]).then(function(result){
      var stats = calculateQuestionStats(result[0], result[1]);
      renderStatsPanel(stats, "题目 #" + qid + (stats.stem ? " · " + stats.stem : ""));
    }).catch(function(err){ toast(err.message || "统计加载失败", "warn"); });
  }
  /* 内置离线演示数据：3 题 × 40 份虚拟答卷，与测验数据-3题40人.json 一致 */
  var DEMO_QUIZ = [
    {q:{"id": 101, "stem": "在信息系统开发中，需求分析阶段最主要的产出是？", "options": ["可行性研究报告", "需求规格说明书", "系统测试报告", "用户操作手册"], "answer_index": 1}, answers:[{"choice": 1, "display_name": "虚拟学生01"}, {"choice": 1, "display_name": "虚拟学生02"}, {"choice": 1, "display_name": "虚拟学生03"}, {"choice": 1, "display_name": "虚拟学生04"}, {"choice": 1, "display_name": "虚拟学生05"}, {"choice": 1, "display_name": "虚拟学生06"}, {"choice": 1, "display_name": "虚拟学生07"}, {"choice": 1, "display_name": "虚拟学生08"}, {"choice": 1, "display_name": "虚拟学生09"}, {"choice": 1, "display_name": "虚拟学生10"}, {"choice": 1, "display_name": "虚拟学生11"}, {"choice": 1, "display_name": "虚拟学生12"}, {"choice": 1, "display_name": "虚拟学生13"}, {"choice": 1, "display_name": "虚拟学生14"}, {"choice": 1, "display_name": "虚拟学生15"}, {"choice": 1, "display_name": "虚拟学生16"}, {"choice": 1, "display_name": "虚拟学生17"}, {"choice": 1, "display_name": "虚拟学生18"}, {"choice": 1, "display_name": "虚拟学生19"}, {"choice": 1, "display_name": "虚拟学生20"}, {"choice": 1, "display_name": "虚拟学生21"}, {"choice": 1, "display_name": "虚拟学生22"}, {"choice": 1, "display_name": "虚拟学生23"}, {"choice": 1, "display_name": "虚拟学生24"}, {"choice": 1, "display_name": "虚拟学生25"}, {"choice": 1, "display_name": "虚拟学生26"}, {"choice": 1, "display_name": "虚拟学生27"}, {"choice": 1, "display_name": "虚拟学生28"}, {"choice": 1, "display_name": "虚拟学生29"}, {"choice": 1, "display_name": "虚拟学生30"}, {"choice": 0, "display_name": "虚拟学生31"}, {"choice": 0, "display_name": "虚拟学生32"}, {"choice": 0, "display_name": "虚拟学生33"}, {"choice": 0, "display_name": "虚拟学生34"}, {"choice": 2, "display_name": "虚拟学生35"}, {"choice": 2, "display_name": "虚拟学生36"}, {"choice": 2, "display_name": "虚拟学生37"}, {"choice": 3, "display_name": "虚拟学生38"}, {"choice": 3, "display_name": "虚拟学生39"}, {"choice": 3, "display_name": "虚拟学生40"}]},
    {q:{"id": 102, "stem": "以下哪项属于信息系统安全三要素（CIA）之一？", "options": ["娱乐性", "完整性", "美观性", "经济性"], "answer_index": 1}, answers:[{"choice": 1, "display_name": "虚拟学生01"}, {"choice": 1, "display_name": "虚拟学生02"}, {"choice": 1, "display_name": "虚拟学生03"}, {"choice": 1, "display_name": "虚拟学生04"}, {"choice": 1, "display_name": "虚拟学生05"}, {"choice": 1, "display_name": "虚拟学生06"}, {"choice": 1, "display_name": "虚拟学生07"}, {"choice": 1, "display_name": "虚拟学生08"}, {"choice": 1, "display_name": "虚拟学生09"}, {"choice": 1, "display_name": "虚拟学生10"}, {"choice": 1, "display_name": "虚拟学生11"}, {"choice": 1, "display_name": "虚拟学生12"}, {"choice": 1, "display_name": "虚拟学生13"}, {"choice": 1, "display_name": "虚拟学生14"}, {"choice": 1, "display_name": "虚拟学生15"}, {"choice": 1, "display_name": "虚拟学生16"}, {"choice": 1, "display_name": "虚拟学生17"}, {"choice": 1, "display_name": "虚拟学生18"}, {"choice": 1, "display_name": "虚拟学生19"}, {"choice": 1, "display_name": "虚拟学生20"}, {"choice": 1, "display_name": "虚拟学生21"}, {"choice": 1, "display_name": "虚拟学生22"}, {"choice": 1, "display_name": "虚拟学生23"}, {"choice": 1, "display_name": "虚拟学生24"}, {"choice": 0, "display_name": "虚拟学生25"}, {"choice": 0, "display_name": "虚拟学生26"}, {"choice": 0, "display_name": "虚拟学生27"}, {"choice": 0, "display_name": "虚拟学生28"}, {"choice": 0, "display_name": "虚拟学生29"}, {"choice": 0, "display_name": "虚拟学生30"}, {"choice": 0, "display_name": "虚拟学生31"}, {"choice": 0, "display_name": "虚拟学生32"}, {"choice": 2, "display_name": "虚拟学生33"}, {"choice": 2, "display_name": "虚拟学生34"}, {"choice": 2, "display_name": "虚拟学生35"}, {"choice": 2, "display_name": "虚拟学生36"}, {"choice": 3, "display_name": "虚拟学生37"}, {"choice": 3, "display_name": "虚拟学生38"}, {"choice": 99, "display_name": "虚拟学生39"}, {"choice": 99, "display_name": "虚拟学生40"}]},
    {q:{"id": 103, "stem": "在 UML 用例图中，参与者（Actor）与用例之间的基本关系是？", "options": ["包含关系", "关联关系", "泛化关系", "扩展关系"], "answer_index": 1}, answers:[{"choice": 1, "display_name": "虚拟学生01"}, {"choice": 1, "display_name": "虚拟学生02"}, {"choice": 1, "display_name": "虚拟学生03"}, {"choice": 1, "display_name": "虚拟学生04"}, {"choice": 1, "display_name": "虚拟学生05"}, {"choice": 1, "display_name": "虚拟学生06"}, {"choice": 1, "display_name": "虚拟学生07"}, {"choice": 1, "display_name": "虚拟学生08"}, {"choice": 1, "display_name": "虚拟学生09"}, {"choice": 1, "display_name": "虚拟学生10"}, {"choice": 1, "display_name": "虚拟学生11"}, {"choice": 1, "display_name": "虚拟学生12"}, {"choice": 1, "display_name": "虚拟学生13"}, {"choice": 1, "display_name": "虚拟学生14"}, {"choice": 1, "display_name": "虚拟学生15"}, {"choice": 1, "display_name": "虚拟学生16"}, {"choice": 1, "display_name": "虚拟学生17"}, {"choice": 1, "display_name": "虚拟学生18"}, {"choice": 1, "display_name": "虚拟学生19"}, {"choice": 1, "display_name": "虚拟学生20"}, {"choice": 1, "display_name": "虚拟学生21"}, {"choice": 1, "display_name": "虚拟学生22"}, {"choice": 1, "display_name": "虚拟学生23"}, {"choice": 1, "display_name": "虚拟学生24"}, {"choice": 1, "display_name": "虚拟学生25"}, {"choice": 1, "display_name": "虚拟学生26"}, {"choice": 1, "display_name": "虚拟学生27"}, {"choice": 1, "display_name": "虚拟学生28"}, {"choice": 1, "display_name": "虚拟学生29"}, {"choice": 1, "display_name": "虚拟学生30"}, {"choice": 1, "display_name": "虚拟学生31"}, {"choice": 1, "display_name": "虚拟学生32"}, {"choice": 1, "display_name": "虚拟学生33"}, {"choice": 1, "display_name": "虚拟学生34"}, {"choice": 0, "display_name": "虚拟学生35"}, {"choice": 0, "display_name": "虚拟学生36"}, {"choice": 0, "display_name": "虚拟学生37"}, {"choice": 2, "display_name": "虚拟学生38"}, {"choice": 2, "display_name": "虚拟学生39"}, {"choice": 3, "display_name": "虚拟学生40"}]}
  ];
  function showDemoStats(idx){
    var list = DEMO_QUIZ;
    var i = Math.max(0, Math.min(list.length - 1, parseInt(idx, 10) || 0));
    state.demoIndex = i;
    var item = list[i];
    var stats = calculateQuestionStats(item.answers, item.q);
    var nav = '<div class="cf-demo-nav">' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="demoPrev"' + (i === 0 ? " disabled" : "") + '>上一题</button>' +
      '<span class="cf-sub">第 ' + (i + 1) + ' / ' + list.length + ' 题</span>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="demoNext"' + (i === list.length - 1 ? " disabled" : "") + '>下一题</button></div>';
    renderStatsPanel(stats, "题目 #" + item.q.id + " · " + item.q.stem + "（本地演示数据）", nav);
  }
function openStudentPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge">学生端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<label class="cf-field"><span>发送弹幕到教师端</span><input id="cfLiveDmText" type="text" maxlength="200" placeholder="输入弹幕，回车发送"></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveSend">发送弹幕</button>' +
      '<h4 class="cf-h4">班级弹幕（所有人共享）</h4><div id="cfLiveDmFeed" class="cf-live-list"><div class="cf-empty">暂无弹幕</div></div>' +
      '<h4 class="cf-h4">当前题目</h4><div id="cfLiveQuestion" class="cf-q-card"><div class="cf-empty">等待教师发布题目…</div></div>' +
      '<p class="cf-sub">弹幕与题目每 2 秒自动同步；无需刷新页面。</p>';
    openModal("课堂互动 · 学生端", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
    refreshStudentFeed();
    var f = byId("cfLiveDmText");
    f.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); sendLive(); } });
  }
  function refreshStudentFeed(){
    var box = byId("cfLiveDmFeed");
    if(!box || !cloud()) return;
    cloud().fetchDanmaku(0, 100).then(function(rows){
      var visible = (rows || []).filter(function(r){ return r.visible !== false; });
      box.innerHTML = visible.length ? visible.slice().reverse().map(function(r){
        return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.nickname) + "</span>" +
          '<span class="cf-dm-text">' + esc(r.content) + "</span></div>";
      }).join("") : '<div class="cf-empty">暂无弹幕</div>';
    }).catch(function(){});
  }
  function sendLive(){
    var f = byId("cfLiveDmText");
    if(!f || !f.value.trim()){ toast("请输入弹幕内容", "warn"); return; }
    var text = f.value.trim();
    cloud().sendDanmaku(text).then(function(){
      f.value = ""; shoot(text); f.focus(); refreshStudentFeed();
    }).catch(function(err){ toast(err.message, "warn"); });
  }
  function lockAnsweredOptions(box, choice){
    Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x, i){
      x.disabled = true;
      if(i === choice) x.classList.add("picked");
    });
    var hint = byId("cfAnswerHint");
    if(hint) hint.textContent = "你已提交过本题答案（" + "ABCD"[choice] + "），不能重复作答";
  }
  function showIncomingQuestion(q){
    var box = byId("cfLiveQuestion");
    if(!box) return;
    if(state.live.currentQ === q.id) return;
    state.live.currentQ = q.id;
    var opts = parseOptions(q.options);
    box.innerHTML = '<div class="cf-q-stem">#' + q.id + " " + esc(q.stem) + "</div>" +
      opts.map(function(o, i){
        return '<button type="button" class="cf-q-opt" data-answer="' + q.id + ":" + i + '">' + "ABCD"[i] + ". " + esc(o) + "</button>";
      }).join("") + '<div class="cf-q-hint" id="cfAnswerHint"></div>';
    var mb = state.modal && state.modal.querySelector(".cf-modal-body");
    if(!mb) return;
    /* 刷新页面后若已作答过本题，直接锁定选项 */
    var me = cloud().getIdentity && cloud().getIdentity();
    if(me && cloud().fetchAnswers){
      cloud().fetchAnswers(q.id).then(function(rows){
        var mine = (rows || []).filter(function(r){ return r.display_name === me.nickname; })[0];
        if(mine) lockAnsweredOptions(box, parseInt(mine.choice, 10));
      }).catch(function(){});
    }
    mb.onclick = function(e){
      var b = e.target.closest ? e.target.closest("[data-answer]") : null;
      if(!b) return;
      if(b.disabled || box.querySelector(".cf-q-opt[disabled]")){
        toast("你已提交过本题答案，不能重复作答", "warn"); return;
      }
      var parts = b.getAttribute("data-answer").split(":");
      cloud().submitAnswer(parts[0], parts[1]).then(function(){
        toast("已提交答案 " + "ABCD"[parseInt(parts[1], 10)]);
        Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x){ x.classList.remove("picked"); });
        b.classList.add("picked");
        lockAnsweredOptions(box, parseInt(parts[1], 10));
      }).catch(function(err){ toast(err.message, "warn"); });
    };
  }

  /* ---------------- 弹幕 ---------------- */
  function shoot(text){
    var layer = byId("cfDanmaku");
    if(!layer || layer.hidden || !text) return;
    var item = document.createElement("span");
    item.className = "cf-danmaku-item";
    item.textContent = text;
    item.style.top = (6 + Math.random() * 76) + "%";
    item.style.animationDuration = (10 + Math.random() * 5) + "s";
    layer.appendChild(item);
    item.addEventListener("animationend", function(){ item.remove(); });
  }
  function toggleDanmaku(btn){
    state.danmakuOn = !state.danmakuOn;
    var layer = byId("cfDanmaku");
    if(!layer){
      layer = document.createElement("div");
      layer.id = "cfDanmaku";
      layer.className = "cf-danmaku";
      layer.hidden = true;
      layer.setAttribute("aria-hidden", "true");
      document.body.appendChild(layer);
    }
    layer.hidden = !state.danmakuOn;
    if(btn){
      btn.classList.toggle("on", state.danmakuOn);
      btn.setAttribute("aria-pressed", String(state.danmakuOn));
    }
    if(state.danmakuOn){
      shoot("ClassFlow 弹幕已开启");
      state.danmakuTimer = setInterval(function(){
        shoot(SEEDS[Math.floor(Math.random() * SEEDS.length)]);
      }, 2800);
      openDanmakuInput();
    }else{
      clearInterval(state.danmakuTimer);
      state.danmakuTimer = null;
      layer.innerHTML = "";
      toast("弹幕已关闭");
    }
  }
  function openDanmakuInput(){
    var body =
      '<p class="cf-sub">弹幕仅在本机显示，不上传、不共享。输入内容后点击发送。</p>' +
      '<label class="cf-field"><span>弹幕内容</span><input id="cfDanmakuText" type="text" maxlength="60" placeholder="例如：这道题我选 B，对吗？"></label>';
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="send">发送弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="stop">关闭弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭面板</button>';
    openModal("课堂弹幕", body, foot);
    var f = byId("cfDanmakuText");
    f.addEventListener("keydown", function(e){
      if(e.key === "Enter"){
        e.preventDefault();
        if(f.value.trim()){ shoot(f.value.trim()); f.value = ""; f.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
    });
  }

  /* ---------------- 练习入口 ---------------- */
  function openPractice(){
    var titles = [
      "信息系统与智能体概述", "规划与可行性", "需求分析", "总体设计与架构",
      "知识库与提示词", "记忆与多模态", "工作流与多智能体", "低代码与 AI 编程", "实施测试与项目管理"
    ];
    var cards = titles.map(function(t, i){
      var n = i + 1 < 10 ? "0" + (i + 1) : String(i + 1);
      return '<a class="cf-practice-card" href="' + baseHref() + 'ch' + n + '.html"><b>第 ' + n + " 章</b>" + esc(t) + "</a>";
    }).join("");
    var body =
      '<p class="cf-sub">九章练习与实验入口均来自教材现有页面，点击即可打开。</p>' +
      '<div class="cf-practice-grid">' + cards +
        '<a class="cf-practice-card" href="' + baseHref() + 'lab-redesign.html"><b>实验体系</b>抗 AI 代做四机制</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + 'project-packs.html"><b>场景项目包</b>三套贯穿式项目</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + '课程实验环境.html"><b>实验环境</b>平台与工具说明</a>' +
      "</div>";
    openModal("练习入口", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener("DOMContentLoaded", function(){
    var local = loadLocal();
    if(local) state.roster = local;
    else loadFromRepo(true).catch(function(){});
    initDock();
    if(cloud() && cloud().getIdentity()){
      cloud().ready().then(startLiveSync).catch(function(){});
    }
  });

  /* 供自动化检查使用 */
  window.ClassFlow = {
    parseText: parseRosterText,
    guessMapping: guessMapping,
    rosterJson: rosterJson,
    getRoster: function(){ return state.roster; },
    validateRosterRows: validateRosterRows,
    normalizeMajor: normalizeMajor,
    calculateQuestionStats: calculateQuestionStats,
    buildStatsCsv: buildStatsCsv,
    showDemoStats: showDemoStats,
    getDemoQuiz: function(){ return DEMO_QUIZ; },
    getDemoData: function(){ var it = DEMO_QUIZ[0]; return {question:it.q, answers:it.answers}; }
  };
})();
