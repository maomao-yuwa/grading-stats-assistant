/* 在后台线程跑本地识别。不会上传照片。 */
/* global ort, GradeOcr */
importScripts("../vendor/ort/ort.wasm.min.js", "engine.js");

var engine = null;

function progress(message) {
  self.postMessage({ type: "progress", message: message });
}

async function loadFile(url, kind) {
  var res = await fetch(url);
  if (!res.ok) throw new Error("识别模型没有加载成功。请检查网络后再试，或改成粘贴、输入。");
  var total = Number(res.headers.get("content-length") || 0);
  if (!res.body || !total) return await res.arrayBuffer();
  var reader = res.body.getReader();
  var chunks = [];
  var loaded = 0;
  var names = { detection: "文字检测", recognition: "文字识别", classifier: "方向判断" };
  for (;;) {
    var step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    loaded += step.value.length;
    progress("正在加载" + (names[kind] || "") + "模型 " + Math.round(loaded / total * 100) + "%。第一次会稍久，请先不要离开这个页面。");
  }
  var out = new Uint8Array(loaded);
  var offset = 0;
  for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], offset); offset += chunks[i].length; }
  return out.buffer;
}

async function loadText(url) {
  var res = await fetch(url);
  if (!res.ok) throw new Error("字库没有加载成功。");
  return await res.text();
}

self.onmessage = function (event) {
  var msg = event.data || {};
  handle(msg).catch(function (err) {
    self.postMessage({
      type: "error",
      id: msg.id,
      message: (err && err.message) ? err.message : "离线识别失败。"
    });
  });
};

async function handle(msg) {
  if (msg.type === "init") {
    var base = String(msg.baseUrl || "").replace(/\/?$/, "/");
    if (ort && ort.env && ort.env.wasm) {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = base + "assets/vendor/ort/";
    }
    engine = GradeOcr.createEngine({
      ort: ort,
      detUrl: base + "assets/vendor/ppocr/ch_PP-OCRv5_det_mobile.onnx",
      recUrl: base + "assets/vendor/ppocr/ch_PP-OCRv5_rec_mobile.onnx",
      clsUrl: base + "assets/vendor/ppocr/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
      dictUrl: base + "assets/vendor/ppocr/ppocrv5_dict.txt",
      executionProviders: ["wasm"],
      loadFile: loadFile,
      loadText: loadText,
      onProgress: progress
    });
    await engine.load();
    self.postMessage({ type: "ready" });
    return;
  }
  if (msg.type === "recognize") {
    if (!engine) throw new Error("识别组件还没有准备好。");
    var img = { data: new Uint8ClampedArray(msg.data), width: msg.width, height: msg.height };
    var out = await engine.recognize(img, { mode: msg.mode || "answers" });
    self.postMessage({
      type: "result",
      id: msg.id,
      text: out.text || "",
      raw: out.raw || "",
      engine: out.engine || "ppocrv5",
      lineCount: (out.lines && out.lines.length) || 0
    });
  }
}
