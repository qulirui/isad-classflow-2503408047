# CHANGELOG

本文件记录 ClassFlow 期末项目的源码、文档和测试变更。所有时间以实际 Git 提交时间为准，本文不虚构提交哈希。

## [Unreleased] - 2026-12-11

### 已生成但待本人提交到个人仓库

- 新增 `01-规划与可行性.md`
  - 原因：完成阶段一规划与可行性分析。
  - 内容：6 个痛点、3 个目标、MoSCoW、四维可行性、6 项风险和里程碑。
  - 核验：与 `classflow.js` 源码逐项比对，痛点均有函数证据。

- 新增 `02-需求分析.md`
  - 原因：把选题转化为可验证需求。
  - 内容：13 个用例、6 条用户故事、14 条功能需求、10 条非功能需求和追踪矩阵。
  - 核验：Must 级需求 11 条全部进入追踪矩阵。

- 新增 `03-总体设计.md`
  - 原因：明确系统架构和技术路线。
  - 内容：五部分架构、信任边界、五大子系统、三个“为什么”、云端与 GitHub 接口清单。
  - 核验：8 个现有云端方法与源码签名一致。

- 新增 `04-详细设计.md`
  - 原因：细化到可编码粒度。
  - 内容：ER 图、新增表 DDL、课堂数据文件规范、两套时序、线框、状态图和安全方案。
  - 核验：区分本期实现与仅设计内容，避免文档与代码不一致。

- 新增 `05-实施成果/`
  - 原因：提交可运行成果与变更证据。
  - 内容：改造后源码、补丁、自动化测试、测试输出、样例数据和实施说明。

- 新增 `06-测试报告.md`
  - 原因：证明改动有效且未引入回归。
  - 内容：14 条测试用例、执行结果、3 个缺陷和 7 项回归检查。

- 新增 `07-部署交付.md`
  - 原因：让成果可交付、可回滚、可维护。
  - 内容：运行流程、GitHub 数据留存、sharecode 要求、回滚、监控、工时和现场演示记录模板。

- 新增 `08-AI交互过程证明.md` 与 `08-AI交互过程证明/AI交互原始摘录.md`
  - 原因：如实声明 AI 辅助并保留关键交互证据。
  - 内容：工具模型、原始提问、回复要点、人机分工、采纳/修改/弃用理由和核验记录。

### 源码变更

- 修改 `classflow.js`
  - 原因：实现 A1 名单健壮性和 A4 答题统计增强。
  - 主要改动：
    - `state` 新增 `lastStats`；
    - 新增 `isValidStudentId()`、`normalizeMajor()`、`optionLabel()`；
    - 新增 `validateRosterRow()`、`validateRosterRows()`、`renderImportSummary()`；
    - 重写 `renderPreview()`，显示数据行号、错误高亮和问题汇总；
    - 重写 `confirmImport()`，统一使用校验结果并保留原有 JSON 字段；
    - 修改 `showImportSuccess()`，显示“成功 N 行/跳过 M 行”；
    - 新增 `fetchQuestionMeta()`、`calculateQuestionStats()`、`csvCell()`、`buildStatsCsv()`、`exportStatsCsv()`；
    - 重写 `showStats()`，显示选项人数、占比、正确率和无作答空状态；
    - `window.ClassFlow` 暴露纯函数用于自动化测试；
    - `wireFoot()` 新增 `exportStats` 分支。

- 修改 `classflow-cloud.js`
  - 原因：让教师统计能读取正确答案，同时保持学生端默认隔离。
  - 主要改动：
    - `fetchQuestions(sinceId, includeAnswer)` 新增可选第二参数；
    - 仅当 `includeAnswer === true` 且本地角色为教师时，查询字段加入 `answer_index`；
    - 旧调用 `fetchQuestions(sinceId)` 行为保持不变。

- 修改 `style.css`
  - 原因：为新增校验与统计界面提供可见反馈。
  - 主要改动：新增 `.cf-import-summary`、`.cf-error-list`、`.cf-row-invalid`、`.cf-cell-invalid`、`.cf-cell-default`、`.cf-stats-table` 及移动端按钮尺寸样式。

- 修改 `classflow.js` 第 15 行（本人此前已在 GitHub 网页完成）
  - 原值：`https://api.github.com/repos/DSDH-Python/ISAD`
  - 现值：`https://api.github.com/repos/qulirui/isad-classflow-2503408047`
  - 原因：将名单上传目标改到个人仓库。
  - 注意：个人仓库如未改名，需保持一致，否则 API 返回 404。

### 验证命令与结果

| 命令 | 预期 | 实际结果 |
| --- | --- | --- |
| `node --check classflow.js` | 退出码 0、无错误输出 | 通过 |
| `node --check classflow-cloud.js` | 退出码 0、无错误输出 | 通过 |
| `node 05-实施成果/tests/classflow.test.js` | 14 条全部通过 | `14 passed, 0 failed` |
| `git apply --check classflow-A1-A4.patch` | 补丁可应用 | 通过 |

完整输出见：

```text
05-实施成果/tests/test-output.txt
```

### 过程化课堂数据留存

- 文件路径：`选课名单.json`
- 格式：UTF-8 JSON
- 字段：课程、更新时间、学生数组；学生对象包含序号、学号、姓名、专业、状态、备注
- 提交频率：教师确认导入名单或更新考勤后手动上传
- 冲突处理：先获取线上文件 SHA，再带 SHA 提交更新
- 隐私处理：仓库只放虚拟名单；正式使用前需授权或脱敏
- 本期边界：弹幕、题目、答卷不自动入仓，避免在生产环境未完成设计前写入数据

### 建议 Git 提交

本人把成果放入个人仓库后，建议至少使用以下语义化提交：

```text
feat(classflow): 增加学号格式与重复校验
feat(classflow): 增强答题统计并支持CSV导出
docs: 补充期末上机D1至D8交付文档
test: 添加A1与A4自动化测试脚本
```
