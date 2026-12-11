/* ClassFlow A1/A4 自动化测试脚本：不访问云端，不写入生产数据。 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const sourcePath = path.join(__dirname, "..", "classflow.js");
const source = fs.readFileSync(sourcePath, "utf8");

const collection = {};
function memoryStorage() {
  return {
    getItem(key) { return Object.prototype.hasOwnProperty.call(collection, key) ? collection[key] : null; },
    setItem(key, value) { collection[key] = String(value); },
    removeItem(key) { delete collection[key]; }
  };
}

const sandbox = {
  window: null,
  document: {
    addEventListener() {},
    createElement() { return { style: {}, setAttribute() {}, click() {} }; },
    querySelector() { return null; },
    body: { appendChild() {}, removeChild() {}, classList: { add() {}, remove() {} } },
    activeElement: null
  },
  location: { pathname: "/html教材/index.html" },
  localStorage: memoryStorage(),
  sessionStorage: memoryStorage(),
  navigator: {},
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  Date,
  JSON,
  Math,
  Promise,
  URL: { createObjectURL() { return "blob:test"; }, revokeObjectURL() {} },
  Blob: function Blob() {},
  confirm() { return false; },
  alert() {},
  console: { log() {}, warn() {}, error() {} }
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "classflow.js" });

const api = sandbox.ClassFlow;
if (!api || typeof api.validateRosterRows !== "function") {
  process.stderr.write("致命错误：ClassFlow 测试接口未导出\n");
  process.exit(1);
}

const results = [];
let failed = 0;
function record(id, name, condition, detail) {
  const ok = Boolean(condition);
  if (!ok) failed++;
  results.push(`${ok ? "PASS" : "FAIL"} ${id} ${name}${detail ? " | " + detail : ""}`);
}
function hasType(errors, type) {
  return Array.isArray(errors) && errors.some((e) => e.type === type);
}

const mapping = { 序号: 0, 学号: 1, 姓名: 2, 专业: 3 };
const validOnly = api.validateRosterRows([
  ["1", "2503408001", "虚拟学生甲", "信息资源管理"],
  ["2", "2503408002", "虚拟学生乙", "图书馆学"],
  ["3", "2503408003", "虚拟学生丙", "档案学"]
], mapping, []);
record("TC-01", "合法名单完整导入", validOnly.summary.success === 3 && validOnly.summary.skipped === 0 && validOnly.validRows[0].学号 === "2503408001", JSON.stringify(validOnly.summary));
const mixedRows = [
  ["1", "2503408001", "虚拟学生甲", "信息资源管理"],
  ["2", "2503408002", "虚拟学生乙", ""],
  ["3", "2503408", "虚拟学生丙", "图书馆学"],
  ["4", "2503408001", "虚拟学生丁", "档案学"],
  ["", "", "", ""]
];
const validation = api.validateRosterRows(mixedRows, mapping, []);
record("TC-02", "非法学号被跳过且保留行号", hasType(validation.errors, "INVALID_ID"), validation.errors.find((e) => e.type === "INVALID_ID")?.message || "");
record("TC-03", "重复学号被检测", hasType(validation.errors, "DUPLICATE_ID"), validation.errors.find((e) => e.type === "DUPLICATE_ID")?.message || "");
record("TC-04", "追加导入检测已有学号", hasType(api.validateRosterRows([["", "2503408001", "虚拟学生戊", "档案学"]], mapping, ["2503408001"]).errors, "DUPLICATE_ID"), "已有名单学号集合已参与去重");
record("TC-05", "专业缺失归一化为未填写", validation.validRows[1] && validation.validRows[1].专业 === "未填写" && hasType(validation.errors, "MISSING_MAJOR"), validation.validRows[1]?.专业 || "");
record("TC-06", "导入汇总成功与跳过数量正确", validation.summary.success === 2 && validation.summary.skipped === 3, JSON.stringify(validation.summary));
record("TC-07", "8位与12位学号边界合法", api.validateRosterRows([["", "25034080", "甲", "A"], ["", "250340800123", "乙", "B"]], mapping, []).summary.success === 2, "8位、12位均通过");
record("TC-08", "7位与13位学号边界非法", api.validateRosterRows([["", "2503408", "甲", "A"], ["", "2503408001234", "乙", "B"]], mapping, []).summary.skipped === 2, "7位、13位均跳过");

const question = {
  id: 101,
  stem: "信息系统的核心功能是什么？",
  options: ["数据采集", "数据处理", "随机删除", "用户管理"],
  answer_index: 1
};
const answers = [
  { choice: 1, display_name: "虚拟学生甲" },
  { choice: 1, display_name: "虚拟学生乙" },
  { choice: 0, display_name: "虚拟学生丙" },
  { choice: 99, display_name: "异常答卷" },
  { choice: null, display_name: "字段缺失" }
];
const stats = api.calculateQuestionStats(answers, question);
record("TC-09", "选项人数与占比正确", stats.counts.join(",") === "1,2,0,0" && stats.percentages.join(",") === "33.3,66.7,0,0", JSON.stringify({ counts: stats.counts, percentages: stats.percentages }));
record("TC-10", "正确率与无效答卷统计正确", stats.correctRate === 66.7 && stats.invalidCount === 2, JSON.stringify({ correctRate: stats.correctRate, invalidCount: stats.invalidCount }));
const emptyStats = api.calculateQuestionStats([], question);
record("TC-11", "空作答返回空状态而不抛异常", emptyStats.validCount === 0 && emptyStats.correctRate === null, "correctRate=null");

const csvQuestion = Object.assign({}, question, { stem: "=cmd|'/c calc'!A1" });
const csv = api.buildStatsCsv(api.calculateQuestionStats(answers, csvQuestion));
record("TC-12", "CSV字段与公式注入防护正确", csv.startsWith("\uFEFF") && csv.includes("正确率(%)") && csv.includes('"\'=cmd') && csv.includes("66.7") && csv.includes("题号"), "BOM、表头、转义、正确率均存在");

const parsed = api.parseText("序号,学号,姓名,专业\n1,2503408001,虚拟学生甲,信息资源管理\n2,2503408002,虚拟学生乙,图书馆学\n");
record("TC-13", "原有CSV解析功能保持可用", parsed.rows.length === 2 && parsed.header.length === 4, `识别 ${parsed.rows.length} 行、${parsed.header.length} 列`);

const roster = api.getRoster();
roster.学生 = [{序号:1, 学号:"2503408001", 姓名:"虚拟学生甲", 专业:"档案学", 状态:"正常", 备注:""}];
roster.更新时间 = "2026-01-01 00:00:00";
const rosterObject = JSON.parse(api.rosterJson());
const fields = Object.keys(rosterObject.学生[0]).join(",");
record("TC-14", "名单JSON字段口径保持兼容", fields === "序号,学号,姓名,专业,状态,备注", fields);

results.forEach((line) => process.stdout.write(line + "\n"));
process.stdout.write(`SUMMARY total=${results.length} passed=${results.length - failed} failed=${failed}\n`);
process.exit(failed ? 1 : 0);
