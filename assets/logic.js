/* 批改统计小助手：客观题批改和成绩统计。只根据老师给出的文字计算，不补造答案。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.XiaoZhuShou = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var TRUE_CHARS = { "对": 1, "√": 1, "✓": 1, "✔": 1, "T": 1, "Y": 1, "t": 1, "y": 1 };
  var FALSE_CHARS = { "错": 1, "×": 1, "✕": 1, "✗": 1, "F": 1, "N": 1, "f": 1, "n": 1 };
  var CHOICE = "ABCDEFGH";
  var SEP = /[\s,，.。、;；:：·\-—_/\\（）()[\]【】~～]/;
  var TOKEN_SRC = "正确|错误|对|错|是|否|[A-Ha-h]{1,8}|[Xx]|√|×|✓|✔|✗|✕|[TtFfYyNn]";
  var HEADER_WORDS = {
    "姓名": 1, "名字": 1, "学生": 1, "学生姓名": 1, "分数": 1, "成绩": 1, "得分": 1,
    "总分": 1, "学号": 1, "序号": 1, "编号": 1, "班级": 1, "备注": 1, "答案": 1,
    "选项": 1, "标准答案": 1, "正确答案": 1
  };

  function toHalfWidth(s) {
    return String(s == null ? "" : s).replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).replace(/\u3000/g, " ");
  }

  function formatNumber(n) {
    if (!Number.isFinite(n)) return "";
    var rounded = Math.round((n + Number.EPSILON) * 100) / 100;
    var text = rounded.toFixed(2);
    if (text.indexOf(".") >= 0) text = text.replace(/0+$/, "").replace(/\.$/, "");
    return text;
  }

  function roundScore(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function stripBom(s) {
    return String(s || "").replace(/^\uFEFF/, "");
  }

  function canonicalFromCompactChar(ch) {
    if (TRUE_CHARS[ch]) return { kind: "judgment", value: "对", raw: ch };
    if (FALSE_CHARS[ch]) return { kind: "judgment", value: "错", raw: ch };
    var upper = String(ch).toUpperCase();
    if (upper.length === 1 && CHOICE.indexOf(upper) >= 0) {
      return { kind: "choice", value: upper, raw: ch };
    }
    return null;
  }

  function normalizeToken(raw) {
    var s = toHalfWidth(raw).trim().replace(/^[（(]+|[)）]+$/g, "").replace(/\s+/g, "");
    if (!s) return { kind: "invalid", value: "", raw: String(raw == null ? "" : raw) };
    var upper = s.toUpperCase();
    var judgment = {
      "对": "对", "正确": "对", "√": "对", "✓": "对", "✔": "对", "是": "对", "T": "对", "Y": "对", "TRUE": "对",
      "错": "错", "错误": "错", "×": "错", "✕": "错", "✗": "错", "否": "错", "F": "错", "N": "错", "FALSE": "错"
    };
    if (judgment[s]) return { kind: "judgment", value: judgment[s], raw: String(raw) };
    if (judgment[upper]) return { kind: "judgment", value: judgment[upper], raw: String(raw) };
    if (/^[A-H]+$/.test(upper)) {
      var uniq = [];
      for (var i = 0; i < upper.length; i++) {
        if (uniq.indexOf(upper.charAt(i)) < 0) uniq.push(upper.charAt(i));
      }
      uniq.sort();
      return { kind: "choice", value: uniq.join(""), raw: String(raw) };
    }
    if (upper === "X") return { kind: "x", value: "X", raw: String(raw) };
    return { kind: "invalid", value: s, raw: String(raw) };
  }

  function parseCompact(text) {
    var chars = Array.from(toHalfWidth(text));
    var out = [];
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (SEP.test(ch)) continue;
      var item = canonicalFromCompactChar(ch);
      if (!item) return null;
      out.push(item);
    }
    return out.length ? out : null;
  }

  function looksLikeAnswers(text) {
    var body = parseAnswerBody(text);
    return !body.error;
  }

  function extractNumbered(text) {
    var patterns = [
      new RegExp("第\\s*(\\d+)\\s*题\\s*[:：\\.、．]?\\s*(" + TOKEN_SRC + ")", "g"),
      new RegExp("(\\d+)\\s*[\\.、．:：\\)）]\\s*(" + TOKEN_SRC + ")", "g"),
      new RegExp("(?:^|[\\s,，;；])(\\d+)\\s+(" + TOKEN_SRC + ")(?=$|[\\s,，;；])", "g")
    ];
    var found = [];
    var masked = text;
    patterns.forEach(function (pattern) {
      var re = new RegExp(pattern.source, "g");
      var match;
      var guard = 0;
      while ((match = re.exec(masked)) && guard < 800) {
        guard++;
        var n = Number(match[1]);
        var end = match.index + match[0].length;
        if (n > 0 && n <= 200) found.push({ n: n, token: match[2] });
        masked = masked.slice(0, match.index) + new Array(match[0].length + 1).join(" ") + masked.slice(end);
        re.lastIndex = end;
      }
    });
    return { found: found, leftover: masked };
  }

  function leftoverMeaningful(s) {
    var t = s.replace(/[\s,，.。、;；:：·\-—_/\\（）()[\]【】~～]/g, "");
    t = t.replace(/标准答案|正确答案|参考答案|答案|选项|题目|题/g, "");
    return t.trim();
  }

  function parseAnswerBody(text) {
    var t = toHalfWidth(stripBom(text)).trim();
    if (!t) return { error: "是空的。" };
    t = t.replace(/^(?:标准答案|正确答案|参考答案|答案)\s*[:：]?\s*/u, "").trim();
    if (!t) return { error: "是空的。" };
    var numbered = extractNumbered(t);
    if (numbered.found.length) {
      var byNumber = {};
      var notes = [];
      numbered.found.forEach(function (item) {
        if (byNumber[item.n]) notes.push("第 " + item.n + " 题写了多次，按最后一次计算。");
        byNumber[item.n] = normalizeToken(item.token);
      });
      var left = leftoverMeaningful(numbered.leftover);
      if (left) notes.push("有一部分没按题号认出来，已忽略：" + left.slice(0, 30));
      var order = Object.keys(byNumber).map(Number).sort(function (a, b) { return a - b; });
      return {
        mode: "numbered",
        byNumber: byNumber,
        list: order.map(function (n) { return byNumber[n]; }),
        warning: notes.join(" ")
      };
    }
    var compact = parseCompact(t);
    if (!compact) return { error: "请写成 ABCDAB，或 1.A 2.B 3.C。判断题可写对错或 √×。" };
    return { mode: "compact", byNumber: null, list: compact, warning: "" };
  }

  function tokenToKeyQuestion(n, tok) {
    if (!tok || tok.kind === "invalid") {
      return { error: "标准答案第 " + n + " 题没看懂" + (tok && tok.raw ? "：「" + tok.raw + "」。" : "。") };
    }
    if (tok.kind === "x") return { n: n, kind: "choice", value: "X", raw: tok.raw || "X" };
    if (tok.kind === "judgment" || tok.kind === "choice") {
      return { n: n, kind: tok.kind, value: tok.value, raw: tok.raw || tok.value };
    }
    return { error: "标准答案第 " + n + " 题没看懂。" };
  }

  function parseAnswerKey(text) {
    if (!stripBom(text).trim()) return { error: "请先填写标准答案。", questions: [] };
    var body = parseAnswerBody(text);
    if (body.error) return { error: "标准答案没看懂。" + body.error, questions: [] };
    var questions = [];
    if (body.mode === "numbered") {
      var nums = Object.keys(body.byNumber).map(Number).sort(function (a, b) { return a - b; });
      for (var i = 0; i < nums.length; i++) {
        var q = tokenToKeyQuestion(nums[i], body.byNumber[nums[i]]);
        if (q.error) return { error: q.error, questions: [] };
        questions.push(q);
      }
    } else {
      for (var j = 0; j < body.list.length; j++) {
        var q2 = tokenToKeyQuestion(j + 1, body.list[j]);
        if (q2.error) return { error: q2.error, questions: [] };
        questions.push(q2);
      }
    }
    if (!questions.length) return { error: "请先填写标准答案。", questions: [] };
    var warning = body.warning || "";
    for (var k = 1; k < questions.length; k++) {
      if (questions[k].n !== questions[k - 1].n + 1) {
        warning += (warning ? " " : "") + "题号不连续。没写题号的学生答案会按顺序对应。";
        break;
      }
    }
    return { questions: questions, warning: warning };
  }

  function previewKey(text, perQuestion, customPoints) {
    var key = parseAnswerKey(text);
    if (!key.questions.length) return { ok: false, error: key.error || "请先填写标准答案。" };
    var points;
    try {
      points = resolvePoints(key.questions, perQuestion == null ? 1 : perQuestion, customPoints);
    } catch (err) {
      return { ok: false, error: err.message, questions: key.questions };
    }
    var total = points.reduce(function (sum, n) { return sum + n; }, 0);
    return {
      ok: true,
      count: key.questions.length,
      total: total,
      labels: key.questions.map(function (q) { return q.value; }),
      warning: key.warning || "",
      error: key.error && !key.questions.length ? key.error : ""
    };
  }

  function resolvePoints(questions, perQuestion, customText) {
    var n = questions.length;
    var custom = customText == null ? "" : String(customText).trim();
    if (custom) {
      var parts = custom.split(/[,，\s]+/).filter(Boolean).map(Number);
      if (!parts.length || parts.some(function (p) { return !Number.isFinite(p) || p < 0; })) {
        throw new Error("各题分值里有看不懂的内容。请用数字，用空格或逗号分开。");
      }
      if (parts.length === 1) {
        if (parts[0] <= 0) throw new Error("分值要大于 0。");
        return fill(n, parts[0]);
      }
      if (parts.length !== n) {
        throw new Error("标准答案有 " + n + " 题，各题分值写了 " + parts.length + " 个。请写 " + n + " 个数字，或只写一个数。");
      }
      if (parts.reduce(function (a, b) { return a + b; }, 0) <= 0) throw new Error("总分要大于 0。");
      return parts;
    }
    var each = Number(perQuestion);
    if (!Number.isFinite(each) || each <= 0) throw new Error("每题分值请填大于 0 的数字。");
    return fill(n, each);
  }

  function fill(n, value) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(value);
    return out;
  }

  function isIgnorableHeader(line) {
    var parts = toHalfWidth(line).trim().split(/[\s,，\t:：]+/).filter(Boolean);
    if (parts.length < 2) return false;
    if (parts.every(function (p) { return HEADER_WORDS[p]; })) return true;
    if (HEADER_WORDS[parts[0]] && parts.slice(1).every(function (p) { return /^\d+$/.test(p) || HEADER_WORDS[p]; })) return true;
    return false;
  }

  function looksLikeName(line) {
    var t = toHalfWidth(line).trim();
    if (!t || t.length > 20) return false;
    if (isIgnorableHeader(t)) return false;
    if (/[,，;；:：]/.test(t)) return false;
    return /^[\u4e00-\u9fffA-Za-z·.\s]{1,20}$/.test(t) && /[\u4e00-\u9fffA-Za-z]/.test(t);
  }

  function cleanName(name) {
    return toHalfWidth(name).trim().replace(/[:：,，\s]+$/g, "").replace(/\s+/g, " ");
  }

  function splitCsvLine(line, delim) {
    var out = [];
    var cur = "";
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (line.charAt(i + 1) === '"') { cur += '"'; i++; }
          else inQuotes = false;
        } else cur += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === delim) { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  function trimTrailingEmpty(cells) {
    var copy = cells.slice();
    while (copy.length && !String(copy[copy.length - 1]).trim()) copy.pop();
    return copy;
  }

  function detectDelimiter(text) {
    var lines = text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).slice(0, 12);
    if (!lines.length) return null;
    var candidates = [",", "\t", "，", ";"];
    var best = null;
    var bestScore = 0;
    candidates.forEach(function (delim) {
      var counts = lines.map(function (line) { return trimTrailingEmpty(splitCsvLine(line, delim)).length; });
      var wide = counts.filter(function (n) { return n >= 3; }).length;
      if (wide >= Math.max(1, Math.ceil(lines.length * 0.6))) {
        var score = wide * 10 + Math.max.apply(null, counts);
        if (score > bestScore) { bestScore = score; best = delim; }
      }
    });
    return best;
  }

  function parseDelimited(text, delim) {
    return text.split(/\r?\n/).map(function (line) {
      if (!line.trim()) return null;
      return trimTrailingEmpty(splitCsvLine(line.replace(/\r$/, ""), delim)).map(function (cell) { return cell.trim(); });
    }).filter(Boolean);
  }

  function findNumberedStart(text) {
    var patterns = [
      /第\s*\d+\s*题/,
      new RegExp("\\d+\\s*[\\.、．:：\\)）]\\s*(?:" + TOKEN_SRC + ")"),
      new RegExp("(?:^|\\s)\\d+\\s+(?:" + TOKEN_SRC + ")")
    ];
    var best = -1;
    for (var i = 0; i < patterns.length; i++) {
      var match = patterns[i].exec(text);
      if (match && (best < 0 || match.index < best)) best = match.index;
    }
    return best;
  }

  function acceptableName(name) {
    if (!name || name.length > 20 || HEADER_WORDS[name]) return false;
    if (/^[\u4e00-\u9fff]{1,6}$/.test(name)) {
      if (name.length > 4 && /[的了把请是不在和或与]/.test(name)) return false;
      return true;
    }
    if (/^[\u4e00-\u9fff]{1,6}[·.][\u4e00-\u9fff]{1,6}$/.test(name)) return true;
    if (/^[A-Za-z][A-Za-z .·]{0,19}$/.test(name)) {
      return Array.from(name).some(function (ch) {
        return /[A-Za-z]/.test(ch) && !canonicalFromCompactChar(ch);
      });
    }
    return false;
  }

  function peelCompact(text) {
    var t = text.trim();
    var separated = t.match(/^(.+?)[\s:：,，]+(.+)$/);
    if (separated) {
      var name = cleanName(separated[1]);
      var suffix = separated[2].trim();
      if (acceptableName(name) && parseCompact(suffix) && !looksLikeAnswers(name)) {
        return { kind: "pair", name: name, answerText: suffix };
      }
    }
    var stuck = t.match(/^([\u4e00-\u9fff]{1,6})([A-Ha-h对错√×✓✔✗✕TFYNtfyn]+)$/);
    if (stuck && acceptableName(stuck[1]) && parseCompact(stuck[2])) {
      return { kind: "pair", name: stuck[1], answerText: stuck[2] };
    }
    if (parseCompact(t)) return { kind: "answers", answerText: t };
    return null;
  }

  function splitStudentLine(line) {
    var t = toHalfWidth(line).trim();
    if (!t) return { kind: "blank" };
    if (isIgnorableHeader(t)) return { kind: "header" };
    if (/[,，\t]/.test(t)) {
      var delim = t.indexOf("\t") >= 0 ? "\t" : (t.indexOf("，") >= 0 && t.indexOf(",") < 0 ? "，" : ",");
      var cells = trimTrailingEmpty(splitCsvLine(t, delim));
      if (cells.length >= 3) {
        var name = cleanName(cells[0]);
        var rest = cells.slice(1);
        if (isIgnorableHeader([name].concat(rest).join(" "))) return { kind: "header" };
        return { kind: "wide", name: name, cells: rest };
      }
      if (cells.length === 2) {
        var answerText = cells[1].trim();
        if (HEADER_WORDS[cleanName(cells[0])] && !looksLikeAnswers(answerText)) return { kind: "header" };
        if (looksLikeAnswers(answerText)) return { kind: "pair", name: cleanName(cells[0]), answerText: answerText };
      }
    }
    var withoutLabel = t.replace(/^(?:标准答案|正确答案|参考答案|答案)\s*[:：]?\s*/u, "").trim();
    if (withoutLabel && withoutLabel !== t && looksLikeAnswers(withoutLabel)) {
      return { kind: "answers", answerText: withoutLabel };
    }
    var start = findNumberedStart(t);
    if (start > 0) {
      var namePart = cleanName(t.slice(0, start));
      var answerPart = t.slice(start).trim();
      if (namePart && looksLikeAnswers(answerPart)) return { kind: "pair", name: namePart, answerText: answerPart };
    }
    if (start === 0 && looksLikeAnswers(t)) return { kind: "answers", answerText: t };
    var peeled = peelCompact(t);
    if (peeled) return peeled;
    if (looksLikeName(t)) return { kind: "name", name: cleanName(t) };
    return { kind: "bad", line: line.trim() };
  }

  function cellAnswer(cell, index) {
    var value = String(cell || "").trim();
    if (!value) return { n: index + 1, tok: null };
    var numbered = extractNumbered(value);
    if (numbered.found.length === 1 && !leftoverMeaningful(numbered.leftover)) {
      return { n: numbered.found[0].n, tok: normalizeToken(numbered.found[0].token) };
    }
    return { n: index + 1, tok: normalizeToken(value) };
  }

  function studentFromWide(name, cells) {
    var byNumber = {};
    var list = [];
    var notes = [];
    cells.forEach(function (cell, index) {
      var item = cellAnswer(cell, index);
      list.push(item.tok);
      if (!item.tok) return;
      if (byNumber[item.n]) notes.push("第 " + item.n + " 题写了多次，按最后一次计算。");
      byNumber[item.n] = item.tok;
    });
    return { name: name, mode: "numbered", byNumber: byNumber, list: list, warning: notes.join(" ") };
  }

  function studentFromBody(name, body) {
    return {
      name: name,
      mode: body.mode,
      byNumber: body.byNumber || {},
      list: body.list,
      warning: body.warning || ""
    };
  }

  function studentsFromAnswerRows(rows) {
    var students = [];
    var errors = [];
    var warnings = [];
    var start = 0;
    if (rows.length && isIgnorableHeader(rows[0].join(" "))) start = 1;
    for (var i = start; i < rows.length; i++) {
      var row = rows[i];
      if (!row.some(function (cell) { return String(cell).trim(); })) continue;
      var name = cleanName(row[0] || "");
      var rest = row.slice(1);
      if (!name && rest.length === 1 && looksLikeAnswers(rest[0])) {
        var only = parseAnswerBody(rest[0]);
        if (!only.error) students.push(studentFromBody("", only));
        else errors.push("第 " + (i + 1) + " 行没看懂，已跳过。");
        continue;
      }
      if (rest.length >= 2) {
        if (!name) name = "";
        students.push(studentFromWide(name, rest));
        continue;
      }
      var blob = rest.join(" ").trim();
      if (!blob) {
        errors.push("「" + (name || "第 " + (i + 1) + " 行") + "」没有答案，已跳过。");
        continue;
      }
      var body = parseAnswerBody(blob);
      if (body.error) errors.push((name || "第 " + (i + 1) + " 行") + "：" + body.error);
      else students.push(studentFromBody(name, body));
    }
    return finishStudents(students, warnings, errors);
  }

  function finishStudents(students, warnings, errors) {
    var unnamed = 0;
    students.forEach(function (student) {
      if (!student.name) {
        unnamed += 1;
        student.name = "学生" + unnamed;
        student.autoNamed = true;
      }
    });
    if (unnamed) warnings.push("有 " + unnamed + " 份答案没有姓名，已按顺序编成学生1、学生2。需要姓名时写成：张三 ABCD");
    var seen = {};
    students.forEach(function (student) { seen[student.name] = (seen[student.name] || 0) + 1; });
    Object.keys(seen).forEach(function (name) {
      if (seen[name] > 1) warnings.push("姓名「" + name + "」出现了 " + seen[name] + " 次，两份都保留，请老师区分。");
    });
    return { students: students, warnings: warnings, errors: errors };
  }

  function parseStudentDocument(text) {
    var raw = stripBom(text);
    if (!raw.trim()) return { students: [], warnings: [], errors: [], error: "请先填写学生答案。" };
    var delim = detectDelimiter(raw);
    if (delim) return studentsFromAnswerRows(parseDelimited(raw, delim));
    var students = [];
    var warnings = [];
    var errors = [];
    var current = null;
    function flush() {
      if (!current) return;
      if (!current.parts.length) errors.push("「" + (current.name || "未写姓名") + "」下面没有答案，已跳过。");
      else {
        var texts = current.parts.map(function (part) { return part.answerText; });
        var body = parseAnswerBody(texts.join("\n"));
        if (body.error) errors.push((current.name || "一份答案") + "：" + body.error);
        else students.push(studentFromBody(current.name, body));
      }
      current = null;
    }
    raw.split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) { flush(); return; }
      var part = splitStudentLine(line);
      if (part.kind === "blank" || part.kind === "header") return;
      if (part.kind === "bad") {
        flush();
        errors.push("这一行没看懂，已跳过：" + part.line);
        return;
      }
      if (part.kind === "name") {
        flush();
        current = { name: part.name, parts: [] };
        return;
      }
      if (part.kind === "wide") {
        flush();
        students.push(studentFromWide(part.name, part.cells));
        return;
      }
      if (part.kind === "pair") {
        flush();
        var pairBody = parseAnswerBody(part.answerText);
        if (pairBody.error) errors.push(part.name + "：" + pairBody.error);
        else students.push(studentFromBody(part.name, pairBody));
        return;
      }
      if (part.kind === "answers") {
        if (current) current.parts.push(part);
        else {
          var alone = parseAnswerBody(part.answerText);
          if (alone.error) errors.push(alone.error);
          else students.push(studentFromBody("", alone));
        }
      }
    });
    flush();
    students = students.filter(function (student) { return student && !student.error; });
    return finishStudents(students, warnings, errors);
  }

  function displayToken(tok) {
    if (!tok) return "未作答";
    if (tok.kind === "invalid") return "无法识别（" + (tok.value || tok.raw || "空") + "）";
    if (tok.kind === "judgment") return tok.value;
    if (tok.kind === "x") return "X";
    return tok.value;
  }

  function sameAnswer(question, tok) {
    if (!tok) return false;
    if (question.kind === "judgment") {
      if (tok.kind === "judgment") return tok.value === question.value;
      if (tok.kind === "x" && question.value === "错") return true;
      return false;
    }
    if (tok.kind === "choice" && tok.value === question.value) return true;
    if (tok.kind === "x" && question.value === "X") return true;
    return false;
  }

  function answerFor(student, question, index) {
    if (student.mode === "compact") return student.list[index] || null;
    return (student.byNumber && student.byNumber[question.n]) || null;
  }

  function gradeStudents(key, parsed, points) {
    var totalPoints = points.reduce(function (sum, n) { return sum + n; }, 0);
    var keyNumbers = {};
    key.questions.forEach(function (q) { keyNumbers[q.n] = true; });
    var warnings = (parsed.warnings || []).slice();
    if (key.warning) warnings.unshift(key.warning);
    var wrongBuckets = key.questions.map(function () { return {}; });
    var students = parsed.students.map(function (student) {
      var earned = 0;
      var wrongs = [];
      key.questions.forEach(function (question, index) {
        var tok = answerFor(student, question, index);
        var correct = sameAnswer(question, tok);
        if (correct) earned += points[index];
        else {
          var got = displayToken(tok);
          wrongs.push({ n: question.n, correct: question.value, got: got });
          wrongBuckets[index][got] = (wrongBuckets[index][got] || 0) + 1;
        }
      });
      if (student.mode === "compact" && student.list.length > key.questions.length) {
        warnings.push(student.name + " 多写了 " + (student.list.length - key.questions.length) + " 个答案，多出来的不会计分。");
      }
      if (student.mode === "numbered") {
        Object.keys(student.byNumber).forEach(function (n) {
          if (!keyNumbers[Number(n)]) warnings.push(student.name + " 写了第 " + n + " 题，标准答案里没有，这题不会计分。");
        });
      }
      if (student.warning) warnings.push(student.name + "：" + student.warning);
      return {
        name: student.name,
        autoNamed: !!student.autoNamed,
        earned: earned,
        total: totalPoints,
        correctCount: key.questions.length - wrongs.length,
        wrongs: wrongs
      };
    });
    var classSize = students.length;
    var earnedSum = students.reduce(function (sum, student) { return sum + student.earned; }, 0);
    var common = [];
    key.questions.forEach(function (question, index) {
      var bucket = wrongBuckets[index];
      var labels = Object.keys(bucket);
      if (!labels.length) return;
      var wrongCount = labels.reduce(function (sum, label) { return sum + bucket[label]; }, 0);
      var maxCount = Math.max.apply(null, labels.map(function (label) { return bucket[label]; }));
      var top = labels.filter(function (label) { return bucket[label] === maxCount; })
        .map(function (label) { return { label: label, count: bucket[label] }; })
        .sort(function (a, b) { return a.label < b.label ? -1 : 1; });
      common.push({
        n: question.n,
        correct: question.value,
        wrongCount: wrongCount,
        correctCount: classSize - wrongCount,
        classSize: classSize,
        top: top
      });
    });
    common.sort(function (a, b) { return b.wrongCount - a.wrongCount || a.n - b.n; });
    return {
      ok: true,
      questionCount: key.questions.length,
      totalPoints: totalPoints,
      points: points,
      classSize: classSize,
      averageEarned: classSize ? earnedSum / classSize : 0,
      students: students,
      common: common,
      warnings: warnings.filter(Boolean),
      errors: parsed.errors || []
    };
  }

  function gradeAll(keyText, studentText, options) {
    options = options || {};
    var key = parseAnswerKey(keyText);
    if (!key.questions.length) return { ok: false, error: key.error || "请先填写标准答案。" };
    var parsed = parseStudentDocument(studentText);
    if (!parsed.students.length) {
      var hint = "";
      var asScores = parseScoreDocument(studentText);
      if (asScores.rows && asScores.rows.length) hint = "这些内容更像成绩。请改用「成绩统计」。";
      var first = parsed.error || (parsed.errors && parsed.errors[0]) || "没有识别到学生答案。一行写一个学生，例如：张三 ABCDAB";
      return { ok: false, error: first + (hint ? " " + hint : ""), errors: parsed.errors || [] };
    }
    var points;
    try {
      points = resolvePoints(key.questions, options.perQuestion == null ? 1 : options.perQuestion, options.customPoints);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    return gradeStudents(key, parsed, points);
  }

  function joinName(parts) {
    if (!parts.length) return "";
    var cjk = parts.every(function (p) { return /[\u4e00-\u9fff]/.test(p); });
    return cjk ? parts.join("") : parts.join(" ");
  }

  function parseScoreLine(line) {
    var t = toHalfWidth(line).trim().replace(/%\s*$/g, "").replace(/分\s*$/g, "").trim();
    if (!t || isIgnorableHeader(t)) return null;
    if (/-\s*\d+(?:\.\d+)?\s*$/.test(t)) {
      var negative = t.match(/^(.*?)-\s*(\d+(?:\.\d+)?)\s*$/);
      if (negative && /[\u4e00-\u9fffA-Za-z]/.test(negative[1])) {
        var negativeName = cleanName(negative[1]);
        if (negativeName) return { name: negativeName, score: -Number(negative[2]), warning: "" };
      }
      return null;
    }
    var parts = t.split(/[\s,，\t:：]+/).filter(Boolean).map(function (p) { return p.replace(/(?:分|%)$/g, ""); }).filter(Boolean);
    if (parts.length < 2) return parseScoreNoSpace(t);
    var scoreIndex = -1;
    for (var i = parts.length - 1; i >= 0; i--) {
      if (/^\d+(?:\.\d+)?$/.test(parts[i])) { scoreIndex = i; break; }
    }
    if (scoreIndex <= 0) return parseScoreNoSpace(t);
    var score = Number(parts[scoreIndex]);
    var nameParts = parts.slice(0, scoreIndex).filter(function (p) { return !/^\d+(?:\.\d+)?$/.test(p); });
    var name = cleanName(joinName(nameParts));
    if (!name || HEADER_WORDS[name]) return null;
    var numbers = parts.filter(function (p) { return /^\d+(?:\.\d+)?$/.test(p); });
    var warning = "";
    var idAndScore = numbers.length === 2 && /^\d+$/.test(parts[0]) && /[\u4e00-\u9fffA-Za-z]/.test(name);
    if (numbers.length > 1 && !idAndScore) warning = "这一行有多个数字，按最后一个 " + formatNumber(score) + " 分计算，请核对：" + line.trim();
    return { name: name, score: score, warning: warning };
  }

  function parseScoreNoSpace(t) {
    if (/-\s*\d/.test(t)) return null;
    var match = t.match(/^(.+?)(\d+(?:\.\d+)?)$/);
    if (!match || !/[\u4e00-\u9fff]/.test(match[1])) return null;
    var name = cleanName(match[1]);
    if (!name || HEADER_WORDS[name]) return null;
    return { name: name, score: Number(match[2]), warning: "" };
  }

  function duplicateWarnings(rows, label) {
    var seen = {};
    rows.forEach(function (row) { seen[row.name] = (seen[row.name] || 0) + 1; });
    var warnings = [];
    Object.keys(seen).forEach(function (name) {
      if (seen[name] > 1) warnings.push(label + "「" + name + "」出现了 " + seen[name] + " 次，都保留，请老师区分。");
    });
    return warnings;
  }

  function parseScoreDocument(text) {
    var raw = stripBom(text).trim();
    if (!raw) return { rows: [], errors: [], warnings: [], error: "请先粘贴或导入成绩。例如：张三 96" };
    var rows = [];
    var errors = [];
    var warnings = [];
    raw.split(/\r?\n/).forEach(function (line, index) {
      if (!line.trim() || isIgnorableHeader(line)) return;
      var row = parseScoreLine(line);
      if (!row) {
        errors.push("第 " + (index + 1) + " 行没看懂，已跳过：" + line.trim());
        return;
      }
      if (row.score < 0) {
        errors.push("第 " + (index + 1) + " 行分数是负数，已跳过：" + line.trim());
        return;
      }
      if (row.score > 1000) {
        errors.push("第 " + (index + 1) + " 行数字太大，不像分数，已跳过：" + line.trim());
        return;
      }
      if (row.warning) warnings.push(row.warning);
      rows.push({ name: row.name, score: roundScore(row.score) });
    });
    warnings = warnings.concat(duplicateWarnings(rows, "姓名"));
    if (!rows.length) {
      return { rows: [], errors: errors, warnings: warnings, error: "没有识别到成绩。请一行写一个学生，例如：张三 96" };
    }
    if (rows.some(function (row) { return row.score > 150; })) {
      warnings.push("有分数超过 150。如果满分不是这么高，请核对是不是认错了。");
    }
    return { rows: rows, errors: errors, warnings: warnings };
  }

  function summarize(rows, passLine) {
    var scores = rows.map(function (row) { return row.score; });
    var sum = scores.reduce(function (a, b) { return a + b; }, 0);
    var sorted = rows.map(function (row, index) { return { name: row.name, score: row.score, index: index }; });
    sorted.sort(function (a, b) { return b.score - a.score || a.index - b.index; });
    var rank = 1;
    var ranked = sorted.map(function (row, index) {
      if (index > 0 && row.score < sorted[index - 1].score - 1e-9) rank = index + 1;
      return { rank: rank, name: row.name, score: row.score };
    });
    var passCount = rows.filter(function (row) { return row.score + 1e-9 >= passLine; }).length;
    return {
      count: rows.length,
      average: sum / rows.length,
      high: Math.max.apply(null, scores),
      low: Math.min.apply(null, scores),
      ranked: ranked,
      passCount: passCount,
      failCount: rows.length - passCount,
      passLine: passLine
    };
  }

  function statsAll(text, passLine) {
    var parsed = parseScoreDocument(text);
    if (!parsed.rows.length) {
      var hint = "";
      var students = parseStudentDocument(text);
      if (students.students && students.students.length) hint = "这些内容更像选择题答案。请改用「批改客观题」，并先填写标准答案。";
      return { ok: false, error: (parsed.error || "没有识别到成绩。") + (hint ? " " + hint : ""), errors: parsed.errors || [] };
    }
    var line = passLine == null || passLine === "" ? 60 : Number(passLine);
    if (!Number.isFinite(line) || line < 0) return { ok: false, error: "及格线请填一个不小于 0 的数字。" };
    var summary = summarize(parsed.rows, line);
    summary.ok = true;
    summary.warnings = parsed.warnings || [];
    summary.errors = parsed.errors || [];
    return summary;
  }

  function formatGradePlain(result) {
    var lines = [];
    lines.push("客观题批改初稿（请老师核对后再发给学生或上交）");
    lines.push("人数：" + result.classSize);
    lines.push("题数：" + result.questionCount);
    lines.push("满分：" + formatNumber(result.totalPoints));
    if (result.points && result.points.some(function (p) { return p !== result.points[0]; })) {
      lines.push("各题分值：" + result.points.map(formatNumber).join(" "));
    }
    lines.push("平均得分：" + formatNumber(result.averageEarned) + " / " + formatNumber(result.totalPoints));
    lines.push("平均正确率：" + formatNumber(result.averageEarned / result.totalPoints * 100) + "%");
    lines.push("");
    lines.push("每个人：");
    result.students.forEach(function (student) {
      var detail = student.wrongs.length ? student.wrongs.map(function (wrong) {
        return "第" + wrong.n + "题 答" + wrong.got + "（正确答案" + wrong.correct + "）";
      }).join("；") : "全对";
      lines.push(student.name + "  " + formatNumber(student.earned) + "/" + formatNumber(student.total) + "  " + detail);
    });
    lines.push("");
    lines.push("最容易错的题：");
    if (!result.common.length) lines.push("没有错题。");
    else result.common.forEach(function (item) {
      var top = item.top.map(function (entry) { return entry.label + "（" + entry.count + "人）"; }).join("、");
      lines.push("第" + item.n + "题 错" + item.wrongCount + "人 正确答案" + item.correct + " 最常见错答：" + top);
    });
    if (result.errors && result.errors.length) {
      lines.push("");
      lines.push("这些内容没有算进去：");
      result.errors.forEach(function (error) { lines.push(error); });
    }
    if (result.warnings && result.warnings.length) {
      lines.push("");
      result.warnings.forEach(function (warning) { lines.push("注意：" + warning); });
    }
    lines.push("");
    lines.push("只批客观题。主观题请老师自己批。这是初稿，请核对。");
    return lines.join("\n");
  }

  function formatScorePlain(result) {
    var lines = [];
    lines.push("成绩统计（请老师核对后再上交或发给家长）");
    lines.push("人数：" + result.count);
    lines.push("平均分：" + formatNumber(result.average));
    lines.push("最高分：" + formatNumber(result.high));
    lines.push("最低分：" + formatNumber(result.low));
    lines.push("及格线：" + formatNumber(result.passLine) + "    及格 " + result.passCount + " 人    不及格 " + result.failCount + " 人");
    lines.push("");
    lines.push("名次  姓名  分数");
    result.ranked.forEach(function (row) {
      lines.push(String(row.rank) + "  " + row.name + "  " + formatNumber(row.score));
    });
    if (result.errors && result.errors.length) {
      lines.push("");
      lines.push("这些行没有算进去：");
      result.errors.forEach(function (error) { lines.push(error); });
    }
    if (result.warnings && result.warnings.length) {
      lines.push("");
      result.warnings.forEach(function (warning) { lines.push("注意：" + warning); });
    }
    lines.push("");
    lines.push("分数相同则名次相同。这是根据老师录入的分数计算的。");
    return lines.join("\n");
  }

  function csvCell(value) {
    var text = String(value);
    if (/[",\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function scoresToCsv(result) {
    var lines = [[ "名次", "姓名", "分数" ].join(",")];
    result.ranked.forEach(function (row) {
      lines.push([row.rank, csvCell(row.name), formatNumber(row.score)].join(","));
    });
    lines.push("");
    lines.push("人数," + result.count);
    lines.push("平均分," + formatNumber(result.average));
    lines.push("最高分," + formatNumber(result.high));
    lines.push("最低分," + formatNumber(result.low));
    lines.push("及格线," + result.passLine);
    lines.push("及格人数," + result.passCount);
    lines.push("不及格人数," + result.failCount);
    return lines.join("\r\n");
  }

  function decodeXml(s) {
    return String(s)
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
  }

  function colToIndex(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }

  function parseSharedStrings(xml) {
    if (!xml) return [];
    var cleaned = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").replace(/<phoneticPr\b[^>]*\/>/g, "");
    var out = [];
    var blocks = cleaned.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || [];
    blocks.forEach(function (block) {
      var texts = [];
      var re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      var match;
      while ((match = re.exec(block))) texts.push(decodeXml(match[1]));
      out.push(texts.join(""));
    });
    return out;
  }

  function parseSheetXml(xml, shared) {
    var grid = [];
    function ensure(row, col) {
      while (grid.length <= row) grid.push([]);
      while (grid[row].length <= col) grid[row].push("");
    }
    var re = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    var match;
    while ((match = re.exec(xml))) {
      var attrs = match[1];
      var body = match[2] || "";
      var ref = attrs.match(/\br="([A-Z]+)(\d+)"/);
      if (!ref) continue;
      var col = colToIndex(ref[1]);
      var row = Number(ref[2]) - 1;
      var type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
      var value = "";
      if (type === "inlineStr") {
        var texts = [];
        var tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        var found;
        while ((found = tre.exec(body))) texts.push(decodeXml(found[1]));
        value = texts.join("");
      } else if (type === "s") {
        var indexMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        var index = indexMatch ? Number(indexMatch[1]) : -1;
        value = index >= 0 && shared[index] != null ? shared[index] : "";
      } else if (type === "b") value = "";
      else {
        var raw = body.match(/<v>([\s\S]*?)<\/v>/);
        value = raw ? decodeXml(raw[1]) : "";
      }
      ensure(row, col);
      grid[row][col] = value;
    }
    return grid.filter(function (row) { return row.some(function (cell) { return String(cell).trim(); }); });
  }

  function rowsFromXlsxXmlMap(fileMap) {
    var workbook = fileMap["xl/workbook.xml"] || "";
    var rels = fileMap["xl/_rels/workbook.xml.rels"] || "";
    var sheetPath = "xl/worksheets/sheet1.xml";
    var sheetTag = workbook.match(/<sheet\b[^>]*>/);
    var rid = sheetTag ? ((sheetTag[0].match(/\br:id="([^"]+)"/) || [])[1] || "") : "";
    if (rid && rels) {
      var rel = rels.match(new RegExp('<Relationship\\b[^>]*Id="' + rid + '"[^>]*>'));
      var target = rel ? ((rel[0].match(/\bTarget="([^"]+)"/) || [])[1] || "") : "";
      if (!target) {
        var rel2 = rels.match(new RegExp('<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="' + rid + '"'));
        target = rel2 ? rel2[1] : "";
      }
      if (target) {
        target = target.replace(/^\//, "");
        if (target.indexOf("xl/") === 0) sheetPath = target;
        else if (target.indexOf("worksheets/") === 0) sheetPath = "xl/" + target;
        else sheetPath = "xl/" + target;
      }
    }
    var shared = parseSharedStrings(fileMap["xl/sharedStrings.xml"] || "");
    var sheet = fileMap[sheetPath] || fileMap["xl/worksheets/sheet1.xml"] || "";
    if (!sheet) throw new Error("这个表格里没有找到工作表。请另存为 csv 再导入。");
    return parseSheetXml(sheet, shared);
  }

  function rowsToText(rows) {
    return rows.map(function (row) {
      return row.map(function (cell) { return String(cell == null ? "" : cell).trim(); }).join("\t").replace(/\t+$/g, "");
    }).filter(function (line) { return line.trim(); }).join("\n");
  }

  function ocrCouldBeAnswers(text) {
    if (parseAnswerKey(text).questions.length) return true;
    var students = parseStudentDocument(text);
    return !!(students.students && students.students.length);
  }

  function ocrCouldBeScores(text) {
    var scores = parseScoreDocument(text);
    return !!(scores.rows && scores.rows.length);
  }

  return {
    formatNumber: formatNumber,
    parseAnswerKey: parseAnswerKey,
    previewKey: previewKey,
    parseStudentDocument: parseStudentDocument,
    parseScoreDocument: parseScoreDocument,
    gradeAll: gradeAll,
    statsAll: statsAll,
    formatGradePlain: formatGradePlain,
    formatScorePlain: formatScorePlain,
    scoresToCsv: scoresToCsv,
    rowsFromXlsxXmlMap: rowsFromXlsxXmlMap,
    rowsToText: rowsToText,
    ocrCouldBeAnswers: ocrCouldBeAnswers,
    ocrCouldBeScores: ocrCouldBeScores,
    isIgnorableHeader: isIgnorableHeader
  };
});
