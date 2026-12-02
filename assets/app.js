/* 批改统计小助手 · 新版工作台交互层
   严守：
   1. 100% 本地运行，不接外部接口，不上传任何学生材料
   2. 计分规则完全复用 assets/logic.js (window.XiaoZhuShou)，不修改计分逻辑
   3. 只批选择、判断客观题，不认涂卡；识别/导入结果默认「草稿」，须老师核对原件后才计入正式分
   4. 不限制学生人数
*/
(function () {
  "use strict";

  var STORAGE_KEY = "maoer_grader_v2_state";
  var PRIMARY_SUBJECTS = ["语文", "数学", "英语", "科学", "道德与法治"];
  var EXTRA_SUBJECTS = ["体育", "音乐", "美术", "物理", "化学", "生物", "历史", "地理"];
  var KP_PRESETS = {
    "语文": ["拼音", "字词", "成语", "古诗", "病句", "标点", "阅读理解"],
    "数学": ["口算", "竖式计算", "分数小数", "应用题", "图形几何", "单位换算", "找规律"],
    "英语": ["单词拼写", "词义辨析", "语法时态", "情景交际", "阅读理解"],
    "科学": ["实验现象", "生活常识", "动植物", "物质变化"],
    "道德与法治": ["生活规范", "安全常识", "法治基础", "品德修养"]
  };

  var logic = window.XiaoZhuShou;

  function todayStr() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  function uid(prefix) {
    return (prefix || "id") + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function maskStudentName(name) {
    var s = String(name || "").trim();
    if (s.length <= 1) return s;
    if (s.length === 2) return s[0] + "*";
    return s[0] + "*".repeat(s.length - 2) + s[s.length - 1];
  }

  function createEmptyQuiz(subject) {
    return {
      title: todayStr() + " " + subject + "小测",
      type: "小测",
      keyText: "",
      perQuestion: "1",
      customPoints: "",
      knowledgePoints: {},
      entries: []
    };
  }

  function createDefaultState() {
    return {
      subjects: PRIMARY_SUBJECTS.slice(),
      currentSubject: "语文",
      roster: [],
      bySubject: {
        "语文": {
          quiz: createEmptyQuiz("语文"),
          exams: []
        }
      }
    };
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.subjects) || !parsed.subjects.length) {
        return createDefaultState();
      }
      if (!parsed.bySubject) parsed.bySubject = {};
      if (!parsed.roster) parsed.roster = [];
      return parsed;
    } catch (e) {
      return createDefaultState();
    }
  }

  var state = loadState();
  var photoObjectUrls = {}; // 仅存当前会话内存中的本地预览 URL，不入库不上传

  var ui = {
    activeTab: "grade",       // grade | gradebook | class
    gradeStep: state.roster.length ? 2 : 1, // 1录名单 | 2传答案 | 3批传试卷 | 4逐个批改 | 5出批改卷
    activeEntryId: null,
    activeQIdx: 0,
    photoZoomed: false,
    showPointsAcc: false,
    showKpAcc: false,
    showKeypadAcc: false,
    keyEditIdx: -1,
    keyPhotoUrl: "",
    ocrBusy: false,
    ocrStatus: "",
    lastOcrRaw: "",
    allVerifiedDone: false,
    resultSubTab: "papers",   // papers(带批改痕迹的试卷) | overview(高频错题与讲评) | export(家长话术与归档)
    studentSearch: "",
    studentFilter: "all",     // all | verified | draft | wrong | fail
    expandedStudentKey: null,
    gbCompareMode: "prev",    // prev | first
    gbShowDirectAdd: false,
    gbDirectTitle: "",
    gbDirectFull: "100",
    gbDirectPass: "60",
    gbDirectText: "",
    classSearch: "",
    showBatchRoster: false,
    showUsageGuide: false
  };

  function ensureSubject(subj) {
    if (!state.bySubject[subj]) {
      state.bySubject[subj] = {
        quiz: createEmptyQuiz(subj),
        exams: []
      };
    }
    return state.bySubject[subj];
  }

  function curSubjData() {
    return ensureSubject(state.currentSubject);
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast("本地存储空间不足，建议先在「班级」里导出备份");
    }
  }

  // Toast 轻量提示（彻底替代 alert）
  var toastTimer = null;
  function showToast(msg) {
    var el = document.getElementById("toastRoot");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add("hidden");
    }, 2400);
  }

  function copyText(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast(successMsg || "已复制，去微信粘贴即可");
      }).catch(function () {
        fallbackCopy(text, successMsg);
      });
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast(successMsg || "已复制，去微信粘贴即可");
    } catch (e) {
      showToast("复制失败，请手动选中复制");
    }
    document.body.removeChild(ta);
  }

  function downloadBlob(filename, content, mime) {
    var blob = content instanceof Blob ? content : new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  // 底部抽屉 / 弹层控制
  function openModal(html, onBind) {
    var root = document.getElementById("modalRoot");
    var sheet = document.getElementById("modalSheet");
    sheet.innerHTML = html;
    root.classList.remove("hidden");
    root.onclick = function (e) {
      if (e.target === root) closeModal();
    };
    if (onBind) onBind(sheet);
  }

  function closeModal() {
    var root = document.getElementById("modalRoot");
    root.classList.add("hidden");
    document.getElementById("modalSheet").innerHTML = "";
  }

  // 解析标准答案（复用 logic.js）
  function getParsedKey(quiz) {
    var key = logic.parseAnswerKey(quiz.keyText || "");
    var preview = logic.previewKey(quiz.keyText || "", quiz.perQuestion || "1", quiz.customPoints || "");
    return { key: key, preview: preview };
  }

  // 把某个学生的 answers 数组拼成给 logic.js 识别的带题号行
  function entryToStudentLine(entry, questions) {
    var pairs = [];
    questions.forEach(function (q, idx) {
      var val = (entry.answers && entry.answers[idx]) ? String(entry.answers[idx]).trim() : "";
      if (val) pairs.push(q.n + "." + val);
    });
    if (!pairs.length) return null;
    return entry.name + " " + pairs.join(" ");
  }

  function entryHasContent(entry) {
    if (!entry) return false;
    if (entry.verified) return true;
    if (photoObjectUrls[entry.id]) return true;
    return Array.isArray(entry.answers) && entry.answers.some(function (a) { return String(a || "").trim() !== ""; });
  }

  // 计算当前测验的批改结果（核心计分完全调用 logic.gradeAll）
  function computeQuizEvaluation(quiz, onlyVerified) {
    var parsed = getParsedKey(quiz);
    if (!parsed.preview.ok || !parsed.key.questions.length) {
      return { ok: false, error: parsed.preview.error || "请先设置标准答案" };
    }
    var questions = parsed.key.questions;
    var points = [];
    var totalPoints = parsed.preview.total;
    // 从 previewKey 推导各题分值（若无自定义则均匀分配）
    var custom = String(quiz.customPoints || "").trim();
    if (custom) {
      var parts = custom.split(/[,，\s]+/).filter(Boolean).map(Number);
      points = parts.length === 1 ? questions.map(function () { return parts[0]; }) : parts;
    } else {
      var each = Number(quiz.perQuestion || 1);
      points = questions.map(function () { return each; });
    }

    var targetEntries = onlyVerified
      ? quiz.entries.filter(function (e) { return e.verified; })
      : quiz.entries.filter(entryHasContent);

    if (!targetEntries.length) {
      return {
        ok: true,
        empty: true,
        questionCount: questions.length,
        totalPoints: totalPoints,
        points: points,
        classSize: 0,
        averageEarned: 0,
        students: [],
        common: []
      };
    }

    // 区分有作答与全空白学生，有作答的统一交给 XiaoZhuShou.gradeAll 计分
    var lines = [];
    var lineEntryMap = [];
    var blankEntries = [];

    targetEntries.forEach(function (entry) {
      var line = entryToStudentLine(entry, questions);
      if (line) {
        lines.push(line);
        lineEntryMap.push(entry);
      } else {
        blankEntries.push(entry);
      }
    });

    var studentsOut = [];
    if (lines.length) {
      var res = logic.gradeAll(quiz.keyText, lines.join("\n"), {
        perQuestion: quiz.perQuestion || "1",
        customPoints: quiz.customPoints || ""
      });
      if (!res.ok) return { ok: false, error: res.error };
      res.students.forEach(function (st, idx) {
        var entry = lineEntryMap[idx];
        studentsOut.push({
          entryId: entry.id,
          name: entry.name,
          verified: !!entry.verified,
          earned: st.earned,
          total: st.total,
          correctCount: st.correctCount,
          wrongs: st.wrongs
        });
      });
    }

    blankEntries.forEach(function (entry) {
      var allWrongs = questions.map(function (q) {
        return { n: q.n, correct: q.value, got: "未作答" };
      });
      studentsOut.push({
        entryId: entry.id,
        name: entry.name,
        verified: !!entry.verified,
        earned: 0,
        total: totalPoints,
        correctCount: 0,
        wrongs: allWrongs
      });
    });

    // 汇总全班错题统计与平均分
    var wrongBuckets = {};
    questions.forEach(function (q) { wrongBuckets[q.n] = {}; });
    var earnedSum = 0;
    studentsOut.forEach(function (st) {
      earnedSum += st.earned;
      st.wrongs.forEach(function (w) {
        wrongBuckets[w.n][w.got] = (wrongBuckets[w.n][w.got] || 0) + 1;
      });
    });

    var common = [];
    questions.forEach(function (q) {
      var bucket = wrongBuckets[q.n];
      var labels = Object.keys(bucket);
      if (!labels.length) return;
      var wrongCount = labels.reduce(function (s, l) { return s + bucket[l]; }, 0);
      var maxCount = Math.max.apply(null, labels.map(function (l) { return bucket[l]; }));
      var top = labels.filter(function (l) { return bucket[l] === maxCount; })
        .map(function (l) { return { label: l, count: bucket[l] }; })
        .sort(function (a, b) { return a.label < b.label ? -1 : 1; });
      common.push({
        n: q.n,
        correct: q.value,
        wrongCount: wrongCount,
        correctCount: studentsOut.length - wrongCount,
        classSize: studentsOut.length,
        top: top,
        kp: (quiz.knowledgePoints && quiz.knowledgePoints[q.n]) || ""
      });
    });
    common.sort(function (a, b) { return b.wrongCount - a.wrongCount || a.n - b.n; });

    // 按得分排次（并列同名次，同 logic.js 规则）
    var sorted = studentsOut.slice().sort(function (a, b) { return b.earned - a.earned; });
    var rank = 1;
    sorted.forEach(function (st, idx) {
      if (idx > 0 && st.earned < sorted[idx - 1].earned - 1e-9) rank = idx + 1;
      st.rank = rank;
    });

    return {
      ok: true,
      empty: false,
      questionCount: questions.length,
      totalPoints: totalPoints,
      points: points,
      classSize: sorted.length,
      averageEarned: sorted.length ? earnedSum / sorted.length : 0,
      highEarned: sorted.length ? sorted[0].earned : 0,
      lowEarned: sorted.length ? sorted[sorted.length - 1].earned : 0,
      students: sorted,
      common: common
    };
  }

  function findRosterCode(name) {
    var item = state.roster.find(function (r) { return r.name === name; });
    return item ? item.code : "";
  }

  function ensureRosterNames(names) {
    var existing = {};
    state.roster.forEach(function (r) { existing[r.name] = true; });
    var added = 0;
    names.forEach(function (raw) {
      var n = String(raw || "").trim();
      if (!n || existing[n]) return;
      existing[n] = true;
      var num = state.roster.length + 1;
      state.roster.push({
        id: uid("stu"),
        code: String(num).padStart(2, "0"),
        name: n
      });
      added++;
    });
    return added;
  }

  function formatWrongDetail(w) {
    if (w.got === "未作答") return "第" + w.n + "题 未作答（正确答案 " + w.correct + "）";
    return "第" + w.n + "题 选了 " + w.got + "（正确答案 " + w.correct + "）";
  }

  // ==================== 渲染入口 ====================
  function render() {
    document.getElementById("currentSubjectLabel").textContent = state.currentSubject;
    document.querySelectorAll(".nav-btn").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === ui.activeTab);
    });

    var main = document.getElementById("mainContent");
    if (ui.activeTab === "grade") {
      renderGradeTab(main);
    } else if (ui.activeTab === "gradebook") {
      renderGradebookTab(main);
    } else {
      renderClassTab(main);
    }
  }

  function extractNamesFromOcrOrText(raw) {
    var skipWords = { "姓名": 1, "名字": 1, "学号": 1, "序号": 1, "编号": 1, "班级": 1, "性别": 1, "男": 1, "女": 1, "学生": 1, "花名册": 1, "名单": 1, "备注": 1 };
    var out = [];
    String(raw || "").split(/[\r\n,，、;；\t]+/).forEach(function (part) {
      var s = part.trim()
        .replace(/^\d+[\.、．\)\s]*/, "")
        .replace(/[\d\s]+$/g, "")
        .trim();
      if (!s || s.length > 12 || skipWords[s]) return;
      if (/^[\u4e00-\u9fff·]{2,6}$/.test(s) || /^[A-Za-z][A-Za-z .·]{1,15}$/.test(s)) {
        out.push(s);
      }
    });
    return out;
  }

  // ==================== TAB 1: 批改（5 步真实教学流程） ====================
  function renderGradeTab(container) {
    var quiz = curSubjData().quiz;
    var parsed = getParsedKey(quiz);
    var keyReady = parsed.preview.ok;
    var hasRoster = state.roster.length > 0;
    var hasPapers = quiz.entries.some(entryHasContent);
    var verifiedCount = quiz.entries.filter(function (e) { return e.verified; }).length;

    var steps = [
      { n: 1, label: "录名单", done: hasRoster },
      { n: 2, label: "传答案", done: keyReady },
      { n: 3, label: "批传卷", done: hasPapers },
      { n: 4, label: "逐个批", done: verifiedCount > 0 },
      { n: 5, label: "出批改卷", done: false }
    ];

    var html = '<div class="stepper">' + steps.map(function (st) {
      var cls = "step-pill" + (ui.gradeStep === st.n ? " active" : (st.done ? " done" : ""));
      return '<button class="' + cls + '" data-step="' + st.n + '" type="button">' +
        '<span class="step-num">' + st.n + '</span><span>' + st.label + '</span>' +
      '</button>';
    }).join("") + '</div>';

    if (ui.gradeStep === 1) {
      html += renderGradeStepRoster();
    } else if (ui.gradeStep === 2) {
      html += renderGradeStep1(quiz, parsed);
    } else if (ui.gradeStep === 3) {
      html += renderGradeStepBatchUpload(quiz, parsed);
    } else if (ui.gradeStep === 4) {
      html += renderGradeStep2(quiz, parsed);
    } else {
      html += renderGradeStep3(quiz, parsed);
    }

    container.innerHTML = html;
    bindGradeEvents(container, quiz, parsed);
  }

  function renderGradeStepRoster() {
    return (
      '<section class="card">' +
        '<div class="card-header">' +
          '<div><h2 class="card-title">录入全班学生名单（' + state.roster.length + ' 人）</h2><p class="card-sub">一学期只录一次，不限人数；支持拍照识别花名册</p></div>' +
          '<button id="loadDemoBtn" class="btn btn-ghost" type="button">载入示例</button>' +
        '</div>' +
        (ui.ocrStatus && ui.gradeStep === 2 ? '<div class="notice notice-soft" style="margin-bottom:10px;">' + esc(ui.ocrStatus) + '</div>' : '') +
        '<div class="btn-row" style="margin-bottom:10px;">' +
          '<label class="btn btn-primary btn-grow">📷 拍/选花名册照片<input id="rosterPhotoInput" type="file" accept="image/*" class="hidden" /></label>' +
          '<label class="btn btn-secondary">导入 txt/csv/xlsx<input id="rosterFileInput" type="file" accept=".txt,.csv,.xlsx" class="hidden" /></label>' +
        '</div>' +
        '<textarea id="step1RosterTa" class="textarea" style="min-height:92px;" placeholder="也可以直接粘贴或输入姓名（一行一个，或逗号/空格隔开）：\n张三\n李四\n王五"></textarea>' +
        '<div class="btn-row" style="margin-top:8px;">' +
          '<button id="step1AddRosterBtn" class="btn btn-soft btn-grow" type="button">+ 加入名单</button>' +
          (state.roster.length ? '<button id="step1ClearRosterBtn" class="btn btn-ghost" type="button">清空名单</button>' : '') +
        '</div>' +
        (state.roster.length
          ? '<div style="margin-top:12px;">' +
              '<div class="section-label">已录入 ' + state.roster.length + ' 人（批卷时自动按顺序匹配）：</div>' +
              '<div class="tag-bar" style="max-height:130px;overflow-y:auto;">' +
                state.roster.map(function (r) {
                  return '<span class="tag-chip">' + esc(r.code) + ' ' + esc(r.name) + '</span>';
                }).join("") +
              '</div>' +
            '</div>'
          : '') +
      '</section>' +
      '<button id="goToAnswerStepBtn" class="btn btn-primary btn-block" type="button">' +
        (state.roster.length ? '下一步：传标准答案（已录 ' + state.roster.length + ' 人）' : '跳过，先去传标准答案') +
      '</button>'
    );
  }

  function renderGradeStepBatchUpload(quiz, parsed) {
    if (!parsed.preview.ok) {
      return '<div class="card"><p>请先在第 2 步录入标准答案。</p><button class="btn btn-primary" data-step="2" type="button">去传标准答案</button></div>';
    }
    var loadedCount = quiz.entries.filter(entryHasContent).length;
    return (
      '<section class="card">' +
        '<div class="card-header">' +
          '<div><h2 class="card-title">批量上传学生试卷</h2><p class="card-sub">一次可选 10 张、50 张或任意多张，手机本地排队识别并绑定原图</p></div>' +
        '</div>' +
        (ui.ocrStatus && ui.gradeStep === 3 ? '<div class="notice notice-soft" style="margin-bottom:10px;">' + esc(ui.ocrStatus) + '</div>' : '') +
        '<div class="btn-row" style="margin-bottom:12px;">' +
          '<label class="btn btn-primary btn-block" style="min-height:52px;font-size:15.5px;">📷 批量选择多张学生试卷照片（不限张数）<input id="batchPhotoInput" type="file" accept="image/*" multiple class="hidden" /></label>' +
        '</div>' +
        '<p class="hint-line" style="margin-top:0;margin-bottom:12px;">传完后自动进入「逐个批改」，每张原卷都会绑在对应学生身上，供您核对并输出带红笔批改痕迹的试卷。</p>' +
        '<div style="border-top:1px solid var(--border);padding-top:12px;">' +
          '<label class="section-label">或者粘贴/导入文本与 Excel（选填）</label>' +
          '<textarea id="batchStudentText" class="textarea" style="min-height:92px;" placeholder="一行一位学生，例如：\n张三 ABCD对错\n李四 ABCC对对"></textarea>' +
          '<div class="btn-row" style="margin-top:8px;">' +
            '<label class="btn btn-secondary btn-sm">导入 txt/csv/xlsx<input id="batchFileInput" type="file" accept=".txt,.csv,.xlsx" class="hidden" /></label>' +
            '<button id="parseBatchBtn" class="btn btn-soft btn-grow" type="button">解析文本并进入逐个批改</button>' +
          '</div>' +
        '</div>' +
      '</section>' +
      '<button id="goToGradeStepBtn" class="btn btn-secondary btn-block" type="button">' +
        (loadedCount ? '直接去逐个批改（已有 ' + loadedCount + ' 份）' : '不传图，直接手动单手点选批改') +
      '</button>'
    );
  }

  function renderGradeStep1(quiz, parsed) {
    var questions = parsed.key.questions || [];
    var kpCount = Object.keys(quiz.knowledgePoints || {}).filter(function (k) {
      return String(quiz.knowledgePoints[k] || "").trim();
    }).length;

    var keyPhotoHtml = ui.keyPhotoUrl
      ? '<div style="margin-bottom:12px;">' +
          '<div class="photo-preview-wrap" style="max-height:190px;"><img src="' + ui.keyPhotoUrl + '" alt="参考答案原图" /></div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--text-muted);">' +
            '<span>原图仅在本机显示</span>' +
            '<button id="clearKeyPhotoBtn" class="btn btn-ghost" style="min-height:28px;" type="button">移除</button>' +
          '</div>' +
        '</div>'
      : '';

    var parsedBlock = "";
    if (parsed.preview.ok) {
      parsedBlock =
        '<div style="display:flex;align-items:center;justify-content:space-between;margin:12px 0 8px;font-size:13px;">' +
          '<span style="color:var(--success);font-weight:600;">已认出 ' + parsed.preview.count + ' 题 · 满分 ' + logic.formatNumber(parsed.preview.total) + ' 分</span>' +
          '<span style="color:var(--text-muted);font-size:12px;">点题号可单改</span>' +
        '</div>' +
        '<div class="capsule-grid">' + questions.map(function (q, idx) {
          var active = ui.keyEditIdx === idx ? ' active' : '';
          return '<button class="q-capsule' + active + '" data-edit-key-idx="' + idx + '" type="button">' +
            '<span class="q-idx">' + q.n + '</span>' +
            '<span class="q-val">' + esc(q.value) + '</span>' +
          '</button>';
        }).join("") + '</div>';
    } else if (quiz.keyText.trim()) {
      parsedBlock = '<div class="notice notice-danger" style="margin-top:10px;margin-bottom:0;">' + esc(parsed.preview.error) + '</div>';
    }

    var inlineEditBar = (ui.keyEditIdx >= 0 && questions[ui.keyEditIdx])
      ? '<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-size:13px;">' +
            '<strong>修改第 ' + questions[ui.keyEditIdx].n + ' 题</strong>' +
            '<button id="closeKeyEditBtn" class="btn btn-ghost" style="min-height:28px;" type="button">收起</button>' +
          '</div>' +
          '<div class="keypad" style="margin-top:0;">' +
            '<button class="key-btn" data-replace-key="A" type="button">A</button>' +
            '<button class="key-btn" data-replace-key="B" type="button">B</button>' +
            '<button class="key-btn" data-replace-key="C" type="button">C</button>' +
            '<button class="key-btn" data-replace-key="D" type="button">D</button>' +
            '<button class="key-btn key-judge" data-replace-key="对" type="button">√</button>' +
            '<button class="key-btn key-judge" data-replace-key="错" type="button">×</button>' +
            '<button class="key-btn key-util" id="deleteEditKeyBtn" type="button">删除</button>' +
            '<button class="key-btn key-util" id="closeKeyEditBtn2" type="button">完成</button>' +
          '</div>' +
        '</div>'
      : '';

    var settingsSummary = [];
    if (quiz.customPoints.trim() || (quiz.perQuestion && quiz.perQuestion !== "1")) settingsSummary.push("改了分值");
    if (kpCount) settingsSummary.push(kpCount + "个知识点");

    return (
      '<section class="card">' +
        '<div class="card-header">' +
          '<h2 class="card-title">标准答案</h2>' +
          '<div style="display:flex;align-items:center;gap:4px;">' +
            '<button id="loadDemoBtn" class="btn btn-ghost" type="button">示例</button>' +
            '<button id="openQuizSettingsBtn" class="btn btn-ghost" type="button">设置' + (settingsSummary.length ? ' · ' + settingsSummary.join(' ') : '') + '</button>' +
          '</div>' +
        '</div>' +

        keyPhotoHtml +

        (ui.ocrStatus && ui.gradeStep === 2 ? '<div class="notice notice-soft" style="margin-bottom:10px;">' + esc(ui.ocrStatus) + '</div>' : '') +

        '<textarea id="rawKeyTextarea" class="textarea" placeholder="直接粘贴整套答案，或键盘连打 / 语音直念\n例如：ABCD对错  或  1.A 2.B 3.C 4.D">' + esc(quiz.keyText) + '</textarea>' +

        '<div class="btn-row" style="margin-top:10px;">' +
          '<label class="btn btn-secondary btn-grow">📷 拍/选答案图<input id="keyPhotoInput" type="file" accept="image/*" class="hidden" /></label>' +
          '<button id="pasteKeyBtn" class="btn btn-soft btn-grow" type="button">📋 粘贴</button>' +
          (quiz.keyText.trim() ? '<button id="clearKeyBtn" class="btn btn-ghost" type="button">清空</button>' : '') +
        '</div>' +

        parsedBlock +
        inlineEditBar +

        '<p class="hint-line">只批选择、判断，不认涂卡 · 拍图时只框答案区，整张大卷直接点选更快</p>' +
      '</section>' +

      '<button id="goStep2Btn" class="btn btn-primary btn-block" type="button"' + (parsed.preview.ok ? '' : ' disabled') + '>' +
        (parsed.preview.ok ? '下一步：批量传学生试卷' : '输入标准答案后继续') +
      '</button>'
    );
  }

  function openQuizSettingsModal(quiz, parsed) {
    var questions = parsed.key.questions || [];
    var presets = KP_PRESETS[state.currentSubject] || ["基础概念", "易错辨析", "综合应用"];
    var html =
      '<div class="modal-header">' +
        '<h3 class="modal-title">测验设置（均为选填）</h3>' +
        '<button class="btn btn-ghost" id="closeModalBtn" type="button">完成</button>' +
      '</div>' +
      '<div class="form-grid cols-2" style="margin-bottom:14px;">' +
        '<div><label class="section-label">测验名称</label><input id="mQuizTitle" class="input" value="' + esc(quiz.title) + '" /></div>' +
        '<div><label class="section-label">类型</label><select id="mQuizType" class="select">' +
          ["小测", "单元卷", "期中期末"].map(function (t) {
            return '<option value="' + t + '"' + (quiz.type === t ? " selected" : "") + '>' + t + '</option>';
          }).join("") +
        '</select></div>' +
      '</div>' +
      '<div class="form-grid cols-2" style="margin-bottom:14px;">' +
        '<div><label class="section-label">每题几分（默认 1 分）</label><input id="mPerQ" class="input" type="number" step="0.5" min="0.5" value="' + esc(quiz.perQuestion || "1") + '" /></div>' +
        '<div><label class="section-label">各题不同分值（空格隔开）</label><input id="mCustomPts" class="input" value="' + esc(quiz.customPoints || "") + '" placeholder="如：2 2 4 4" /></div>' +
      '</div>' +
      '<div style="margin-bottom:14px;">' +
        '<label class="section-label">从文件导入标准答案</label>' +
        '<label class="btn btn-secondary btn-sm">选择 txt / csv / xlsx 文件<input id="mKeyFile" type="file" accept=".txt,.csv,.xlsx" class="hidden" /></label>' +
      '</div>' +
      '<div>' +
        '<label class="section-label">每题知识点（选填，不自动猜测）</label>' +
        (questions.length
          ? '<div class="tag-bar">' + presets.map(function (tag) {
              return '<button class="tag-chip" data-m-kp-preset="' + esc(tag) + '" type="button">+ ' + esc(tag) + '</button>';
            }).join("") + '</div>' +
            '<div class="form-grid">' + questions.map(function (q) {
              var val = (quiz.knowledgePoints && quiz.knowledgePoints[q.n]) || "";
              return '<div style="display:flex;align-items:center;gap:8px;">' +
                '<span style="width:52px;font-size:13px;color:var(--text-sub);flex-shrink:0;">第' + q.n + '题</span>' +
                '<input class="input m-kp-input" data-kp-q="' + q.n + '" value="' + esc(val) + '" placeholder="' + esc(presets[0]) + '" style="padding:8px 10px;" />' +
              '</div>';
            }).join("") + '</div>'
          : '<p class="card-sub">先录入标准答案后，这里可按题填知识点。</p>') +
      '</div>';

    openModal(html, function (sheet) {
      sheet.querySelector("#closeModalBtn").onclick = function () { closeModal(); render(); };
      sheet.querySelector("#mQuizTitle").oninput = function (e) { quiz.title = e.target.value; saveState(); };
      sheet.querySelector("#mQuizType").onchange = function (e) { quiz.type = e.target.value; saveState(); };
      sheet.querySelector("#mPerQ").oninput = function (e) { quiz.perQuestion = e.target.value; saveState(); };
      sheet.querySelector("#mCustomPts").oninput = function (e) { quiz.customPoints = e.target.value; saveState(); };
      sheet.querySelector("#mKeyFile").onchange = function (e) {
        readTextFile(e.target.files[0], function (txt) {
          quiz.keyText = txt.trim();
          saveState();
          showToast("已导入标准答案");
          closeModal();
          render();
        });
      };
      var lastKp = null;
      sheet.querySelectorAll(".m-kp-input").forEach(function (inp) {
        inp.onfocus = function () { lastKp = inp; };
        inp.oninput = function () {
          if (!quiz.knowledgePoints) quiz.knowledgePoints = {};
          quiz.knowledgePoints[inp.getAttribute("data-kp-q")] = inp.value;
          saveState();
        };
      });
      sheet.querySelectorAll("[data-m-kp-preset]").forEach(function (b) {
        b.onclick = function () {
          var target = lastKp || sheet.querySelector(".m-kp-input");
          if (!target) return;
          var tag = b.getAttribute("data-m-kp-preset");
          target.value = tag;
          if (!quiz.knowledgePoints) quiz.knowledgePoints = {};
          quiz.knowledgePoints[target.getAttribute("data-kp-q")] = tag;
          saveState();
        };
      });
    });
  }

  function renderGradeStep2(quiz, parsed) {
    if (!parsed.preview.ok) {
      return '<div class="card"><p>请先在第 2 步录入标准答案。</p><button class="btn btn-primary" data-step="2" type="button">返回传答案</button></div>';
    }
    var questions = parsed.key.questions;
    var verifiedCount = quiz.entries.filter(function (e) { return e.verified; }).length;

    if (!quiz.entries.length && state.roster.length) {
      quiz.entries.push({ id: uid("ent"), name: state.roster[0].name, answers: questions.map(function () { return ""; }), verified: false });
    } else if (!quiz.entries.length) {
      quiz.entries.push({ id: uid("ent"), name: "学生1", answers: questions.map(function () { return ""; }), verified: false });
    }
    if (!ui.activeEntryId || !quiz.entries.some(function (e) { return e.id === ui.activeEntryId; })) {
      ui.activeEntryId = quiz.entries[0].id;
    }

    var activeEntry = quiz.entries.find(function (e) { return e.id === ui.activeEntryId; }) || quiz.entries[0];
    while (activeEntry.answers.length < questions.length) activeEntry.answers.push("");
    if (ui.activeQIdx >= questions.length) ui.activeQIdx = 0;

    var photoUrl = photoObjectUrls[activeEntry.id] || "";
    var previewScore = 0;
    var keyEval = computeQuizEvaluation({
      keyText: quiz.keyText,
      perQuestion: quiz.perQuestion,
      customPoints: quiz.customPoints,
      entries: [activeEntry]
    }, false);
    if (keyEval.ok && keyEval.students && keyEval.students[0]) previewScore = keyEval.students[0].earned;

    var capsules = questions.map(function (q, idx) {
      var ans = activeEntry.answers[idx] || "";
      var cls = "q-capsule";
      if (idx === ui.activeQIdx) cls += " active";
      else if (!ans) cls += " blank";
      else if (ans === q.value) cls += " is-correct";
      else cls += " is-wrong";
      return '<button class="' + cls + '" data-select-q="' + idx + '" type="button">' +
        '<span class="q-idx">' + q.n + '</span>' +
        '<span class="q-val">' + (ans ? esc(ans) : '待填') + '</span>' +
      '</button>';
    }).join("");

    var photoCard = photoUrl
      ? '<section class="card" style="margin-bottom:0;">' +
          '<div class="card-header" style="margin-bottom:8px;">' +
            '<span style="font-size:13.5px;font-weight:600;">原卷对照</span>' +
            '<div style="display:flex;gap:4px;">' +
              '<button id="toggleZoomBtn" class="btn btn-ghost" type="button">' + (ui.photoZoomed ? '还原' : '放大') + '</button>' +
              '<button id="clearPhotoBtn" class="btn btn-ghost" type="button">移除</button>' +
            '</div>' +
          '</div>' +
          '<div class="photo-preview-wrap ' + (ui.photoZoomed ? 'zoomed' : '') + '"><img src="' + photoUrl + '" alt="学生试卷原图" /></div>' +
          (ui.lastOcrRaw ? '<div style="font-size:12px;color:var(--text-muted);word-break:break-all;">识别原文：' + esc(ui.lastOcrRaw.slice(0, 120)) + '</div>' : '') +
        '</section>'
      : '';

    var doneBanner = ui.allVerifiedDone
      ? '<div class="notice notice-success" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
          '<span>已核对完现有全部学生（' + verifiedCount + ' 人）！</span>' +
          '<div style="display:flex;gap:6px;">' +
            '<button id="addOneMoreStuBtn" class="btn btn-secondary btn-sm" type="button">+ 再加一位</button>' +
            '<button id="goOutputPapersBtn" class="btn btn-primary btn-sm" type="button">去出带批改痕迹的试卷 ›</button>' +
          '</div>' +
        '</div>'
      : '';

    return (
      doneBanner +
      '<div class="student-bar">' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<button id="prevStudentBtn" class="btn btn-secondary btn-sm" style="padding:0 10px;" type="button">‹</button>' +
          '<button id="pickStudentBtn" class="student-current" type="button">' +
            '<span class="student-name-big">' + esc(activeEntry.name) + '</span>' +
            '<span class="badge ' + (activeEntry.verified ? "badge-verified" : "badge-draft") + '">' + (activeEntry.verified ? "已核对" : "草稿") + '</span>' +
            '<span style="font-size:11px;color:var(--text-muted);">▾</span>' +
          '</button>' +
          '<button id="nextStudentBtn" class="btn btn-secondary btn-sm" style="padding:0 10px;" type="button">›</button>' +
        '</div>' +
        '<button id="goStep3QuickBtn" class="btn btn-soft btn-sm" type="button">出批改卷 (' + verifiedCount + ') ›</button>' +
      '</div>' +

      '<div class="grader-split' + (photoUrl ? ' has-photo' : '') + '">' +
        photoCard +
        '<section class="card" style="margin-bottom:0;">' +
          (ui.ocrStatus && ui.gradeStep === 4 ? '<div class="notice notice-soft" style="margin-bottom:10px;">' + esc(ui.ocrStatus) + '</div>' : '') +
          '<div class="card-header" style="margin-bottom:10px;">' +
            '<div>' +
              '<span style="font-size:15px;font-weight:700;">' + logic.formatNumber(previewScore) + ' / ' + logic.formatNumber(parsed.preview.total) + ' 分</span>' +
              '<span style="font-size:12.5px;color:var(--text-muted);margin-left:8px;">第' + questions[ui.activeQIdx].n + '题 · 正解 ' + esc(questions[ui.activeQIdx].value) + '</span>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:2px;">' +
              '<label class="btn btn-ghost" style="cursor:pointer;">📷 拍/选卷<input id="studentPhotoInput" type="file" accept="image/*" class="hidden" /></label>' +
              '<button class="btn btn-ghost" data-step="3" type="button">批量传</button>' +
            '</div>' +
          '</div>' +
          '<div class="capsule-grid">' + capsules + '</div>' +
          '<div class="keypad">' +
            '<button class="key-btn" data-stu-ans="A" type="button">A</button>' +
            '<button class="key-btn" data-stu-ans="B" type="button">B</button>' +
            '<button class="key-btn" data-stu-ans="C" type="button">C</button>' +
            '<button class="key-btn" data-stu-ans="D" type="button">D</button>' +
            '<button class="key-btn key-judge" data-stu-ans="对" type="button">√</button>' +
            '<button class="key-btn key-judge" data-stu-ans="错" type="button">×</button>' +
            '<button class="key-btn key-util" data-stu-ans="" type="button">留空</button>' +
            '<button class="key-btn key-util" id="nextQBtn" type="button">下一题</button>' +
          '</div>' +
          '<div class="btn-row" style="margin-top:14px;">' +
            '<button id="saveDraftBtn" class="btn btn-secondary" type="button">暂存</button>' +
            '<button id="confirmAndNextBtn" class="btn btn-primary btn-grow" type="button">核对无误，下一位</button>' +
          '</div>' +
        '</section>' +
      '</div>'
    );
  }

  function renderGradeStep3(quiz, parsed) {
    if (!parsed.preview.ok) {
      return '<div class="card"><p>请先录入标准答案并批改学生试卷。</p><button class="btn btn-primary" data-step="2" type="button">去传答案</button></div>';
    }
    var verifiedEval = computeQuizEvaluation(quiz, true);
    var allEval = computeQuizEvaluation(quiz, false);
    var draftEntries = quiz.entries.filter(function (e) { return !e.verified && entryHasContent(e); });
    var draftCount = draftEntries.length;
    var blankDraftCount = draftEntries.filter(function (e) {
      return (parsed.key.questions || []).some(function (_, idx) { return !e.answers || !e.answers[idx]; });
    }).length;
    var passLine = parsed.preview.total * 0.6;

    if (allEval.empty) {
      return '<div class="card" style="text-align:center;padding:28px 16px;">' +
        '<h3 class="card-title">还没有学生试卷数据</h3>' +
        '<p class="card-sub" style="margin:6px 0 16px;">先去「批传卷」批量上传学生试卷，或去「逐个批」手动点选批改。</p>' +
        '<div class="btn-row" style="justify-content:center;">' +
          '<button class="btn btn-primary" data-step="3" type="button">批量传试卷</button>' +
          '<button class="btn btn-secondary" data-step="4" type="button">手动点选批</button>' +
        '</div>' +
      '</div>';
    }

    // 直接展示全班初批/正式结果，不再逼老师机械点 45 次确认；只高亮提醒有漏认的卷子 + 提供「一键全部确认」
    var activeEval = draftCount > 0 ? allEval : verifiedEval;

    var bannerHtml = draftCount > 0
      ? '<div class="notice notice-amber" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">' +
          '<span>当前含 <strong>' + draftCount + '</strong> 份初批草稿' + (blankDraftCount ? '（其中 <strong>' + blankDraftCount + '</strong> 份有漏认空题）' : '') + '，抽查核对原卷后可一键转正式分：</span>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button id="goCheckDraftsBtn" class="btn btn-secondary btn-sm" type="button">去抽查/改错</button>' +
            '<button id="confirmAllDraftsBtn" class="btn btn-primary btn-sm" type="button">✓ 一键全部确认</button>' +
          '</div>' +
        '</div>'
      : '';

    var avgRate = Math.round((activeEval.averageEarned / activeEval.totalPoints) * 100);

    var segHtml =
      '<div class="segmented">' +
        '<button class="seg-btn ' + (ui.resultSubTab === "papers" ? "active" : "") + '" data-res-tab="papers" type="button">带批改痕迹试卷 (' + activeEval.classSize + ')</button>' +
        '<button class="seg-btn ' + (ui.resultSubTab === "overview" ? "active" : "") + '" data-res-tab="overview" type="button">错题与讲评</button>' +
        '<button class="seg-btn ' + (ui.resultSubTab === "export" ? "active" : "") + '" data-res-tab="export" type="button">归档与导出</button>' +
      '</div>';

    var bodyHtml = "";

    if (ui.resultSubTab === "papers") {
      var list = allEval.students.filter(function (st) {
        if (ui.studentSearch && st.name.indexOf(ui.studentSearch.trim()) < 0) return false;
        if (ui.studentFilter === "verified") return st.verified;
        if (ui.studentFilter === "draft") return !st.verified;
        if (ui.studentFilter === "wrong") return st.wrongs.length > 0;
        if (ui.studentFilter === "fail") return st.earned + 1e-9 < passLine;
        return true;
      });

      var rowsHtml = list.length
        ? list.map(function (st) {
            var isOpen = ui.expandedStudentKey === st.entryId;
            var code = findRosterCode(st.name);
            var hasPhoto = !!photoObjectUrls[st.entryId];
            var wrongSummary = st.wrongs.length
              ? '<span style="color:var(--danger);font-size:12.5px;">错 ' + st.wrongs.length + ' 题</span>'
              : '<span style="color:var(--success);font-size:12.5px;">全对</span>';
            var detailBody = isOpen
              ? '<div class="student-row-body">' +
                  (st.wrongs.length
                    ? '<ul style="margin:0 0 12px;padding-left:18px;font-size:13.5px;line-height:1.7;">' +
                        st.wrongs.map(function (w) {
                          var kp = (quiz.knowledgePoints && quiz.knowledgePoints[w.n]) || "";
                          return '<li>' + esc(formatWrongDetail(w)) + (kp ? ' <span class="badge badge-neutral">' + esc(kp) + '</span>' : '') + '</li>';
                        }).join("") +
                      '</ul>'
                    : '<p class="card-sub" style="margin:0 0 12px;">本次客观题全部答对，继续保持！</p>') +
                  '<div class="btn-row">' +
                    (!st.verified ? '<button class="btn btn-primary btn-sm" data-jump-verify="' + st.entryId + '" type="button">去核对原件</button>' : '') +
                    '<button class="btn btn-primary btn-sm" data-gen-student-png="' + st.entryId + '" type="button">🖍 输出带批改痕迹试卷 (PNG)</button>' +
                    '<button class="btn btn-secondary btn-sm" data-copy-parent-msg="' + st.entryId + '" type="button">💬 复制家长话术</button>' +
                  '</div>' +
                '</div>'
              : '';

            return '<div class="student-row">' +
              '<div class="student-row-head">' +
                '<button style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;text-align:left;" data-toggle-stu-row="' + st.entryId + '" type="button">' +
                  '<span class="rank-num">' + (st.verified ? st.rank : '-') + '</span>' +
                  '<div style="min-width:0;">' +
                    '<div style="font-weight:700;">' + (code ? '<span style="color:var(--text-muted);font-weight:500;margin-right:4px;">' + esc(code) + '</span>' : '') + esc(st.name) + (hasPhoto ? ' <span class="badge badge-neutral">含原卷</span>' : '') + '</div>' +
                    '<div style="display:flex;gap:6px;align-items:center;margin-top:2px;">' +
                      '<span class="badge ' + (st.verified ? 'badge-verified' : 'badge-draft') + '">' + (st.verified ? '已核对' : '草稿') + '</span>' +
                      wrongSummary +
                      '<span class="student-row-score" style="font-size:13px;">' + logic.formatNumber(st.earned) + '/' + logic.formatNumber(st.total) + '分</span>' +
                    '</div>' +
                  '</div>' +
                '</button>' +
                (st.verified
                  ? '<button class="btn btn-soft btn-sm" data-gen-student-png="' + st.entryId + '" type="button">出批改卷</button>'
                  : '<button class="btn btn-secondary btn-sm" data-jump-verify="' + st.entryId + '" type="button">去核对</button>') +
              '</div>' +
              detailBody +
            '</div>';
          }).join("")
        : '<div class="notice notice-soft">当前筛选条件下没有匹配的学生。</div>';

      bodyHtml =
        '<div class="metric-strip">' +
          '<div><div class="metric-val">' + activeEval.classSize + ' 人</div><div class="metric-lbl">' + (draftCount > 0 ? '初批人数' : '已核对') + '</div></div>' +
          '<div><div class="metric-val">' + logic.formatNumber(activeEval.averageEarned) + '/' + logic.formatNumber(activeEval.totalPoints) + '</div><div class="metric-lbl">平均分</div></div>' +
          '<div><div class="metric-val">' + avgRate + '%</div><div class="metric-lbl">正确率</div></div>' +
        '</div>' +
        '<section class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">逐张输出带批改痕迹的试卷</h3><p class="card-sub">带红笔 ✓/×、得分印章，有原卷图的自动合成原卷</p></div>' +
            '<button id="batchExportMarkedBtn" class="btn btn-primary btn-sm" type="button">逐张导出全部 (' + activeEval.classSize + ')</button>' +
          '</div>' +
          '<input id="studentSearchInput" class="input" value="' + esc(ui.studentSearch) + '" placeholder="搜学生姓名（不限人数）" style="margin-bottom:10px;" />' +
          '<div class="tag-bar">' +
            [
              ["all", "全部 (" + allEval.classSize + ")"],
              ["verified", "已核对 (" + verifiedEval.classSize + ")"],
              ["draft", "待核对 (" + draftCount + ")"],
              ["wrong", "有错题"],
              ["fail", "未达60%"]
            ].map(function (f) {
              return '<button class="tag-chip ' + (ui.studentFilter === f[0] ? 'active' : '') + '" data-stu-filter="' + f[0] + '" type="button">' + f[1] + '</button>';
            }).join("") +
          '</div>' +
          rowsHtml +
        '</section>';
    } else if (ui.resultSubTab === "overview") {
      var wrongCards = verifiedEval.common.length
        ? verifiedEval.common.map(function (c) {
            var rate = Math.round((c.wrongCount / c.classSize) * 100);
            var topStr = c.top.map(function (t) { return t.label + "（" + t.count + "人）"; }).join("、");
            return '<div class="list-item">' +
              '<div class="wrong-card-top">' +
                '<span style="font-weight:700;">第 ' + c.n + ' 题' + (c.kp ? ' · <span style="color:var(--text-sub);font-weight:500;">' + esc(c.kp) + '</span>' : '') + '</span>' +
                '<span class="badge badge-danger">错 ' + c.wrongCount + ' 人（' + rate + '%）</span>' +
              '</div>' +
              '<div class="wrong-meta">' +
                '<span>正解 <strong>' + esc(c.correct) + '</strong></span>' +
                '<span>最常错选：' + esc(topStr) + '</span>' +
              '</div>' +
            '</div>';
          }).join("")
        : '<p class="card-sub" style="margin:0;">全部满分，没有错题。</p>';

      bodyHtml =
        '<section class="card">' +
          '<div class="card-header">' +
            '<h3 class="card-title">高频错题排行</h3>' +
            '<button id="openReviewModeBtn" class="btn btn-soft btn-sm" type="button">课堂讲评大屏</button>' +
          '</div>' +
          wrongCards +
        '</section>';
    } else {
      bodyHtml =
        '<section class="card">' +
          '<h3 class="card-title" style="margin-bottom:6px;">归档到本学期成绩册</h3>' +
          '<p class="card-sub" style="margin-bottom:12px;">将保存 <strong>' + verifiedEval.classSize + '</strong> 位已核对学生的正式成绩（满分 ' + logic.formatNumber(verifiedEval.totalPoints) + ' 分），用于后续进步对比和喜报生成。</p>' +
          '<button id="saveToGradebookBtn" class="btn btn-primary btn-block" type="button">保存到本学期成绩册</button>' +
        '</section>' +
        '<section class="card">' +
          '<h3 class="card-title" style="margin-bottom:10px;">发给老师 / 家长群（脱敏便捷导出）</h3>' +
          '<div class="btn-row">' +
            '<button id="copyClassSummaryBtn" class="btn btn-soft btn-grow" type="button">复制班级学情摘要（不含姓名）</button>' +
            '<button id="copyPlainResultBtn" class="btn btn-secondary btn-grow" type="button">复制完整文字版</button>' +
            '<button id="exportQuizCsvBtn" class="btn btn-secondary btn-grow" type="button">导出表格 (CSV)</button>' +
          '</div>' +
        '</section>';
    }

    return bannerHtml + segHtml + bodyHtml;
  }

  function bindGradeEvents(container, quiz, parsed) {
    container.querySelectorAll("[data-step]").forEach(function (btn) {
      btn.onclick = function () {
        var step = Number(btn.getAttribute("data-step"));
        if (step > 2 && !parsed.preview.ok) {
          showToast("请先在第 2 步录入标准答案");
          return;
        }
        ui.allVerifiedDone = false;
        ui.gradeStep = step;
        render();
      };
    });

    // Step 1（录名单）事件
    var rosterPhoto = container.querySelector("#rosterPhotoInput");
    if (rosterPhoto) {
      rosterPhoto.onchange = function () {
        var file = rosterPhoto.files && rosterPhoto.files[0];
        rosterPhoto.value = "";
        if (!file || !window.LocalOcr) return;
        openCropModal(file, "框出学生姓名列", function (readyFile) {
          ui.ocrBusy = true;
          ui.ocrStatus = "正在本机离线识别花名册（不上传照片）…";
          render();
          window.LocalOcr.recognizeFile(readyFile, "scores", function (msg) {
            ui.ocrStatus = msg;
            render();
          }).then(function (res) {
            ui.ocrBusy = false;
            ui.ocrStatus = "";
            if (res.error) {
              showToast(res.error);
            } else if (res.text && res.text.trim()) {
              var names = extractNamesFromOcrOrText(res.text);
              if (names.length) {
                var added = ensureRosterNames(names);
                saveState();
                showToast("已识别并加入 " + added + " 位学生（共 " + state.roster.length + " 人），请核对");
              } else {
                var ta = container.querySelector("#step1RosterTa");
                if (ta) ta.value = res.text.trim();
                showToast("已识别原文，请微调后点「加入名单」");
              }
            }
            render();
          });
        });
      };
    }
    var rosterFile = container.querySelector("#rosterFileInput");
    if (rosterFile) {
      rosterFile.onchange = function () {
        readTextFile(rosterFile.files[0], function (txt) {
          var names = extractNamesFromOcrOrText(txt);
          var added = ensureRosterNames(names);
          saveState();
          showToast("已从文件导入 " + added + " 位学生（共 " + state.roster.length + " 人）");
          render();
        });
      };
    }
    var addRosterBtn = container.querySelector("#step1AddRosterBtn");
    if (addRosterBtn) {
      addRosterBtn.onclick = function () {
        var ta = container.querySelector("#step1RosterTa");
        var names = extractNamesFromOcrOrText(ta ? ta.value : "");
        if (!names.length) { showToast("请先输入或粘贴学生姓名"); return; }
        var added = ensureRosterNames(names);
        saveState();
        showToast("已加入 " + added + " 位学生（现共 " + state.roster.length + " 人）");
        render();
      };
    }
    var clearRosterBtn = container.querySelector("#step1ClearRosterBtn");
    if (clearRosterBtn) {
      clearRosterBtn.onclick = function () {
        state.roster = [];
        saveState();
        showToast("已清空名单");
        render();
      };
    }
    var goToAnsBtn = container.querySelector("#goToAnswerStepBtn");
    if (goToAnsBtn) {
      goToAnsBtn.onclick = function () { ui.gradeStep = 2; render(); };
    }
    var goToGradeBtn = container.querySelector("#goToGradeStepBtn");
    if (goToGradeBtn) {
      goToGradeBtn.onclick = function () { ui.allVerifiedDone = false; ui.gradeStep = 4; render(); };
    }

    // Step 1 事件
    var titleInput = container.querySelector("#quizTitleInput");
    if (titleInput) {
      titleInput.oninput = function () { quiz.title = titleInput.value; saveState(); };
    }
    var typeSel = container.querySelector("#quizTypeSelect");
    if (typeSel) {
      typeSel.onchange = function () { quiz.type = typeSel.value; saveState(); };
    }
    var demoBtn = container.querySelector("#loadDemoBtn");
    if (demoBtn) {
      demoBtn.onclick = loadDemoQuiz;
    }
    var openSettingsBtn = container.querySelector("#openQuizSettingsBtn");
    if (openSettingsBtn) {
      openSettingsBtn.onclick = function () { openQuizSettingsModal(quiz, parsed); };
    }
    var clearKeyBtn = container.querySelector("#clearKeyBtn");
    var clearKeyBtn2 = container.querySelector("#clearKeyBtn2");
    function doClearKey() {
      quiz.keyText = "";
      quiz.knowledgePoints = {};
      ui.keyEditIdx = -1;
      saveState();
      render();
    }
    if (clearKeyBtn) clearKeyBtn.onclick = doClearKey;
    if (clearKeyBtn2) clearKeyBtn2.onclick = doClearKey;

    var keyPhotoInput = container.querySelector("#keyPhotoInput");
    if (keyPhotoInput) {
      keyPhotoInput.onchange = function () {
        var file = keyPhotoInput.files && keyPhotoInput.files[0];
        keyPhotoInput.value = "";
        if (!file) return;
        openCropModal(file, "框出标准答案区", function (readyFile) {
          if (ui.keyPhotoUrl) URL.revokeObjectURL(ui.keyPhotoUrl);
          ui.keyPhotoUrl = URL.createObjectURL(readyFile);
          if (!window.LocalOcr) {
            showToast("原图已载入本机对照");
            render();
            return;
          }
          ui.ocrBusy = true;
          ui.ocrStatus = "正在本机离线识别答案（不上传照片）…";
          render();
          window.LocalOcr.recognizeFile(readyFile, "answers", function (msg) {
            ui.ocrStatus = msg;
            render();
          }).then(function (res) {
            ui.ocrBusy = false;
            ui.ocrStatus = "";
            if (res.error) {
              showToast(res.error);
            } else if (res.text && res.text.trim()) {
              quiz.keyText = res.text.trim();
              ui.keyEditIdx = -1;
              saveState();
              showToast("识别完成（" + (res.engine === "ppocrv5" ? "PP-OCRv5" : "本地兜底") + "），请对照原图核对");
            }
            render();
          });
        });
      };
    }
    var clearKeyPhotoBtn = container.querySelector("#clearKeyPhotoBtn");
    if (clearKeyPhotoBtn) {
      clearKeyPhotoBtn.onclick = function () {
        if (ui.keyPhotoUrl) URL.revokeObjectURL(ui.keyPhotoUrl);
        ui.keyPhotoUrl = "";
        render();
      };
    }

    var pasteKeyBtn = container.querySelector("#pasteKeyBtn");
    if (pasteKeyBtn) {
      pasteKeyBtn.onclick = function () {
        if (navigator.clipboard && navigator.clipboard.readText) {
          navigator.clipboard.readText().then(function (txt) {
            if (!txt || !txt.trim()) {
              showToast("剪贴板里暂时没有文字，请先复制答案");
              return;
            }
            quiz.keyText = txt.trim();
            ui.keyEditIdx = -1;
            saveState();
            showToast("已一键粘贴整套标准答案");
            render();
          }).catch(function () {
            var ta = container.querySelector("#rawKeyTextarea");
            if (ta) ta.focus();
            showToast("请直接在下方框里长按粘贴");
          });
        } else {
          var ta = container.querySelector("#rawKeyTextarea");
          if (ta) ta.focus();
          showToast("请直接在下方框里长按粘贴");
        }
      };
    }

    container.querySelectorAll("[data-edit-key-idx]").forEach(function (btn) {
      btn.onclick = function () {
        var idx = Number(btn.getAttribute("data-edit-key-idx"));
        ui.keyEditIdx = ui.keyEditIdx === idx ? -1 : idx;
        render();
      };
    });
    var closeKeyEdit = container.querySelector("#closeKeyEditBtn");
    var closeKeyEdit2 = container.querySelector("#closeKeyEditBtn2");
    if (closeKeyEdit) closeKeyEdit.onclick = function () { ui.keyEditIdx = -1; render(); };
    if (closeKeyEdit2) closeKeyEdit2.onclick = function () { ui.keyEditIdx = -1; render(); };

    container.querySelectorAll("[data-replace-key]").forEach(function (btn) {
      btn.onclick = function () {
        var qs = parsed.key.questions || [];
        if (ui.keyEditIdx < 0 || !qs[ui.keyEditIdx]) return;
        var newVal = btn.getAttribute("data-replace-key");
        var vals = qs.map(function (q, i) { return i === ui.keyEditIdx ? newVal : q.value; });
        quiz.keyText = vals.join("");
        ui.keyEditIdx = -1;
        saveState();
        showToast("已修改该题标准答案");
        render();
      };
    });
    var deleteEditKeyBtn = container.querySelector("#deleteEditKeyBtn");
    if (deleteEditKeyBtn) {
      deleteEditKeyBtn.onclick = function () {
        var qs = parsed.key.questions || [];
        if (ui.keyEditIdx < 0 || !qs[ui.keyEditIdx]) return;
        var vals = qs.filter(function (_, i) { return i !== ui.keyEditIdx; }).map(function (q) { return q.value; });
        quiz.keyText = vals.join("");
        ui.keyEditIdx = -1;
        saveState();
        showToast("已删除该题");
        render();
      };
    }

    container.querySelectorAll("[data-key-add]").forEach(function (btn) {
      btn.onclick = function () {
        var ch = btn.getAttribute("data-key-add");
        quiz.keyText = (quiz.keyText || "").trim() + ch;
        saveState();
        render();
      };
    });
    var keyBackBtn = container.querySelector("#keyBackBtn");
    if (keyBackBtn) {
      keyBackBtn.onclick = function () {
        var qs = parsed.key.questions || [];
        if (qs.length) {
          quiz.keyText = qs.slice(0, -1).map(function (q) { return q.value; }).join("");
        } else {
          var arr = Array.from((quiz.keyText || "").trim());
          arr.pop();
          quiz.keyText = arr.join("");
        }
        saveState();
        render();
      };
    }
    var toggleKeypadAcc = container.querySelector("#toggleKeypadAcc");
    if (toggleKeypadAcc) {
      toggleKeypadAcc.onclick = function () { ui.showKeypadAcc = !ui.showKeypadAcc; render(); };
    }
    var rawKeyTa = container.querySelector("#rawKeyTextarea");
    if (rawKeyTa) {
      rawKeyTa.oninput = function () {
        var pos = rawKeyTa.selectionStart;
        quiz.keyText = rawKeyTa.value;
        saveState();
        render();
        var nextTa = document.querySelector("#rawKeyTextarea");
        if (nextTa) {
          nextTa.focus();
          try { nextTa.setSelectionRange(pos, pos); } catch (e) {}
        }
      };
    }
    var keyFile = container.querySelector("#keyFileInput");
    if (keyFile) {
      keyFile.onchange = function () {
        readTextFile(keyFile.files[0], function (txt) {
          quiz.keyText = txt.trim();
          saveState();
          showToast("已导入标准答案");
          render();
        });
      };
    }
    var togglePts = container.querySelector("#togglePointsAcc");
    if (togglePts) togglePts.onclick = function () { ui.showPointsAcc = !ui.showPointsAcc; render(); };
    var toggleKp = container.querySelector("#toggleKpAcc");
    if (toggleKp) toggleKp.onclick = function () { ui.showKpAcc = !ui.showKpAcc; render(); };

    var perQ = container.querySelector("#perQInput");
    if (perQ) perQ.oninput = function () { quiz.perQuestion = perQ.value; saveState(); render(); };
    var customPts = container.querySelector("#customPointsInput");
    if (customPts) customPts.oninput = function () { quiz.customPoints = customPts.value; saveState(); render(); };

    var lastFocusedKp = null;
    container.querySelectorAll(".kp-input").forEach(function (inp) {
      inp.onfocus = function () { lastFocusedKp = inp; };
      inp.oninput = function () {
        var qn = inp.getAttribute("data-kp-q");
        if (!quiz.knowledgePoints) quiz.knowledgePoints = {};
        quiz.knowledgePoints[qn] = inp.value;
        saveState();
      };
    });
    container.querySelectorAll("[data-kp-preset]").forEach(function (btn) {
      btn.onclick = function () {
        var tag = btn.getAttribute("data-kp-preset");
        var target = lastFocusedKp || container.querySelector(".kp-input");
        if (!target) return;
        target.value = tag;
        var qn = target.getAttribute("data-kp-q");
        if (!quiz.knowledgePoints) quiz.knowledgePoints = {};
        quiz.knowledgePoints[qn] = tag;
        saveState();
        showToast("已填入第" + qn + "题：" + tag);
      };
    });

    var goStep2 = container.querySelector("#goStep2Btn");
    if (goStep2) goStep2.onclick = function () { ui.gradeStep = 3; render(); };

    // Step 4（逐个批）事件
    var goStep3Quick = container.querySelector("#goStep3QuickBtn");
    if (goStep3Quick) goStep3Quick.onclick = function () { ui.gradeStep = 5; ui.resultSubTab = "papers"; render(); };
    var goOutputBtn = container.querySelector("#goOutputPapersBtn");
    if (goOutputBtn) goOutputBtn.onclick = function () { ui.gradeStep = 5; ui.resultSubTab = "papers"; render(); };
    var addOneMoreBtn = container.querySelector("#addOneMoreStuBtn");
    if (addOneMoreBtn) {
      addOneMoreBtn.onclick = function () {
        var nextName = "学生" + (quiz.entries.length + 1);
        var ent = { id: uid("ent"), name: nextName, answers: (parsed.key.questions || []).map(function () { return ""; }), verified: false };
        quiz.entries.push(ent);
        ui.activeEntryId = ent.id;
        ui.activeQIdx = 0;
        ui.allVerifiedDone = false;
        saveState();
        render();
      };
    }

    var activeEntry = quiz.entries.find(function (e) { return e.id === ui.activeEntryId; });
    var questions = parsed.key.questions || [];

    var prevBtn = container.querySelector("#prevStudentBtn");
    if (prevBtn) {
      prevBtn.onclick = function () {
        var idx = quiz.entries.findIndex(function (e) { return e.id === ui.activeEntryId; });
        if (idx > 0) {
          ui.activeEntryId = quiz.entries[idx - 1].id;
          ui.activeQIdx = 0;
          ui.photoZoomed = false;
          render();
        } else {
          showToast("已经是第一位了");
        }
      };
    }

    var nextBtn = container.querySelector("#nextStudentBtn");
    if (nextBtn) {
      nextBtn.onclick = function () { moveToNextStudent(quiz, questions); };
    }

    var pickStuBtn = container.querySelector("#pickStudentBtn");
    if (pickStuBtn) {
      pickStuBtn.onclick = function () { openStudentPickerModal(quiz, questions); };
    }

    var photoInput = container.querySelector("#studentPhotoInput");
    if (photoInput && activeEntry) {
      photoInput.onchange = function () {
        var file = photoInput.files && photoInput.files[0];
        photoInput.value = "";
        if (!file) return;
        var targetEntry = activeEntry;
        openCropModal(file, "框出学生答案区", function (readyFile) {
          if (photoObjectUrls[targetEntry.id]) URL.revokeObjectURL(photoObjectUrls[targetEntry.id]);
          photoObjectUrls[targetEntry.id] = URL.createObjectURL(readyFile);
          ui.photoZoomed = false;
          ui.lastOcrRaw = "";
          if (!window.LocalOcr) {
            showToast("原图已载入本机对照区（未上传任何服务器）");
            render();
            return;
          }
          ui.ocrBusy = true;
          ui.ocrStatus = "正在本机离线识别学生试卷（不上传照片）…";
          render();
          window.LocalOcr.recognizeFile(readyFile, "answers", function (msg) {
            ui.ocrStatus = msg;
            render();
          }).then(function (res) {
            ui.ocrBusy = false;
            ui.ocrStatus = "";
            if (res.error) {
              showToast(res.error);
              render();
              return;
            }
            var text = (res.text || "").trim();
            ui.lastOcrRaw = text;
            // 尝试按学生名单/答案解析（支持单人一页，也支持一张图里有多位学生）；读不出的题保留空白（绝不编造），状态保持草稿待核对
            var filled = 0;
            var asStu = logic.parseStudentDocument(text);
            if (asStu.students && asStu.students.length >= 1) {
              asStu.students.forEach(function (st, sIdx) {
                var ent = sIdx === 0 ? targetEntry : null;
                if (!ent) {
                  ent = { id: uid("ent"), name: st.name || ("学生" + (quiz.entries.length + 1)), answers: questions.map(function () { return ""; }), verified: false };
                  quiz.entries.push(ent);
                  photoObjectUrls[ent.id] = photoObjectUrls[targetEntry.id];
                } else if (st.name && !st.autoNamed && /^学生\d+$/.test(ent.name)) {
                  ent.name = st.name;
                }
                questions.forEach(function (q, idx) {
                  var tok = st.mode === "compact" ? st.list[idx] : (st.byNumber && st.byNumber[q.n]);
                  if (tok && tok.kind !== "invalid" && tok.value) {
                    ent.answers[idx] = tok.value;
                    filled++;
                  } else {
                    ent.answers[idx] = "";
                  }
                });
                ent.verified = false;
              });
              ensureRosterNames(asStu.students.filter(function (s) { return s.name && !s.autoNamed; }).map(function (s) { return s.name; }));
            } else {
              var asKey = logic.parseAnswerKey(text);
              if (asKey.questions && asKey.questions.length) {
                var byNum = {};
                asKey.questions.forEach(function (kq) { byNum[kq.n] = kq.value; });
                questions.forEach(function (q, idx) {
                  var val = byNum[q.n] || (asKey.questions[idx] && asKey.questions[idx].value) || "";
                  targetEntry.answers[idx] = val;
                  if (val) filled++;
                });
              }
            }
            targetEntry.verified = false;
            saveState();
            showToast(asStu.students && asStu.students.length > 1
              ? ("从这张图识出 " + asStu.students.length + " 位学生（草稿），请逐位对照原图核对")
              : (filled
                ? ("已识别 " + filled + "/" + questions.length + " 题（草稿），请对照原图核对后确认")
                : "未能直接拆出选项，请对照原图手动点选"));
            render();
          });
        });
      };
    }
    var zoomBtn = container.querySelector("#toggleZoomBtn");
    if (zoomBtn) zoomBtn.onclick = function () { ui.photoZoomed = !ui.photoZoomed; render(); };
    var clearPhotoBtn = container.querySelector("#clearPhotoBtn");
    if (clearPhotoBtn && activeEntry) {
      clearPhotoBtn.onclick = function () {
        if (photoObjectUrls[activeEntry.id]) {
          URL.revokeObjectURL(photoObjectUrls[activeEntry.id]);
          delete photoObjectUrls[activeEntry.id];
        }
        render();
      };
    }

    container.querySelectorAll("[data-select-q]").forEach(function (btn) {
      btn.onclick = function () { ui.activeQIdx = Number(btn.getAttribute("data-select-q")); render(); };
    });

    container.querySelectorAll("[data-stu-ans]").forEach(function (btn) {
      btn.onclick = function () {
        if (!activeEntry) return;
        activeEntry.answers[ui.activeQIdx] = btn.getAttribute("data-stu-ans");
        activeEntry.verified = false; // 修改答案后需重新点核对无误
        if (ui.activeQIdx < questions.length - 1) ui.activeQIdx++;
        saveState();
        render();
      };
    });

    var nextQBtn = container.querySelector("#nextQBtn");
    if (nextQBtn) {
      nextQBtn.onclick = function () {
        ui.activeQIdx = (ui.activeQIdx + 1) % questions.length;
        render();
      };
    }

    var saveDraftBtn = container.querySelector("#saveDraftBtn");
    if (saveDraftBtn && activeEntry) {
      saveDraftBtn.onclick = function () {
        activeEntry.verified = false;
        saveState();
        showToast("已暂存为草稿：" + activeEntry.name);
        render();
      };
    }

    var confirmBtn = container.querySelector("#confirmAndNextBtn");
    if (confirmBtn && activeEntry) {
      confirmBtn.onclick = function () {
        activeEntry.verified = true;
        saveState();
        showToast("✓ " + activeEntry.name + " 已核对计入正式分");
        moveToNextStudent(quiz, questions);
      };
    }

    // 批量多图识别（不限张数，依次本机 OCR 并绑定每张原图，默认草稿待核对）
    var batchPhotoInput = container.querySelector("#batchPhotoInput");
    if (batchPhotoInput) {
      batchPhotoInput.onchange = async function () {
        var files = Array.from(batchPhotoInput.files || []);
        if (!files.length || !window.LocalOcr) return;
        ui.ocrBusy = true;
        var firstAddedId = null;
        var okCount = 0;

        for (var i = 0; i < files.length; i++) {
          var file = files[i];
          ui.ocrStatus = "正在本机批量识别第 " + (i + 1) + " / " + files.length + " 张试卷（不上传照片）…";
          render();
          var res = await window.LocalOcr.recognizeFile(file, "answers", function (msg) {
            ui.ocrStatus = "第 " + (i + 1) + "/" + files.length + " 张：" + msg;
            render();
          });

          // 解析单人卷或多人汇总表（支持一张图里多位学生）
          var text = (res && !res.error && res.text) ? res.text.trim() : "";
          var blobUrl = URL.createObjectURL(file);
          var asStu = text ? logic.parseStudentDocument(text) : null;

          if (asStu && asStu.students && asStu.students.length >= 1) {
            asStu.students.forEach(function (st) {
              var ansArr = questions.map(function (q, idx) {
                var tok = st.mode === "compact" ? st.list[idx] : (st.byNumber && st.byNumber[q.n]);
                return (tok && tok.kind !== "invalid" && tok.value) ? tok.value : "";
              });
              var parsedName = (st.name && !st.autoNamed) ? st.name : "";
              if (!parsedName) {
                var usedNames = {};
                quiz.entries.forEach(function (e) { if (entryHasContent(e)) usedNames[e.name] = true; });
                var nextR = state.roster.find(function (r) { return !usedNames[r.name]; });
                parsedName = nextR ? nextR.name : ("学生" + (quiz.entries.filter(entryHasContent).length + 1));
              }
              var blankSlot = quiz.entries.find(function (e) { return !entryHasContent(e); });
              var entry;
              if (blankSlot) {
                blankSlot.name = parsedName;
                blankSlot.answers = ansArr;
                blankSlot.verified = false;
                entry = blankSlot;
              } else {
                entry = { id: uid("ent"), name: parsedName, answers: ansArr, verified: false };
                quiz.entries.push(entry);
              }
              photoObjectUrls[entry.id] = blobUrl;
              if (!firstAddedId) firstAddedId = entry.id;
              if (ansArr.some(Boolean)) okCount++;
            });
            ensureRosterNames(asStu.students.filter(function (s) { return s.name && !s.autoNamed; }).map(function (s) { return s.name; }));
          } else {
            var ansArr = questions.map(function () { return ""; });
            if (text) {
              var asKey = logic.parseAnswerKey(text);
              if (asKey.questions && asKey.questions.length) {
                var byNum = {};
                asKey.questions.forEach(function (kq) { byNum[kq.n] = kq.value; });
                questions.forEach(function (q, idx) {
                  ansArr[idx] = byNum[q.n] || (asKey.questions[idx] && asKey.questions[idx].value) || "";
                });
              }
            }
            var usedNames2 = {};
            quiz.entries.forEach(function (e) { if (entryHasContent(e)) usedNames2[e.name] = true; });
            var nextR2 = state.roster.find(function (r) { return !usedNames2[r.name]; });
            var fallbackName = nextR2 ? nextR2.name : ("学生" + (quiz.entries.filter(entryHasContent).length + 1));
            var blankSlot2 = quiz.entries.find(function (e) { return !entryHasContent(e); });
            var entry2;
            if (blankSlot2) {
              blankSlot2.name = fallbackName;
              blankSlot2.answers = ansArr;
              blankSlot2.verified = false;
              entry2 = blankSlot2;
            } else {
              entry2 = { id: uid("ent"), name: fallbackName, answers: ansArr, verified: false };
              quiz.entries.push(entry2);
            }
            photoObjectUrls[entry2.id] = blobUrl;
            if (!firstAddedId) firstAddedId = entry2.id;
            if (ansArr.some(Boolean)) okCount++;
          }
        }

        ui.ocrBusy = false;
        ui.ocrStatus = "";
        if (firstAddedId) {
          ui.activeEntryId = firstAddedId;
          ui.activeQIdx = 0;
          ui.allVerifiedDone = false;
          ui.gradeStep = 4;
        }
        saveState();
        showToast("批量识别完 " + files.length + " 张（" + okCount + " 份已拆出答案），请逐位对照原图核对");
        render();
      };
    }

    // 批量导入学生答案
    var batchFile = container.querySelector("#batchFileInput");
    if (batchFile) {
      batchFile.onchange = function () {
        readTextFile(batchFile.files[0], function (txt) {
          var ta = container.querySelector("#batchStudentText");
          if (ta) ta.value = txt;
          showToast("已读取文件，点下方按钮解析");
        });
      };
    }
    var parseBatchBtn = container.querySelector("#parseBatchBtn");
    if (parseBatchBtn) {
      parseBatchBtn.onclick = function () {
        var ta = container.querySelector("#batchStudentText");
        var text = ta ? ta.value : "";
        var res = logic.parseStudentDocument(text);
        if (!res.students || !res.students.length) {
          showToast(res.error || "没识别到学生答案，请检查格式");
          return;
        }
        var addedNames = [];
        res.students.forEach(function (st) {
          var ansArr = questions.map(function (q, idx) {
            var tok = st.mode === "compact" ? st.list[idx] : (st.byNumber && st.byNumber[q.n]);
            if (!tok || tok.kind === "invalid") return "";
            return tok.value;
          });
          var existing = quiz.entries.find(function (e) { return e.name === st.name; });
          if (existing) {
            existing.answers = ansArr;
            existing.verified = false;
          } else {
            quiz.entries.push({
              id: uid("ent"),
              name: st.name,
              answers: ansArr,
              verified: false
            });
          }
          addedNames.push(st.name);
        });
        ensureRosterNames(addedNames);
        ui.activeEntryId = quiz.entries[0].id;
        ui.allVerifiedDone = false;
        ui.gradeStep = 4;
        saveState();
        showToast("已解析 " + res.students.length + " 人（草稿态，请逐位核对）");
        render();
      };
    }

    // Step 5（出批改卷）事件
    var goDrafts = container.querySelector("#goCheckDraftsBtn");
    if (goDrafts) {
      goDrafts.onclick = function () {
        var firstDraft = quiz.entries.find(function (e) { return !e.verified && entryHasContent(e); });
        if (firstDraft) ui.activeEntryId = firstDraft.id;
        ui.allVerifiedDone = false;
        ui.gradeStep = 4;
        render();
      };
    }
    var confirmAllBtn = container.querySelector("#confirmAllDraftsBtn");
    if (confirmAllBtn) {
      confirmAllBtn.onclick = function () {
        var count = 0;
        quiz.entries.forEach(function (e) {
          if (!e.verified && entryHasContent(e)) {
            e.verified = true;
            count++;
          }
        });
        saveState();
        showToast("✓ 已一键确认全部 " + count + " 份为正式成绩");
        render();
      };
    }
    var batchExportBtn = container.querySelector("#batchExportMarkedBtn");
    if (batchExportBtn) {
      batchExportBtn.onclick = async function () {
        var vEval = computeQuizEvaluation(quiz, false);
        if (!vEval.ok || !vEval.students.length) { showToast("暂无试卷可导出"); return; }
        showToast("正在逐张生成并导出 " + vEval.students.length + " 份带批改痕迹的试卷…");
        for (var i = 0; i < vEval.students.length; i++) {
          var st = vEval.students[i];
          var url = await drawMarkedPaperCanvasAsync(state.currentSubject, quiz, st);
          var a = document.createElement("a");
          a.href = url;
          a.download = state.currentSubject + "-" + st.name + "-已批改试卷.png";
          a.click();
          await new Promise(function (r) { setTimeout(r, 260); });
        }
        showToast("已完成全部 " + vEval.students.length + " 张带批改痕迹试卷的导出");
      };
    }
    container.querySelectorAll("[data-res-tab]").forEach(function (btn) {
      btn.onclick = function () { ui.resultSubTab = btn.getAttribute("data-res-tab"); render(); };
    });

    var reviewBtn = container.querySelector("#openReviewModeBtn");
    if (reviewBtn) {
      reviewBtn.onclick = function () { openClassroomReview(quiz); };
    }

    var searchInp = container.querySelector("#studentSearchInput");
    if (searchInp) {
      searchInp.oninput = function () { ui.studentSearch = searchInp.value; render(); };
    }
    container.querySelectorAll("[data-stu-filter]").forEach(function (btn) {
      btn.onclick = function () { ui.studentFilter = btn.getAttribute("data-stu-filter"); render(); };
    });
    container.querySelectorAll("[data-toggle-stu-row]").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-toggle-stu-row");
        ui.expandedStudentKey = ui.expandedStudentKey === id ? null : id;
        render();
      };
    });
    container.querySelectorAll("[data-jump-verify]").forEach(function (btn) {
      btn.onclick = function () {
        ui.activeEntryId = btn.getAttribute("data-jump-verify");
        ui.allVerifiedDone = false;
        ui.gradeStep = 4;
        render();
      };
    });
    container.querySelectorAll("[data-gen-student-png]").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-gen-student-png");
        var evalAll = computeQuizEvaluation(quiz, false);
        var st = evalAll.students.find(function (s) { return s.entryId === id; });
        if (st) openStudentPngModal(quiz, st);
      };
    });
    container.querySelectorAll("[data-copy-parent-msg]").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-copy-parent-msg");
        var evalAll = computeQuizEvaluation(quiz, false);
        var st = evalAll.students.find(function (s) { return s.entryId === id; });
        if (!st) return;
        var msg = buildParentMessage(state.currentSubject, quiz, st);
        copyText(msg, "已复制家长私发话术（温和脱敏）");
      };
    });

    var saveGbBtn = container.querySelector("#saveToGradebookBtn");
    if (saveGbBtn) {
      saveGbBtn.onclick = function () {
        var verifiedEval = computeQuizEvaluation(quiz, true);
        if (!verifiedEval.ok || verifiedEval.empty) {
          showToast("暂无已核对的正式成绩可保存");
          return;
        }
        var examRecord = {
          id: uid("exam"),
          title: (quiz.title || todayStr() + " 小测").trim(),
          type: quiz.type || "小测",
          date: todayStr(),
          fullScore: verifiedEval.totalPoints,
          passLine: Math.round(verifiedEval.totalPoints * 0.6 * 100) / 100,
          source: "客观题批改",
          records: verifiedEval.students.map(function (s) {
            return { name: s.name, score: s.earned };
          })
        };
        curSubjData().exams.push(examRecord);
        ensureRosterNames(examRecord.records.map(function (r) { return r.name; }));
        saveState();
        showToast("已保存到「" + state.currentSubject + "」本学期成绩册");
        ui.activeTab = "gradebook";
        render();
      };
    }

    var copySummaryBtn = container.querySelector("#copyClassSummaryBtn");
    if (copySummaryBtn) {
      copySummaryBtn.onclick = function () {
        var vEval = computeQuizEvaluation(quiz, true);
        var lines = [
          "【" + state.currentSubject + " · " + (quiz.title || "客观题小测") + " 学情小结】",
          "已核对人数：" + vEval.classSize + " 人｜满分：" + logic.formatNumber(vEval.totalPoints) + " 分",
          "平均得分：" + logic.formatNumber(vEval.averageEarned) + " 分（平均正确率 " + Math.round((vEval.averageEarned / vEval.totalPoints) * 100) + "%）",
          ""
        ];
        if (vEval.common.length) {
          lines.push("本次易错题（按出错率排序）：");
          vEval.common.slice(0, 5).forEach(function (c) {
            var kp = c.kp ? "【" + c.kp + "】" : "";
            lines.push("- 第" + c.n + "题" + kp + "：错" + c.wrongCount + "人（正解 " + c.correct + "）");
          });
        } else {
          lines.push("全班客观题表现优秀，无高频错题。");
        }
        lines.push("", "（不含学生个人姓名与排名，可直接发家长群或教研参考）");
        copyText(lines.join("\n"), "已复制脱敏学情摘要");
      };
    }

    var copyPlainBtn = container.querySelector("#copyPlainResultBtn");
    if (copyPlainBtn) {
      copyPlainBtn.onclick = function () {
        var vEval = computeQuizEvaluation(quiz, true);
        copyText(logic.formatGradePlain(vEval), "已复制完整批改文字");
      };
    }

    var exportCsvBtn = container.querySelector("#exportQuizCsvBtn");
    if (exportCsvBtn) {
      exportCsvBtn.onclick = function () {
        var vEval = computeQuizEvaluation(quiz, true);
        var rows = [["名次", "学号", "姓名", "得分", "满分", "错题数", "错题明细"].join(",")];
        vEval.students.forEach(function (s) {
          var detail = s.wrongs.length ? s.wrongs.map(formatWrongDetail).join("；") : "全对";
          rows.push([
            s.rank,
            findRosterCode(s.name),
            '"' + s.name.replace(/"/g, '""') + '"',
            logic.formatNumber(s.earned),
            logic.formatNumber(s.total),
            s.wrongs.length,
            '"' + detail.replace(/"/g, '""') + '"'
          ].join(","));
        });
        downloadBlob((quiz.title || "批改结果") + ".csv", "\uFEFF" + rows.join("\r\n"), "text/csv;charset=utf-8");
        showToast("已导出 CSV 表格");
      };
    }
  }

  function moveToNextStudent(quiz, questions) {
    var idx = quiz.entries.findIndex(function (e) { return e.id === ui.activeEntryId; });
    if (idx >= 0 && idx < quiz.entries.length - 1) {
      ui.activeEntryId = quiz.entries[idx + 1].id;
      ui.activeQIdx = 0;
      ui.photoZoomed = false;
      ui.allVerifiedDone = false;
      render();
      return;
    }
    // 如果花名册里还有未批的学生，自动顺延下一位
    var gradedNames = {};
    quiz.entries.forEach(function (e) { gradedNames[e.name] = true; });
    var nextRoster = state.roster.find(function (r) { return !gradedNames[r.name]; });
    if (nextRoster) {
      var newEntry = {
        id: uid("ent"),
        name: nextRoster.name,
        answers: questions.map(function () { return ""; }),
        verified: false
      };
      quiz.entries.push(newEntry);
      ui.activeEntryId = newEntry.id;
      ui.activeQIdx = 0;
      ui.photoZoomed = false;
      ui.allVerifiedDone = false;
      saveState();
      render();
      return;
    }
    // 全部已核对完：不再凭空生成空白占位学生，直接提示去输出带批改痕迹的试卷
    ui.allVerifiedDone = true;
    saveState();
    render();
  }

  function openStudentPickerModal(quiz, questions) {
    var gradedMap = {};
    quiz.entries.forEach(function (e) { gradedMap[e.name] = e; });

    var html =
      '<div class="modal-header">' +
        '<h3 class="modal-title">切换或新增学生（不限人数）</h3>' +
        '<button class="btn btn-ghost" id="closeModalBtn" type="button">关闭</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-bottom:12px;">' +
        '<input id="newStuNameInput" class="input" placeholder="输入新学生姓名直接开批" />' +
        '<button id="addNewStuBtn" class="btn btn-primary" type="button">添加</button>' +
      '</div>' +
      '<div style="max-height:52vh;overflow-y:auto;">' +
        quiz.entries.map(function (e) {
          return '<button class="student-row-head" style="border:1px solid var(--border);border-radius:10px;margin-bottom:6px;background:' + (e.id === ui.activeEntryId ? 'var(--primary-soft)' : '#fff') + ';" data-pick-entry="' + e.id + '" type="button">' +
            '<span style="font-weight:700;">' + esc(e.name) + '</span>' +
            '<span class="badge ' + (e.verified ? 'badge-verified' : 'badge-draft') + '">' + (e.verified ? '已核对' : '草稿') + '</span>' +
          '</button>';
        }).join("") +
        state.roster.filter(function (r) { return !gradedMap[r.name]; }).map(function (r) {
          return '<button class="student-row-head" style="border:1px dashed var(--border-strong);border-radius:10px;margin-bottom:6px;background:var(--surface-soft);" data-pick-roster="' + esc(r.name) + '" type="button">' +
            '<span><span style="color:var(--text-muted);margin-right:6px;">' + esc(r.code) + '</span>' + esc(r.name) + '</span>' +
            '<span class="badge badge-neutral">花名册 · 未批</span>' +
          '</button>';
        }).join("") +
      '</div>';

    openModal(html, function (sheet) {
      sheet.querySelector("#closeModalBtn").onclick = closeModal;
      sheet.querySelector("#addNewStuBtn").onclick = function () {
        var name = sheet.querySelector("#newStuNameInput").value.trim();
        if (!name) return;
        var exist = quiz.entries.find(function (e) { return e.name === name; });
        if (exist) {
          ui.activeEntryId = exist.id;
        } else {
          var ent = { id: uid("ent"), name: name, answers: questions.map(function () { return ""; }), verified: false };
          quiz.entries.push(ent);
          ensureRosterNames([name]);
          ui.activeEntryId = ent.id;
        }
        ui.activeQIdx = 0;
        saveState();
        closeModal();
        render();
      };
      sheet.querySelectorAll("[data-pick-entry]").forEach(function (b) {
        b.onclick = function () {
          ui.activeEntryId = b.getAttribute("data-pick-entry");
          ui.activeQIdx = 0;
          closeModal();
          render();
        };
      });
      sheet.querySelectorAll("[data-pick-roster]").forEach(function (b) {
        b.onclick = function () {
          var name = b.getAttribute("data-pick-roster");
          var ent = { id: uid("ent"), name: name, answers: questions.map(function () { return ""; }), verified: false };
          quiz.entries.push(ent);
          ui.activeEntryId = ent.id;
          ui.activeQIdx = 0;
          saveState();
          closeModal();
          render();
        };
      });
    });
  }

  function buildParentMessage(subject, quiz, st) {
    var base = "家长您好，本次" + subject + "「" + (quiz.title || "小测") + "」，" + st.name + "客观题得分 " + logic.formatNumber(st.earned) + " / " + logic.formatNumber(st.total) + " 分。";
    if (!st.wrongs.length) {
      return base + "本次全部答对，非常棒，请多鼓励孩子继续保持！";
    }
    var wrongNums = st.wrongs.map(function (w) { return "第" + w.n + "题"; }).join("、");
    var kps = [];
    st.wrongs.forEach(function (w) {
      var kp = quiz.knowledgePoints && quiz.knowledgePoints[w.n];
      if (kp && kps.indexOf(kp) < 0) kps.push(kp);
    });
    var kpTip = kps.length ? "，主要涉及「" + kps.join("、") + "」" : "";
    return base + "主要错在" + wrongNums + kpTip + "，回家可以让孩子再看一眼错题巩固一下，谢谢配合！";
  }

  // ==================== 课堂讲评全屏投屏模式（隐藏全部学生姓名） ====================
  function openClassroomReview(quiz) {
    var vEval = computeQuizEvaluation(quiz, true);
    var overlay = document.getElementById("reviewOverlay");
    var topWrongs = vEval.common.slice(0, 5);
    overlay.innerHTML =
      '<div class="review-inner">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px;flex-wrap:wrap;">' +
          '<div>' +
            '<div style="font-size:13px;opacity:0.78;">课堂讲评模式 · 已自动隐藏全部学生姓名</div>' +
            '<h2 style="margin:4px 0 0;font-size:24px;">' + esc(state.currentSubject) + ' · ' + esc(quiz.title || "高频错题讲评") + '</h2>' +
          '</div>' +
          '<button id="closeReviewBtn" class="btn btn-secondary" style="background:#fff;color:#17332C;" type="button">退出讲评</button>' +
        '</div>' +
        (topWrongs.length
          ? topWrongs.map(function (c, i) {
              var rate = Math.round((c.wrongCount / c.classSize) * 100);
              var topStr = c.top.map(function (t) { return t.label + "（" + t.count + "人）"; }).join("、");
              return '<div class="review-card">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">' +
                  '<div class="review-q-title">重点 ' + (i + 1) + '：第 ' + c.n + ' 题</div>' +
                  '<span style="background:#FDEEEE;color:#B42318;padding:4px 12px;border-radius:999px;font-weight:700;font-size:15px;">出错率 ' + rate + '%（' + c.wrongCount + '/' + c.classSize + '人）</span>' +
                '</div>' +
                '<div class="review-q-detail">' +
                  '<div>正确答案：<strong style="color:#7CE3B8;font-size:22px;">' + esc(c.correct) + '</strong></div>' +
                  '<div>全班最容易错选：' + esc(topStr) + '</div>' +
                  (c.kp ? '<div>对应知识点：<strong>' + esc(c.kp) + '</strong></div>' : '') +
                '</div>' +
              '</div>';
            }).join("")
          : '<div class="review-card"><div class="review-q-title">全班客观题无错题！</div><div class="review-q-detail">大家表现非常出色，直接表扬！</div></div>') +
      '</div>';
    overlay.classList.remove("hidden");
    overlay.querySelector("#closeReviewBtn").onclick = function () {
      overlay.classList.add("hidden");
    };
  }

  // ==================== 本地 Canvas 生成「带红笔批改痕迹的试卷 PNG」 ====================
  function openStudentPngModal(quiz, st) {
    drawMarkedPaperCanvasAsync(state.currentSubject, quiz, st).then(function (dataUrl) {
      var hasPhoto = !!photoObjectUrls[st.entryId];
      var html =
        '<div class="modal-header">' +
          '<h3 class="modal-title">' + esc(st.name) + ' · 带批改痕迹试卷</h3>' +
          '<button class="btn btn-ghost" id="closeModalBtn" type="button">关闭</button>' +
        '</div>' +
        '<p class="card-sub" style="margin-bottom:10px;">' + (hasPhoto ? '已将红笔 ✓/×、得分印章与学生原卷照片合成。' : '已生成红笔批改反馈卷。') + '手机上<strong>长按图片</strong>即可存相册或发微信。</p>' +
        '<img class="poster-preview-img" src="' + dataUrl + '" alt="带批改痕迹的试卷" />' +
        '<button id="dlStudentPngBtn" class="btn btn-primary btn-block" type="button">下载高清批改卷 (PNG)</button>';

      openModal(html, function (sheet) {
        sheet.querySelector("#closeModalBtn").onclick = closeModal;
        sheet.querySelector("#dlStudentPngBtn").onclick = function () {
          var a = document.createElement("a");
          a.href = dataUrl;
          a.download = state.currentSubject + "-" + st.name + "-已批改试卷.png";
          a.click();
          showToast("批改卷 PNG 已开始保存");
        };
      });
    });
  }

  function loadImageFromUrl(url) {
    return new Promise(function (resolve) {
      if (!url) { resolve(null); return; }
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = url;
    });
  }

  function drawMarkedPaperCanvasAsync(subject, quiz, st) {
    var photoUrl = photoObjectUrls[st.entryId] || "";
    return loadImageFromUrl(photoUrl).then(function (origImg) {
      var parsedKey = logic.parseAnswerKey(quiz.keyText || "");
      var questions = parsedKey.questions || [];
      var wrongMap = {};
      (st.wrongs || []).forEach(function (w) { wrongMap[w.n] = w; });

      var w = 800;
      var pad = 36;
      var cols = 4;
      var qRows = Math.max(1, Math.ceil(questions.length / cols));
      var headerH = 148;
      var gridBlockH = 44 + qRows * 62 + 16;
      var wrongListH = (st.wrongs && st.wrongs.length) ? (44 + st.wrongs.length * 46 + 16) : 64;
      var photoDrawH = 0;
      var photoDrawW = w - pad * 2;
      if (origImg && origImg.naturalWidth && origImg.naturalHeight) {
        photoDrawH = Math.min(1100, Math.round(photoDrawW * (origImg.naturalHeight / origImg.naturalWidth)));
      }
      var h = headerH + gridBlockH + wrongListH + (photoDrawH ? (photoDrawH + 56) : 0) + 64;

      var canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext("2d");

      // 暖白纸底
      ctx.fillStyle = "#FCFBF8";
      ctx.fillRect(0, 0, w, h);

      // 顶部白底+红笔批改分数区
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, w, headerH);
      ctx.strokeStyle = "#E6DFD3";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, headerH);
      ctx.lineTo(w, headerH);
      ctx.stroke();

      var code = findRosterCode(st.name);
      ctx.fillStyle = "#1F2925";
      ctx.font = "bold 34px -apple-system, PingFang SC, sans-serif";
      ctx.fillText((code ? code + " " : "") + st.name + " · 已批改试卷", pad, 62);

      ctx.fillStyle = "#5B6762";
      ctx.font = "22px -apple-system, PingFang SC, sans-serif";
      ctx.fillText(subject + " ｜ " + (quiz.title || todayStr()), pad, 106);

      // 仿真红笔分数 + 双红横线
      var scoreText = logic.formatNumber(st.earned) + " / " + logic.formatNumber(st.total);
      ctx.fillStyle = "#D12C2C";
      ctx.font = "bold italic 52px Georgia, -apple-system, PingFang SC, serif";
      var sm = ctx.measureText(scoreText);
      var sx = w - pad - sm.width;
      ctx.fillText(scoreText, sx, 84);
      ctx.strokeStyle = "#D12C2C";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(sx - 8, 96);
      ctx.lineTo(w - pad + 4, 96);
      ctx.moveTo(sx - 4, 106);
      ctx.lineTo(w - pad, 106);
      ctx.stroke();

      // 逐题红笔 ✓ / × 批改痕迹网格
      var y = headerH + 26;
      ctx.fillStyle = "#5B6762";
      ctx.font = "bold 22px -apple-system, PingFang SC, sans-serif";
      ctx.fillText("逐题批改痕迹（红笔 ✓ 为对，× 为错）：", pad, y + 18);
      y += 38;

      var cellW = Math.floor((w - pad * 2 - (cols - 1) * 12) / cols);
      questions.forEach(function (q, idx) {
        var col = idx % cols;
        var row = Math.floor(idx / cols);
        var cx = pad + col * (cellW + 12);
        var cy = y + row * 62;
        var wrong = wrongMap[q.n];

        ctx.fillStyle = wrong ? "#FFF1F1" : "#F1FAF5";
        roundRect(ctx, cx, cy, cellW, 50, 10);
        ctx.fill();
        ctx.strokeStyle = wrong ? "#F4B8B8" : "#B9E3CC";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#1F2925";
        ctx.font = "bold 21px -apple-system, PingFang SC, sans-serif";
        ctx.fillText(q.n + ".", cx + 14, cy + 32);

        if (wrong) {
          ctx.fillStyle = "#D12C2C";
          ctx.font = "bold 28px -apple-system, PingFang SC, sans-serif";
          ctx.fillText("×", cx + 48, cy + 34);
          ctx.font = "18px -apple-system, PingFang SC, sans-serif";
          var shortGot = wrong.got === "未作答" ? "空" : wrong.got;
          ctx.fillText(shortGot + "→" + wrong.correct, cx + 78, cy + 32);
        } else {
          ctx.fillStyle = "#D12C2C";
          ctx.font = "bold 28px -apple-system, PingFang SC, sans-serif";
          ctx.fillText("✓", cx + 48, cy + 34);
          ctx.fillStyle = "#18794E";
          ctx.font = "bold 20px -apple-system, PingFang SC, sans-serif";
          ctx.fillText(q.value, cx + 84, cy + 32);
        }
      });

      y += qRows * 62 + 16;

      // 错题红笔订正提示区
      if (st.wrongs && st.wrongs.length) {
        ctx.fillStyle = "#D12C2C";
        ctx.font = "bold 22px -apple-system, PingFang SC, sans-serif";
        ctx.fillText("红笔订正栏（共错 " + st.wrongs.length + " 题）：", pad, y + 18);
        y += 34;
        st.wrongs.forEach(function (item) {
          var kp = quiz.knowledgePoints && quiz.knowledgePoints[item.n] ? "  [" + quiz.knowledgePoints[item.n] + "]" : "";
          ctx.fillStyle = "#FFF7F7";
          roundRect(ctx, pad, y, w - pad * 2, 38, 8);
          ctx.fill();
          ctx.fillStyle = "#B42318";
          ctx.font = "20px -apple-system, PingFang SC, sans-serif";
          ctx.fillText("× " + formatWrongDetail(item) + kp, pad + 14, y + 26);
          y += 46;
        });
      } else {
        ctx.fillStyle = "#E7F7EE";
        roundRect(ctx, pad, y, w - pad * 2, 50, 12);
        ctx.fill();
        ctx.fillStyle = "#18794E";
        ctx.font = "bold 24px -apple-system, PingFang SC, sans-serif";
        ctx.fillText("★ 本次客观题全对，非常棒！", pad + 18, y + 33);
        y += 64;
      }

      // 如已上传原卷照片：直接拼在下方并在右上角盖红笔分数印章
      if (origImg && photoDrawH > 0) {
        y += 14;
        ctx.fillStyle = "#5B6762";
        ctx.font = "bold 20px -apple-system, PingFang SC, sans-serif";
        ctx.fillText("学生原卷（附红笔分数章）：", pad, y + 14);
        y += 26;

        ctx.save();
        roundRect(ctx, pad, y, photoDrawW, photoDrawH, 12);
        ctx.clip();
        ctx.drawImage(origImg, pad, y, photoDrawW, photoDrawH);
        ctx.restore();

        ctx.strokeStyle = "#D5CBB9";
        ctx.lineWidth = 2;
        roundRect(ctx, pad, y, photoDrawW, photoDrawH, 12);
        ctx.stroke();

        // 在原卷右上角叠加仿真红笔分数圆章
        var stampCx = pad + photoDrawW - 86;
        var stampCy = y + 66;
        ctx.save();
        ctx.translate(stampCx, stampCy);
        ctx.rotate(-0.12);
        ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
        ctx.beginPath();
        ctx.arc(0, 0, 52, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#D12C2C";
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.fillStyle = "#D12C2C";
        ctx.font = "bold 28px Georgia, PingFang SC, serif";
        ctx.textAlign = "center";
        ctx.fillText(logic.formatNumber(st.earned) + "分", 0, 6);
        ctx.font = "bold 14px PingFang SC, sans-serif";
        ctx.fillText("已核对批改", 0, 26);
        ctx.restore();
      }

      ctx.fillStyle = "#84908B";
      ctx.font = "17px -apple-system, PingFang SC, sans-serif";
      ctx.fillText("由老师在手机本地生成，不上传学生信息 · 核对原卷后输出", pad, h - 22);

      return canvas.toDataURL("image/png");
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ==================== TAB 2: 成绩册 ====================
  function renderGradebookTab(container) {
    var exams = curSubjData().exams || [];

    var addPanel = ui.gbShowDirectAdd
      ? '<section class="card">' +
          '<div class="card-header"><h3 class="card-title">录入一次大考 / 综合成绩（不限人数）</h3><button id="closeDirectAddBtn" class="btn btn-ghost" type="button">收起</button></div>' +
          '<div class="form-grid cols-2" style="margin-bottom:10px;">' +
            '<div><label class="section-label">考试名称</label><input id="gbTitleInp" class="input" value="' + esc(ui.gbDirectTitle || (todayStr() + " " + state.currentSubject + "测验")) + '" /></div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
              '<div><label class="section-label">满分（防混比）</label><input id="gbFullInp" class="input" type="number" value="' + esc(ui.gbDirectFull) + '" /></div>' +
              '<div><label class="section-label">及格线</label><input id="gbPassInp" class="input" type="number" value="' + esc(ui.gbDirectPass) + '" /></div>' +
            '</div>' +
          '</div>' +
          (ui.ocrStatus && ui.activeTab === "gradebook" ? '<div class="notice notice-soft" style="margin-bottom:10px;">' + esc(ui.ocrStatus) + '</div>' : '') +
          '<label class="section-label">成绩名单（一行一位学生，如：张三 96）</label>' +
          '<textarea id="gbScoreText" class="textarea" placeholder="张三 96\n李四 88\n王五 75">' + esc(ui.gbDirectText) + '</textarea>' +
          '<div class="btn-row" style="margin-top:10px;">' +
            '<label class="btn btn-soft btn-sm">📷 拍/选成绩单<input id="gbPhotoInput" type="file" accept="image/*" class="hidden" /></label>' +
            '<label class="btn btn-secondary btn-sm">导入 txt/csv/xlsx<input id="gbFileInput" type="file" accept=".txt,.csv,.xlsx" class="hidden" /></label>' +
            '<button id="saveDirectExamBtn" class="btn btn-primary btn-grow" type="button">计算并保存到成绩册</button>' +
          '</div>' +
        '</section>'
      : '';

    var compareHtml = "";
    if (exams.length >= 2) {
      var latest = exams[exams.length - 1];
      var base = ui.gbCompareMode === "prev" ? exams[exams.length - 2] : exams[0];
      var sameScale = Math.abs((latest.fullScore || 100) - (base.fullScore || 100)) < 1e-6;

      var baseMap = {};
      base.records.forEach(function (r) { baseMap[r.name] = r.score; });

      var diffs = [];
      latest.records.forEach(function (r) {
        if (baseMap[r.name] == null) return;
        var prevScore = baseMap[r.name];
        var rawDiff = r.score - prevScore;
        var pctLatest = (r.score / (latest.fullScore || 100)) * 100;
        var pctBase = (prevScore / (base.fullScore || 100)) * 100;
        var pctDiff = pctLatest - pctBase;
        diffs.push({
          name: r.name,
          latestScore: r.score,
          prevScore: prevScore,
          diff: sameScale ? rawDiff : pctDiff,
          unit: sameScale ? "分" : "%"
        });
      });
      diffs.sort(function (a, b) { return b.diff - a.diff; });
      var improved = diffs.filter(function (d) { return d.diff > 0.01; });

      compareHtml =
        '<section class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">成绩变化与进步榜</h3><p class="card-sub">对比：' + esc(base.title) + ' → ' + esc(latest.title) + '</p></div>' +
            '<button id="openPosterBtn" class="btn btn-primary btn-sm" type="button">🏆 生成进步喜报 (PNG)</button>' +
          '</div>' +
          '<div class="segmented cols-2">' +
            '<button class="seg-btn ' + (ui.gbCompareMode === "prev" ? "active" : "") + '" data-gb-cmp="prev" type="button">和上一次比</button>' +
            '<button class="seg-btn ' + (ui.gbCompareMode === "first" ? "active" : "") + '" data-gb-cmp="first" type="button">和本学期第一次比</button>' +
          '</div>' +
          (!sameScale
            ? '<div class="notice notice-amber">这两次满分不同（' + logic.formatNumber(base.fullScore) + ' 分 vs ' + logic.formatNumber(latest.fullScore) + ' 分），已自动按<strong>得分率（%）</strong>公平对比，避免直接相减失真。</div>'
            : '') +
          '<p class="card-sub" style="margin-bottom:10px;">共匹配 ' + diffs.length + ' 人，其中进步 <strong>' + improved.length + '</strong> 人：</p>' +
          diffs.map(function (d) {
            var cls = d.diff > 0.01 ? "delta-up" : (d.diff < -0.01 ? "delta-down" : "delta-flat");
            var sign = d.diff > 0.01 ? "↑ 进步 +" : (d.diff < -0.01 ? "↓ 退步 " : "— 持平 ");
            return '<div class="delta-card">' +
              '<div>' +
                '<div style="font-weight:700;">' + esc(d.name) + '</div>' +
                '<div style="font-size:12.5px;color:var(--text-sub);">上次 ' + logic.formatNumber(d.prevScore) + ' → 本次 ' + logic.formatNumber(d.latestScore) + '</div>' +
              '</div>' +
              '<div class="' + cls + '">' + sign + logic.formatNumber(Math.abs(d.diff)) + d.unit + '</div>' +
            '</div>';
          }).join("") +
        '</section>';
    }

    var examsHtml = exams.length
      ? exams.slice().reverse().map(function (ex) {
          var scores = ex.records.map(function (r) { return r.score; });
          var avg = scores.length ? scores.reduce(function (a, b) { return a + b; }, 0) / scores.length : 0;
          return '<div class="wrong-card" style="background:#fff;">' +
            '<div class="wrong-card-top">' +
              '<div><div style="font-weight:700;">' + esc(ex.title) + '</div><div style="font-size:12.5px;color:var(--text-muted);">' + esc(ex.date) + ' · ' + esc(ex.type || "测验") + ' · 满分 ' + logic.formatNumber(ex.fullScore || 100) + ' 分</div></div>' +
              '<button class="btn btn-danger-soft btn-sm" data-del-exam="' + ex.id + '" type="button">删除</button>' +
            '</div>' +
            '<div class="wrong-meta">' +
              '<span>人数：<strong>' + ex.records.length + ' 人</strong></span>' +
              '<span>平均分：<strong>' + logic.formatNumber(avg) + '</strong></span>' +
              '<button class="btn btn-soft btn-sm" data-export-exam-csv="' + ex.id + '" type="button" style="margin-left:auto;">导出 CSV</button>' +
            '</div>' +
          '</div>';
        }).join("")
      : '<div class="card" style="text-align:center;padding:24px 16px;">' +
          '<h3 class="card-title">「' + esc(state.currentSubject) + '」还没有保存的考试</h3>' +
          '<p class="card-sub" style="margin:6px 0 14px;">批完客观题可以一键存进来，也可以直接录入 100 分大考成绩单。</p>' +
          '<div class="btn-row" style="justify-content:center;">' +
            '<button id="loadDemoExamsBtn" class="btn btn-soft" type="button">载入 2 次模拟考试体验进步榜</button>' +
          '</div>' +
        '</div>';

    container.innerHTML =
      '<div class="btn-row" style="margin-bottom:12px;">' +
        '<button id="openDirectAddBtn" class="btn btn-primary btn-grow" type="button">+ 录入一次成绩名单</button>' +
      '</div>' +
      addPanel +
      compareHtml +
      '<section class="card">' +
        '<div class="card-header"><h3 class="card-title">本学期已保存考试（' + exams.length + ' 次）</h3></div>' +
        examsHtml +
      '</section>';

    bindGradebookEvents(container, exams);
  }

  function bindGradebookEvents(container, exams) {
    var openAdd = container.querySelector("#openDirectAddBtn");
    if (openAdd) openAdd.onclick = function () { ui.gbShowDirectAdd = !ui.gbShowDirectAdd; render(); };
    var closeAdd = container.querySelector("#closeDirectAddBtn");
    if (closeAdd) closeAdd.onclick = function () { ui.gbShowDirectAdd = false; render(); };

    var gbTitle = container.querySelector("#gbTitleInp");
    if (gbTitle) gbTitle.oninput = function () { ui.gbDirectTitle = gbTitle.value; };
    var gbFull = container.querySelector("#gbFullInp");
    if (gbFull) gbFull.oninput = function () { ui.gbDirectFull = gbFull.value; };
    var gbPass = container.querySelector("#gbPassInp");
    if (gbPass) gbPass.oninput = function () { ui.gbDirectPass = gbPass.value; };
    var gbText = container.querySelector("#gbScoreText");
    if (gbText) gbText.oninput = function () { ui.gbDirectText = gbText.value; };

    var gbPhoto = container.querySelector("#gbPhotoInput");
    if (gbPhoto) {
      gbPhoto.onchange = function () {
        var file = gbPhoto.files && gbPhoto.files[0];
        gbPhoto.value = "";
        if (!file || !window.LocalOcr) return;
        openCropModal(file, "框出成绩名单区", function (readyFile) {
          ui.ocrBusy = true;
          ui.ocrStatus = "正在本机离线识别成绩单（不上传照片）…";
          render();
          window.LocalOcr.recognizeFile(readyFile, "scores", function (msg) {
            ui.ocrStatus = msg;
            render();
          }).then(function (res) {
            ui.ocrBusy = false;
            ui.ocrStatus = "";
            if (res.error) {
              showToast(res.error);
            } else if (res.text && res.text.trim()) {
              ui.gbDirectText = (ui.gbDirectText ? ui.gbDirectText.trim() + "\n" : "") + res.text.trim();
              showToast("成绩单已识别，请核对后再点保存");
            }
            render();
          });
        });
      };
    }

    var gbFile = container.querySelector("#gbFileInput");
    if (gbFile) {
      gbFile.onchange = function () {
        readTextFile(gbFile.files[0], function (txt) {
          ui.gbDirectText = txt;
          render();
          showToast("已读取成绩文件");
        });
      };
    }

    var saveDirectBtn = container.querySelector("#saveDirectExamBtn");
    if (saveDirectBtn) {
      saveDirectBtn.onclick = function () {
        var res = logic.statsAll(ui.gbDirectText, ui.gbDirectPass || 60);
        if (!res.ok) {
          showToast(res.error || "没识别到有效成绩");
          return;
        }
        var full = Number(ui.gbDirectFull) || 100;
        curSubjData().exams.push({
          id: uid("exam"),
          title: (ui.gbDirectTitle || (todayStr() + " " + state.currentSubject + "测验")).trim(),
          type: "综合考",
          date: todayStr(),
          fullScore: full,
          passLine: res.passLine,
          source: "直接录入",
          records: res.ranked.map(function (r) { return { name: r.name, score: r.score }; })
        });
        ensureRosterNames(res.ranked.map(function (r) { return r.name; }));
        ui.gbDirectText = "";
        ui.gbShowDirectAdd = false;
        saveState();
        showToast("已保存 " + res.count + " 位学生成绩");
        render();
      };
    }

    container.querySelectorAll("[data-gb-cmp]").forEach(function (btn) {
      btn.onclick = function () { ui.gbCompareMode = btn.getAttribute("data-gb-cmp"); render(); };
    });

    var posterBtn = container.querySelector("#openPosterBtn");
    if (posterBtn && exams.length >= 2) {
      posterBtn.onclick = function () {
        var latest = exams[exams.length - 1];
        var base = ui.gbCompareMode === "prev" ? exams[exams.length - 2] : exams[0];
        openProgressPosterModal(base, latest);
      };
    }

    container.querySelectorAll("[data-del-exam]").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-del-exam");
        curSubjData().exams = curSubjData().exams.filter(function (e) { return e.id !== id; });
        saveState();
        showToast("已删除该次考试记录");
        render();
      };
    });

    container.querySelectorAll("[data-export-exam-csv]").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-export-exam-csv");
        var ex = exams.find(function (e) { return e.id === id; });
        if (!ex) return;
        var text = ex.records.map(function (r) { return r.name + " " + r.score; }).join("\n");
        var stats = logic.statsAll(text, ex.passLine || 60);
        if (stats.ok) {
          downloadBlob(ex.title + ".csv", "\uFEFF" + logic.scoresToCsv(stats), "text/csv;charset=utf-8");
          showToast("已导出排名表 CSV");
        }
      };
    });

    var demoExamsBtn = container.querySelector("#loadDemoExamsBtn");
    if (demoExamsBtn) {
      demoExamsBtn.onclick = function () {
        var names = ["张三", "李四", "王五", "赵六", "孙七", "周八"];
        ensureRosterNames(names);
        curSubjData().exams.push(
          {
            id: uid("exam"),
            title: "第一单元测验",
            type: "单元卷",
            date: "2026-11-15",
            fullScore: 100,
            passLine: 60,
            records: [
              { name: "张三", score: 86 }, { name: "李四", score: 78 },
              { name: "王五", score: 91 }, { name: "赵六", score: 65 },
              { name: "孙七", score: 72 }, { name: "周八", score: 58 }
            ]
          },
          {
            id: uid("exam"),
            title: "第二单元测验",
            type: "单元卷",
            date: todayStr(),
            fullScore: 100,
            passLine: 60,
            records: [
              { name: "张三", score: 95 }, { name: "李四", score: 89 },
              { name: "王五", score: 92 }, { name: "赵六", score: 78 },
              { name: "孙七", score: 70 }, { name: "周八", score: 69 }
            ]
          }
        );
        saveState();
        showToast("已载入 2 次模拟考试，可点击生成进步喜报体验");
        render();
      };
    }
  }

  function openProgressPosterModal(base, latest) {
    var maskMode = false;
    var sameScale = Math.abs((latest.fullScore || 100) - (base.fullScore || 100)) < 1e-6;
    var baseMap = {};
    base.records.forEach(function (r) { baseMap[r.name] = r.score; });

    var improved = [];
    latest.records.forEach(function (r) {
      if (baseMap[r.name] == null) return;
      var diff = sameScale
        ? (r.score - baseMap[r.name])
        : ((r.score / (latest.fullScore || 100)) - (baseMap[r.name] / (base.fullScore || 100))) * 100;
      if (diff > 0.01) {
        improved.push({ name: r.name, diff: diff, unit: sameScale ? "分" : "%" });
      }
    });
    improved.sort(function (a, b) { return b.diff - a.diff; });

    function renderSheet() {
      var dataUrl = drawProgressPosterCanvas(state.currentSubject, base, latest, improved, maskMode);
      var html =
        '<div class="modal-header">' +
          '<h3 class="modal-title">进步喜报（本机直接出图）</h3>' +
          '<button class="btn btn-ghost" id="closeModalBtn" type="button">关闭</button>' +
        '</div>' +
        '<div class="btn-row" style="margin-bottom:10px;">' +
          '<button id="toggleMaskBtn" class="btn btn-soft btn-sm" type="button">' + (maskMode ? '当前：姓名已脱敏（点此显示全名）' : '当前：显示全名（点此脱敏保护隐私）') + '</button>' +
        '</div>' +
        '<img class="poster-preview-img" src="' + dataUrl + '" alt="进步喜报" />' +
        '<button id="dlPosterBtn" class="btn btn-primary btn-block" type="button">下载高清喜报 (PNG)</button>';

      openModal(html, function (sheet) {
        sheet.querySelector("#closeModalBtn").onclick = closeModal;
        sheet.querySelector("#toggleMaskBtn").onclick = function () {
          maskMode = !maskMode;
          renderSheet();
        };
        sheet.querySelector("#dlPosterBtn").onclick = function () {
          var a = document.createElement("a");
          a.href = dataUrl;
          a.download = state.currentSubject + "-进步喜报.png";
          a.click();
          showToast("喜报 PNG 已开始保存");
        };
      });
    }
    renderSheet();
  }

  function drawProgressPosterCanvas(subject, base, latest, improved, maskMode) {
    var w = 750;
    var list = improved.slice(0, 12);
    var h = 340 + Math.max(1, list.length) * 66 + 90;
    var canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext("2d");

    ctx.fillStyle = "#FDF9F0";
    ctx.fillRect(0, 0, w, h);

    // 喜庆深青+暖金顶栏
    ctx.fillStyle = "#0F6B5B";
    ctx.fillRect(0, 0, w, 210);
    ctx.fillStyle = "#F6D58E";
    ctx.font = "bold 24px -apple-system, PingFang SC, sans-serif";
    ctx.fillText("★ 每次一点进步，都值得被看见 ★", 48, 66);

    ctx.fillStyle = "#FFFFFF";
    ctx.font = "bold 44px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(subject + " · 进步小明星", 48, 130);

    ctx.fillStyle = "rgba(255,255,255,0.88)";
    ctx.font = "22px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(base.title + " → " + latest.title, 48, 174);

    var y = 248;
    if (!list.length) {
      ctx.fillStyle = "#5B6762";
      ctx.font = "26px -apple-system, PingFang SC, sans-serif";
      ctx.fillText("本次暂无分数上升记录，继续加油！", 48, y + 40);
    } else {
      list.forEach(function (item, idx) {
        ctx.fillStyle = "#FFFFFF";
        roundRect(ctx, 40, y, w - 80, 54, 14);
        ctx.fill();
        ctx.strokeStyle = "#EADEC9";
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = "#0F6B5B";
        ctx.font = "bold 24px -apple-system, PingFang SC, sans-serif";
        ctx.fillText((idx + 1) + ".", 62, y + 36);

        ctx.fillStyle = "#1F2925";
        ctx.font = "bold 26px -apple-system, PingFang SC, sans-serif";
        var displayName = maskMode ? maskStudentName(item.name) : item.name;
        ctx.fillText(displayName, 108, y + 36);

        ctx.fillStyle = "#18794E";
        ctx.font = "bold 26px -apple-system, PingFang SC, sans-serif";
        var tag = "进步 +" + logic.formatNumber(item.diff) + item.unit;
        var m = ctx.measureText(tag);
        ctx.fillText(tag, w - 62 - m.width, y + 36);
        y += 66;
      });
    }

    ctx.fillStyle = "#84908B";
    ctx.font = "18px -apple-system, PingFang SC, sans-serif";
    ctx.fillText("老师在手机本地生成 · 不上传任何学生信息", 48, h - 32);
    return canvas.toDataURL("image/png");
  }

  // ==================== TAB 3: 班级与设置 ====================
  function renderClassTab(container) {
    var filtered = state.roster.filter(function (r) {
      if (!ui.classSearch) return true;
      return r.name.indexOf(ui.classSearch.trim()) >= 0 || r.code.indexOf(ui.classSearch.trim()) >= 0;
    });

    container.innerHTML =
      '<section class="card">' +
        '<div class="card-header">' +
          '<div><h2 class="card-title">班级花名册（' + state.roster.length + ' 人 · 不限人数）</h2><p class="card-sub">一次建好，整学期批卷与成绩册自动匹配</p></div>' +
          '<button id="toggleBatchRosterBtn" class="btn btn-primary btn-sm" type="button">' + (ui.showBatchRoster ? '收起' : '+ 批量添加') + '</button>' +
        '</div>' +
        (ui.showBatchRoster
          ? '<div style="margin-bottom:12px;">' +
              '<label class="section-label">一行粘贴一个学生姓名（支持一次贴 50 / 200 人）</label>' +
              '<textarea id="batchRosterTa" class="textarea" placeholder="张三\n李四\n王五"></textarea>' +
              '<button id="saveBatchRosterBtn" class="btn btn-primary btn-block" style="margin-top:8px;" type="button">加入花名册</button>' +
            '</div>'
          : '') +
        (state.roster.length
          ? '<input id="classSearchInput" class="input" value="' + esc(ui.classSearch) + '" placeholder="搜姓名或学号" style="margin-bottom:10px;" />' +
            '<div style="max-height:360px;overflow-y:auto;">' +
              filtered.map(function (r) {
                return '<div class="delta-card" style="padding:8px 12px;">' +
                  '<div><span style="color:var(--text-muted);margin-right:8px;">' + esc(r.code) + '</span><strong>' + esc(r.name) + '</strong></div>' +
                  '<button class="btn btn-ghost" data-del-roster="' + r.id + '" type="button" style="color:var(--danger);">移除</button>' +
                '</div>';
              }).join("") +
            '</div>'
          : '<div class="notice notice-soft" style="margin:0;">花名册还是空的。点右上角「批量添加」贴一次名单，以后每次批卷自动按顺序跳下一位学生。</div>') +
      '</section>' +

      '<section class="card">' +
        '<h2 class="card-title" style="margin-bottom:6px;">本地数据备份与恢复</h2>' +
        '<p class="card-sub" style="margin-bottom:12px;">数据全部存在你手机浏览器本地，建议期中/期末导出一个备份文件防清理缓存丢失。</p>' +
        '<div class="btn-row">' +
          '<button id="exportBackupBtn" class="btn btn-soft btn-grow" type="button">导出本机备份 (.json)</button>' +
          '<label class="btn btn-secondary btn-grow">导入恢复备份<input id="importBackupInput" type="file" accept=".json" class="hidden" /></label>' +
        '</div>' +
      '</section>' +

      '<section class="card">' +
        '<button class="accordion-head" id="toggleGuideBtn" style="padding:0;min-height:36px;" type="button">' +
          '<span>使用前须知与能力边界</span>' +
          '<span>' + (ui.showUsageGuide ? '▴' : '▾') + '</span>' +
        '</button>' +
        (ui.showUsageGuide
          ? '<ul style="margin:10px 0 0;padding-left:18px;font-size:13.5px;color:var(--text-sub);line-height:1.7;">' +
              '<li>识别和批改都在你的手机里完成，不接外部接口，也不会收集或上传学生信息。</li>' +
              '<li>只批选择、判断等客观题，不认涂卡；遇到手写潦草或涂卡卷，可直接用「无键盘点选快批」。</li>' +
              '<li>所有识别或导入结果默认处于「草稿」，须老师对着原件点「核对无误」后才计入正式分。</li>' +
              '<li>核心计分规则完全沿用原版 <code>assets/logic.js</code>，不编造读不出的字。</li>' +
            '</ul>'
          : '') +
      '</section>';

    bindClassEvents(container);
  }

  function bindClassEvents(container) {
    var toggleBatch = container.querySelector("#toggleBatchRosterBtn");
    if (toggleBatch) toggleBatch.onclick = function () { ui.showBatchRoster = !ui.showBatchRoster; render(); };

    var saveBatch = container.querySelector("#saveBatchRosterBtn");
    if (saveBatch) {
      saveBatch.onclick = function () {
        var ta = container.querySelector("#batchRosterTa");
        var lines = (ta ? ta.value : "").split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (!lines.length) { showToast("请先输入学生姓名"); return; }
        var added = ensureRosterNames(lines);
        ui.showBatchRoster = false;
        saveState();
        showToast("已新增 " + added + " 位学生（现共 " + state.roster.length + " 人）");
        render();
      };
    }

    var search = container.querySelector("#classSearchInput");
    if (search) search.oninput = function () { ui.classSearch = search.value; render(); };

    container.querySelectorAll("[data-del-roster]").forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-del-roster");
        state.roster = state.roster.filter(function (r) { return r.id !== id; });
        saveState();
        render();
      };
    });

    var exportBtn = container.querySelector("#exportBackupBtn");
    if (exportBtn) {
      exportBtn.onclick = function () {
        downloadBlob("批改小助手备份-" + todayStr() + ".json", JSON.stringify(state, null, 2), "application/json");
        showToast("已导出本地备份文件");
      };
    }

    var importInp = container.querySelector("#importBackupInput");
    if (importInp) {
      importInp.onchange = function () {
        readTextFile(importInp.files[0], function (txt) {
          try {
            var data = JSON.parse(txt);
            if (!data || !Array.isArray(data.subjects)) throw new Error("格式不对");
            state = data;
            saveState();
            showToast("备份已恢复");
            render();
          } catch (e) {
            showToast("备份文件格式不正确");
          }
        });
      };
    }

    var toggleGuide = container.querySelector("#toggleGuideBtn");
    if (toggleGuide) toggleGuide.onclick = function () { ui.showUsageGuide = !ui.showUsageGuide; render(); };
  }

  // ==================== 学科切换底部抽屉（替代 13 学科挤条 + prompt） ====================
  function openSubjectModal() {
    var extraUnadded = EXTRA_SUBJECTS.filter(function (s) { return state.subjects.indexOf(s) < 0; });
    var html =
      '<div class="modal-header">' +
        '<h3 class="modal-title">切换或管理学科</h3>' +
        '<button class="btn btn-ghost" id="closeModalBtn" type="button">关闭</button>' +
      '</div>' +
      '<div class="tag-bar" style="margin-bottom:14px;">' +
        state.subjects.map(function (s) {
          return '<button class="tag-chip ' + (s === state.currentSubject ? 'active' : '') + '" style="min-height:40px;padding:0 14px;font-size:14px;" data-pick-subj="' + esc(s) + '" type="button">' + esc(s) + '</button>';
        }).join("") +
      '</div>' +
      (extraUnadded.length
        ? '<p class="section-label">更多学科（点一下即可添加）</p><div class="tag-bar" style="margin-bottom:14px;">' +
            extraUnadded.map(function (s) {
              return '<button class="tag-chip" data-quick-add-subj="' + esc(s) + '" type="button">+ ' + esc(s) + '</button>';
            }).join("") +
          '</div>'
        : '') +
      '<div style="display:flex;gap:8px;margin-bottom:10px;">' +
        '<input id="customSubjInput" class="input" placeholder="自定义学科名，如：三(2)班语文" />' +
        '<button id="addCustomSubjBtn" class="btn btn-primary" type="button">添加</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;">' +
        '<input id="renameSubjInput" class="input" value="' + esc(state.currentSubject) + '" />' +
        '<button id="renameSubjBtn" class="btn btn-secondary" type="button">重命名当前</button>' +
      '</div>';

    openModal(html, function (sheet) {
      sheet.querySelector("#closeModalBtn").onclick = closeModal;
      sheet.querySelectorAll("[data-pick-subj]").forEach(function (b) {
        b.onclick = function () {
          state.currentSubject = b.getAttribute("data-pick-subj");
          ensureSubject(state.currentSubject);
          ui.activeEntryId = null;
          if (ui.keyPhotoUrl) { URL.revokeObjectURL(ui.keyPhotoUrl); ui.keyPhotoUrl = ""; }
          saveState();
          closeModal();
          render();
        };
      });
      sheet.querySelectorAll("[data-quick-add-subj]").forEach(function (b) {
        b.onclick = function () {
          var s = b.getAttribute("data-quick-add-subj");
          if (state.subjects.indexOf(s) < 0) state.subjects.push(s);
          state.currentSubject = s;
          ensureSubject(s);
          saveState();
          closeModal();
          showToast("已切换至 " + s);
          render();
        };
      });
      sheet.querySelector("#addCustomSubjBtn").onclick = function () {
        var name = sheet.querySelector("#customSubjInput").value.trim();
        if (!name) return;
        if (state.subjects.indexOf(name) < 0) state.subjects.push(name);
        state.currentSubject = name;
        ensureSubject(name);
        saveState();
        closeModal();
        showToast("已添加并切换至 " + name);
        render();
      };
      sheet.querySelector("#renameSubjBtn").onclick = function () {
        var newName = sheet.querySelector("#renameSubjInput").value.trim();
        var oldName = state.currentSubject;
        if (!newName || newName === oldName) { closeModal(); return; }
        if (state.subjects.indexOf(newName) >= 0) { showToast("这个学科名已经存在了"); return; }
        var idx = state.subjects.indexOf(oldName);
        if (idx >= 0) state.subjects[idx] = newName;
        state.bySubject[newName] = state.bySubject[oldName] || { quiz: createEmptyQuiz(newName), exams: [] };
        delete state.bySubject[oldName];
        state.currentSubject = newName;
        saveState();
        closeModal();
        showToast("已改名为 " + newName);
        render();
      };
    });
  }

  // 一键载入演示例子（方便猫耳 1 秒体验完整闭环）
  function loadDemoQuiz() {
    var quiz = curSubjData().quiz;
    quiz.title = todayStr() + " " + state.currentSubject + "第三单元小测";
    quiz.type = "小测";
    quiz.keyText = "ABCD对错";
    quiz.perQuestion = "1";
    quiz.customPoints = "";
    quiz.knowledgePoints = { 1: "拼音", 2: "字词", 3: "成语", 4: "古诗", 5: "病句", 6: "标点" };
    var demoEntries = [
      { id: uid("ent"), name: "张三", answers: ["A", "B", "C", "D", "对", "错"], verified: true },
      { id: uid("ent"), name: "李四", answers: ["A", "B", "C", "A", "对", "错"], verified: true },
      { id: uid("ent"), name: "王五", answers: ["A", "C", "C", "A", "对", "对"], verified: true },
      { id: uid("ent"), name: "赵六", answers: ["A", "B", "D", "A", "对", "错"], verified: true },
      { id: uid("ent"), name: "孙七", answers: ["A", "B", "C", "B", "错", "错"], verified: true },
      { id: uid("ent"), name: "周八", answers: ["A", "B", "C", "", "对", ""], verified: false }
    ];
    quiz.entries = demoEntries;
    ensureRosterNames(demoEntries.map(function (e) { return e.name; }));
    ui.activeEntryId = demoEntries[5].id; // 定位到未核对的周八，方便直接体验校对
    ui.gradeStep = 5;
    ui.resultSubTab = "papers";
    ui.allVerifiedDone = false;
    saveState();
    showToast("已载入演示测验（5人已核对 + 1人草稿待核对）");
    render();
  }

  function openCropModal(file, title, onConfirm) {
    var imgUrl = URL.createObjectURL(file);
    var html =
      '<div class="modal-header">' +
        '<h3 class="modal-title">' + esc(title || "框出答案区再识别") + '</h3>' +
        '<button class="btn btn-ghost" id="closeCropBtn" type="button">取消</button>' +
      '</div>' +
      '<p class="card-sub" style="margin-bottom:10px;">在图上<strong>按住拖动</strong>，只框住答案栏或成绩表（避开题干文字，识别准得多）。</p>' +
      '<div id="cropStage" class="crop-stage">' +
        '<img id="cropImg" src="' + imgUrl + '" alt="待裁剪原图" />' +
        '<div id="cropBox" class="crop-box hidden"></div>' +
      '</div>' +
      '<div class="btn-row">' +
        '<button id="cropWholeBtn" class="btn btn-secondary" type="button">直接整张识别</button>' +
        '<button id="cropConfirmBtn" class="btn btn-primary btn-grow" type="button">识别框选区域</button>' +
      '</div>';

    openModal(html, function (sheet) {
      var stage = sheet.querySelector("#cropStage");
      var img = sheet.querySelector("#cropImg");
      var box = sheet.querySelector("#cropBox");
      var rect = null; // { x, y, w, h } relative to stage
      var dragging = false;
      var startPt = null;

      function updateBoxDom() {
        if (!rect || rect.w < 12 || rect.h < 12) {
          box.classList.add("hidden");
          return;
        }
        box.classList.remove("hidden");
        box.style.left = rect.x + "px";
        box.style.top = rect.y + "px";
        box.style.width = rect.w + "px";
        box.style.height = rect.h + "px";
      }

      function initDefaultBox() {
        var sr = stage.getBoundingClientRect();
        var ir = img.getBoundingClientRect();
        if (!ir.width || !ir.height) return;
        var ox = ir.left - sr.left;
        var oy = ir.top - sr.top;
        rect = {
          x: ox + ir.width * 0.02,
          y: oy + ir.height * 0.04,
          w: ir.width * 0.96,
          h: ir.height * 0.92
        };
        updateBoxDom();
      }

      img.onload = initDefaultBox;
      if (img.complete) setTimeout(initDefaultBox, 30);

      function stagePoint(e) {
        var sr = stage.getBoundingClientRect();
        var ir = img.getBoundingClientRect();
        var minX = ir.left - sr.left;
        var minY = ir.top - sr.top;
        var maxX = minX + ir.width;
        var maxY = minY + ir.height;
        var cx = Math.max(minX, Math.min(maxX, e.clientX - sr.left));
        var cy = Math.max(minY, Math.min(maxY, e.clientY - sr.top));
        return { x: cx, y: cy };
      }

      stage.onpointerdown = function (e) {
        e.preventDefault();
        dragging = true;
        startPt = stagePoint(e);
        rect = { x: startPt.x, y: startPt.y, w: 0, h: 0 };
        updateBoxDom();
        if (stage.setPointerCapture) {
          try { stage.setPointerCapture(e.pointerId); } catch (err) {}
        }
      };

      stage.onpointermove = function (e) {
        if (!dragging || !startPt) return;
        var pt = stagePoint(e);
        rect = {
          x: Math.min(startPt.x, pt.x),
          y: Math.min(startPt.y, pt.y),
          w: Math.abs(pt.x - startPt.x),
          h: Math.abs(pt.y - startPt.y)
        };
        updateBoxDom();
      };

      stage.onpointerup = function () {
        dragging = false;
      };

      function cleanup() {
        URL.revokeObjectURL(imgUrl);
        closeModal();
      }

      sheet.querySelector("#closeCropBtn").onclick = cleanup;

      sheet.querySelector("#cropWholeBtn").onclick = function () {
        cleanup();
        onConfirm(file);
      };

      sheet.querySelector("#cropConfirmBtn").onclick = function () {
        var sr = stage.getBoundingClientRect();
        var ir = img.getBoundingClientRect();
        if (!rect || rect.w < 16 || rect.h < 16 || !img.naturalWidth || !ir.width) {
          cleanup();
          onConfirm(file);
          return;
        }
        var scaleX = img.naturalWidth / ir.width;
        var scaleY = img.naturalHeight / ir.height;
        var sx = Math.max(0, Math.round((rect.x - (ir.left - sr.left)) * scaleX));
        var sy = Math.max(0, Math.round((rect.y - (ir.top - sr.top)) * scaleY));
        var sw = Math.min(img.naturalWidth - sx, Math.round(rect.w * scaleX));
        var sh = Math.min(img.naturalHeight - sy, Math.round(rect.h * scaleY));
        if (sw < 16 || sh < 16) {
          cleanup();
          onConfirm(file);
          return;
        }
        var canvas = document.createElement("canvas");
        canvas.width = sw;
        canvas.height = sh;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        canvas.toBlob(function (blob) {
          cleanup();
          if (blob) {
            var cropped = new File([blob], "cropped.png", { type: "image/png" });
            onConfirm(cropped);
          } else {
            onConfirm(file);
          }
        }, "image/png");
      };
    });
  }

  function readTextFile(file, cb) {
    if (!file) return;
    if (window.LocalOcr && window.LocalOcr.readSpreadsheetOrText) {
      window.LocalOcr.readSpreadsheetOrText(file).then(function (txt) {
        cb(String(txt || ""));
      }).catch(function (err) {
        showToast((err && err.message) ? err.message : "文件读取失败");
      });
      return;
    }
    var reader = new FileReader();
    reader.onload = function () { cb(String(reader.result || "")); };
    reader.readAsText(file, "utf-8");
  }

  // ==================== 初始化绑定 ====================
  document.getElementById("subjectPickerBtn").onclick = openSubjectModal;
  document.querySelectorAll(".nav-btn").forEach(function (btn) {
    btn.onclick = function () {
      ui.activeTab = btn.getAttribute("data-tab");
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
  });

  render();
})();
