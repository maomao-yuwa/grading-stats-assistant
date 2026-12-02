/* 本地离线识别与表格导入桥接层
   - 主路径：assets/ocr/worker.js (PP-OCRv5 + onnxruntime-web)
   - 兜底路径：assets/vendor/tesseract.min.js (chi_sim+eng)
   - 表格解析：assets/vendor/fflate.min.js + XiaoZhuShou.rowsFromXlsxXmlMap
   全程 100% 在手机/电脑浏览器本地运行，不上传任何照片或学生材料。
*/
(function (root) {
  "use strict";

  var paddleWorker = null;
  var paddleReady = null;
  var paddleFailed = false;
  var paddleProgress = null;
  var paddleReq = 0;
  var paddleWaits = {};

  var tessWorkerPromise = null;
  var tessCoreIdx = 0;
  var tessCores = [
    "assets/vendor/tesseract-core-simd-lstm.wasm.js",
    "assets/vendor/tesseract-core-lstm.wasm.js"
  ];
  var tessProgressCb = null;

  function siteBase() {
    return new URL(".", document.baseURI).href;
  }

  function assetUrl(rel) {
    return new URL(rel, document.baseURI).href;
  }

  function canvasToRgba(canvas) {
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    var data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { data: data.data, width: data.width, height: data.height };
  }

  function drawToCanvas(source, width, height) {
    var w = width || 0;
    var h = height || 0;
    if (!w || !h) return source;
    var max = 2000;
    var scale = Math.min(1, max / Math.max(w, h));
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return source;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    if (source.close) {
      try { source.close(); } catch (err) {}
    }
    return canvas;
  }

  function loadImageElement(file, resolve) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var canvas = drawToCanvas(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
      URL.revokeObjectURL(url);
      resolve(canvas || file);
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  }

  function prepareImage(file) {
    return new Promise(function (resolve) {
      if (typeof createImageBitmap === "function") {
        createImageBitmap(file, { imageOrientation: "from-image" }).then(function (bitmap) {
          resolve(drawToCanvas(bitmap, bitmap.width, bitmap.height));
        }).catch(function () {
          loadImageElement(file, resolve);
        });
        return;
      }
      loadImageElement(file, resolve);
    });
  }

  function ensurePaddleWorker(onProgress) {
    if (onProgress) paddleProgress = onProgress;
    if (paddleFailed) return Promise.reject(new Error("主识别组件不可用。"));
    if (paddleReady) return paddleReady;
    paddleReady = new Promise(function (resolve, reject) {
      var worker;
      try {
        worker = new Worker("assets/ocr/worker.js");
      } catch (err) {
        paddleFailed = true;
        reject(err);
        return;
      }
      paddleWorker = worker;
      worker.onmessage = function (event) {
        var msg = event.data || {};
        if (msg.type === "progress" && paddleProgress) paddleProgress(msg.message);
        if (msg.type === "ready") {
          worker._readyFlag = true;
          resolve(worker);
        }
        if (msg.type === "result" || msg.type === "error") {
          var wait = paddleWaits[msg.id];
          if (!wait) return;
          delete paddleWaits[msg.id];
          if (msg.type === "error") wait.reject(new Error(msg.message || "离线识别失败。"));
          else wait.resolve(msg);
        }
      };
      worker.onerror = function (err) {
        if (!paddleFailed && !worker._readyFlag) {
          paddleFailed = true;
          reject(new Error((err && err.message) ? err.message : "识别组件没有加载成功。"));
        }
      };
      if (onProgress) onProgress("正在准备本地识别模型（首次约 30MB，仅在本机运行，不上传照片）…");
      worker.postMessage({ type: "init", baseUrl: siteBase() });
    });
    return paddleReady;
  }

  function recognizePaddle(canvas, mode, onProgress) {
    return ensurePaddleWorker(onProgress).then(function (worker) {
      paddleProgress = onProgress;
      var img = canvasToRgba(canvas);
      var id = ++paddleReq;
      return new Promise(function (resolve, reject) {
        paddleWaits[id] = { resolve: resolve, reject: reject };
        var payload = { type: "recognize", id: id, width: img.width, height: img.height, mode: mode, data: img.data.buffer };
        try {
          worker.postMessage(payload, [img.data.buffer]);
        } catch (err) {
          worker.postMessage({ type: "recognize", id: id, width: img.width, height: img.height, mode: mode, data: img.data });
        }
      }).then(function (msg) {
        return { text: msg.text || "", raw: msg.raw || "", engine: "ppocrv5" };
      });
    });
  }

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "assets/vendor/tesseract.min.js";
      script.onload = function () { resolve(window.Tesseract); };
      script.onerror = function () { reject(new Error("兜底识别组件没有加载成功。")); };
      document.head.appendChild(script);
    });
  }

  function describeTessStatus(message) {
    if (!message || !message.status) return "";
    var map = {
      "loading tesseract core": "正在加载兜底识别组件",
      "loading language traineddata": "正在加载本地字库",
      "initializing tesseract": "正在准备识别",
      "initializing api": "正在准备识别",
      "recognizing text": "正在识别文字"
    };
    var label = map[message.status] || "正在处理照片";
    var pct = (message.progress >= 0 && message.progress <= 1) ? Math.round(message.progress * 100) : null;
    return pct != null && message.status !== "initialized" ? (label + " " + pct + "%") : label;
  }

  async function recognizeTessOnce(image, corePath) {
    var Tesseract = await loadTesseract();
    if (!tessWorkerPromise) {
      tessWorkerPromise = Tesseract.createWorker("chi_sim+eng", 1, {
        workerPath: assetUrl("assets/vendor/worker.min.js"),
        corePath: assetUrl(corePath),
        langPath: assetUrl("assets/vendor/lang"),
        gzip: false,
        cacheMethod: "none",
        workerBlobURL: false,
        logger: function (m) {
          var line = describeTessStatus(m);
          if (line && tessProgressCb) tessProgressCb(line + "…");
        }
      });
    }
    var worker = await tessWorkerPromise;
    await worker.setParameters({
      tessedit_pageseg_mode: "6",
      preserve_interword_spaces: "1",
      user_defined_dpi: "300"
    });
    var result = await worker.recognize(image);
    return result && result.data ? result.data.text || "" : "";
  }

  async function recognizeTesseract(image, onProgress) {
    tessProgressCb = onProgress;
    var lastError = null;
    for (var i = tessCoreIdx; i < tessCores.length; i++) {
      try {
        if (tessCoreIdx !== i && tessWorkerPromise) {
          try { (await tessWorkerPromise).terminate(); } catch (err) {}
          tessWorkerPromise = null;
        }
        tessCoreIdx = i;
        var text = await recognizeTessOnce(image, tessCores[i]);
        return { text: text, raw: text, engine: "tesseract" };
      } catch (err) {
        lastError = err;
        tessWorkerPromise = null;
      }
    }
    var msg = (lastError && lastError.message) ? lastError.message : "离线识别失败。";
    if (location.protocol === "file:") {
      msg = "直接双击本地文件时浏览器会限制离线识别，请用在线链接或粘贴/点选录入。";
    }
    throw new Error(msg);
  }

  async function recognizeFile(file, mode, onProgress) {
    var lower = (file && file.name || "").toLowerCase();
    if (file.type === "image/heic" || file.type === "image/heif" || /\.heic$/.test(lower) || /\.heif$/.test(lower)) {
      return { text: "", error: "暂不支持 HEIC 格式，请改用相机直接拍照或先转存 JPG/PNG。" };
    }
    try {
      if (onProgress) onProgress("正在本地预处理照片…");
      var canvas = await prepareImage(file);
      try {
        var res = await recognizePaddle(canvas, mode || "answers", onProgress);
        if (res.text && res.text.trim()) return res;
        return { text: "", error: "照片里没有认出清晰的文字，请核对原图后手动点选或重拍。" };
      } catch (paddleErr) {
        if (onProgress) onProgress("主识别组件加载未成功，自动切换本地兜底识别…");
        var fb = await recognizeTesseract(canvas, onProgress);
        if (fb.text && fb.text.trim()) return fb;
        return { text: "", error: "照片里没有认出清晰的文字，请核对原图后手动点选或重拍。" };
      }
    } catch (err) {
      return { text: "", error: (err && err.message) ? err.message : "离线识别失败。" };
    }
  }

  function xlsxToText(buffer) {
    if (!window.fflate || !window.fflate.unzipSync) {
      throw new Error("Excel 解析组件未加载，请另存为 csv 或 txt。");
    }
    var files;
    try {
      files = window.fflate.unzipSync(new Uint8Array(buffer));
    } catch (err) {
      throw new Error("这个 Excel 打不开，请另存为 .xlsx 或 csv。");
    }
    var map = {};
    Object.keys(files).forEach(function (name) {
      map[name] = new TextDecoder("utf-8").decode(files[name]);
    });
    var text = window.XiaoZhuShou.rowsToText(window.XiaoZhuShou.rowsFromXlsxXmlMap(map));
    if (!text.trim()) throw new Error("表格是空的。");
    return text;
  }

  function readSpreadsheetOrText(file) {
    var name = (file && file.name) || "";
    if (/\.xls$/i.test(name) && !/\.xlsx$/i.test(name)) {
      return Promise.reject(new Error("旧版 .xls 读不了，请在 Excel 或 WPS 里另存为 .xlsx 或 csv。"));
    }
    if (/\.xlsx$/i.test(name) || /\.xlsm$/i.test(name)) {
      return file.arrayBuffer().then(xlsxToText);
    }
    return file.text();
  }

  root.LocalOcr = {
    recognizeFile: recognizeFile,
    readSpreadsheetOrText: readSpreadsheetOrText
  };
})(window);
