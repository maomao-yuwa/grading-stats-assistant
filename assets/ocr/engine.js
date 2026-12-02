/* 本地 PP-OCRv5 识别：检测 + 方向分类 + 识别。照片不离开这台设备。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GradeOcr = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DET_LIMIT = 736;
  var MIN_SIDE = 720;
  var MAX_SIDE = 2000;
  var DET_THRESH = 0.3;
  var BOX_THRESH = 0.5;
  var UNCLIP = 1.6;
  var REC_H = 48;
  var REC_W = 320;
  var REC_MAX_W = 960;
  var CLS_H = 48;
  var CLS_W = 192;
  var CLS_THRESH = 0.9;
  var TEXT_SCORE = 0.4;
  var REC_BATCH = 6;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function now() { return (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now(); }

  function solve8(A, b) {
    var n = 8, i, j, k, p, swap, f, x = new Float64Array(n);
    var M = [];
    for (i = 0; i < n; i++) {
      M[i] = new Float64Array(n + 1);
      for (j = 0; j < n; j++) M[i][j] = A[i][j];
      M[i][n] = b[i];
    }
    for (i = 0; i < n; i++) {
      p = i;
      for (k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
      if (Math.abs(M[p][i]) < 1e-12) return null;
      if (p !== i) { swap = M[i]; M[i] = M[p]; M[p] = swap; }
      f = M[i][i];
      for (j = i; j <= n; j++) M[i][j] /= f;
      for (k = 0; k < n; k++) if (k !== i) {
        f = M[k][i];
        for (j = i; j <= n; j++) M[k][j] -= f * M[i][j];
      }
    }
    for (i = 0; i < n; i++) x[i] = M[i][n];
    return x;
  }

  function perspectiveFromTo(src, dst) {
    var A = [], b = [], i, x, y, u, v;
    for (i = 0; i < 4; i++) {
      x = src[i][0]; y = src[i][1]; u = dst[i][0]; v = dst[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }
    return solve8(A, b);
  }

  function applyH(h, x, y) {
    var d = h[6] * x + h[7] * y + 1;
    if (Math.abs(d) < 1e-8) d = 1e-8;
    return [(h[0] * x + h[1] * y + h[2]) / d, (h[3] * x + h[4] * y + h[5]) / d];
  }

  function createRgba(w, h, fill) {
    var data = new Uint8ClampedArray(w * h * 4);
    if (fill) {
      var r = fill[0], g = fill[1], b = fill[2], a = fill.length > 3 ? fill[3] : 255, i;
      for (i = 0; i < data.length; i += 4) { data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a; }
    }
    return { width: w, height: h, data: data };
  }

  function cloneImage(img) {
    return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
  }

  function sampleBilinear(src, x, y) {
    var w = src.width, h = src.height;
    if (x < 0) x = 0; if (y < 0) y = 0;
    if (x > w - 1) x = w - 1; if (y > h - 1) y = h - 1;
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0;
    var fx = x - x0, fy = y - y0;
    var i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    var d = src.data;
    return [
      d[i00] * (1 - fx) * (1 - fy) + d[i10] * fx * (1 - fy) + d[i01] * (1 - fx) * fy + d[i11] * fx * fy,
      d[i00 + 1] * (1 - fx) * (1 - fy) + d[i10 + 1] * fx * (1 - fy) + d[i01 + 1] * (1 - fx) * fy + d[i11 + 1] * fx * fy,
      d[i00 + 2] * (1 - fx) * (1 - fy) + d[i10 + 2] * fx * (1 - fy) + d[i01 + 2] * (1 - fx) * fy + d[i11 + 2] * fx * fy
    ];
  }

  function resizeImage(src, nw, nh) {
    nw = Math.max(1, Math.round(nw));
    nh = Math.max(1, Math.round(nh));
    if (nw === src.width && nh === src.height) return cloneImage(src);
    var dst = createRgba(nw, nh);
    var sx = src.width / nw, sy = src.height / nh, x, y, c, i = 0;
    for (y = 0; y < nh; y++) {
      for (x = 0; x < nw; x++) {
        c = sampleBilinear(src, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5);
        dst.data[i++] = c[0]; dst.data[i++] = c[1]; dst.data[i++] = c[2]; dst.data[i++] = 255;
      }
    }
    return dst;
  }

  function rotateImage(src, angleDeg, fill) {
    var rad = angleDeg * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
    var w = src.width, h = src.height;
    var corners = [[0, 0], [w, 0], [w, h], [0, h]];
    var xs = [], ys = [], i, rx, ry;
    for (i = 0; i < 4; i++) {
      rx = (corners[i][0] - w / 2) * c - (corners[i][1] - h / 2) * s;
      ry = (corners[i][0] - w / 2) * s + (corners[i][1] - h / 2) * c;
      xs.push(rx); ys.push(ry);
    }
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    var nw = Math.max(1, Math.round(maxX - minX)), nh = Math.max(1, Math.round(maxY - minY));
    var dst = createRgba(nw, nh, fill || [255, 255, 255, 255]);
    var inv = -rad, ci = Math.cos(inv), si = Math.sin(inv);
    var d = dst.data, p, x, y, idx = 0, sx, sy;
    for (y = 0; y < nh; y++) {
      for (x = 0; x < nw; x++) {
        sx = (x + minX) * ci - (y + minY) * si + w / 2;
        sy = (x + minX) * si + (y + minY) * ci + h / 2;
        if (sx < -1 || sy < -1 || sx > w || sy > h) { idx += 4; continue; }
        p = sampleBilinear(src, sx, sy);
        d[idx++] = p[0]; d[idx++] = p[1]; d[idx++] = p[2]; d[idx++] = 255;
      }
    }
    return dst;
  }

  function rotate180(src) {
    var dst = createRgba(src.width, src.height);
    var n = src.width * src.height, i, s, d;
    for (i = 0; i < n; i++) {
      s = i * 4; d = (n - 1 - i) * 4;
      dst.data[d] = src.data[s];
      dst.data[d + 1] = src.data[s + 1];
      dst.data[d + 2] = src.data[s + 2];
      dst.data[d + 3] = 255;
    }
    return dst;
  }

  function rotate90ccw(src) {
    var w = src.width, h = src.height, dst = createRgba(h, w), x, y, si, di;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        si = (y * w + x) * 4;
        di = ((w - 1 - x) * h + y) * 4;
        dst.data[di] = src.data[si];
        dst.data[di + 1] = src.data[si + 1];
        dst.data[di + 2] = src.data[si + 2];
        dst.data[di + 3] = 255;
      }
    }
    return dst;
  }

  function lumaAt(img, x, y) {
    var i = (y * img.width + x) * 4;
    return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
  }

  function boxBlurGray(gray, w, h, radius) {
    var out = new Float32Array(w * h), tmp = new Float32Array(w * h);
    var x, y, i, s, c, r = radius, span = r * 2 + 1;
    for (y = 0; y < h; y++) {
      s = 0;
      for (x = -r; x <= r; x++) s += gray[y * w + clamp(x, 0, w - 1)];
      for (x = 0; x < w; x++) {
        tmp[y * w + x] = s / span;
        s += gray[y * w + clamp(x + r + 1, 0, w - 1)] - gray[y * w + clamp(x - r, 0, w - 1)];
      }
    }
    for (x = 0; x < w; x++) {
      s = 0;
      for (y = -r; y <= r; y++) s += tmp[clamp(y, 0, h - 1) * w + x];
      for (y = 0; y < h; y++) {
        out[y * w + x] = s / span;
        s += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
      }
    }
    return out;
  }

  function contrastStretchAndUnsharp(img) {
    var w = img.width, h = img.height, n = w * h, gray = new Float32Array(n);
    var i, y, v, lo, hi, vals, p2, p98;
    for (i = 0; i < n; i++) gray[i] = lumaAt(img, i % w, (i / w) | 0);
    vals = Array.prototype.slice.call(gray).sort(function (a, b) { return a - b; });
    p2 = vals[(n * 0.02) | 0]; p98 = vals[(n * 0.98) | 0];
    if (p98 - p2 < 8) { p2 = 0; p98 = 255; }
    for (i = 0; i < n; i++) gray[i] = clamp((gray[i] - p2) * 255 / (p98 - p2), 0, 255);
    claheInPlace(gray, w, h, 8, 2.0);
    var blur = boxBlurGray(gray, w, h, 1);
    var out = cloneImage(img), d = out.data, g, scale, r, gch, b;
    for (i = 0; i < n; i++) {
      g = clamp(gray[i] + 0.4 * (gray[i] - blur[i]), 0, 255);
      r = img.data[i * 4]; gch = img.data[i * 4 + 1]; b = img.data[i * 4 + 2];
      y = 0.299 * r + 0.587 * gch + 0.114 * b;
      if (y < 1) {
        d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g;
      } else {
        scale = g / y;
        d[i * 4] = clamp(r * scale, 0, 255);
        d[i * 4 + 1] = clamp(gch * scale, 0, 255);
        d[i * 4 + 2] = clamp(b * scale, 0, 255);
      }
      d[i * 4 + 3] = 255;
    }
    return out;
  }

  function claheInPlace(gray, w, h, tiles, clip) {
    var tw = Math.max(8, Math.floor(w / tiles));
    var th = Math.max(8, Math.floor(h / tiles));
    var nx = Math.max(1, Math.ceil(w / tw));
    var ny = Math.max(1, Math.ceil(h / th));
    var maps = [], tx, ty, x0, y0, x1, y1, hist, i, x, y, cdf, total, clipLimit, excess, idx, v;
    for (ty = 0; ty < ny; ty++) {
      maps[ty] = [];
      for (tx = 0; tx < nx; tx++) {
        x0 = tx * tw; y0 = ty * th;
        x1 = Math.min(w, x0 + tw); y1 = Math.min(h, y0 + th);
        hist = new Uint32Array(256);
        total = (x1 - x0) * (y1 - y0);
        for (y = y0; y < y1; y++) for (x = x0; x < x1; x++) hist[gray[y * w + x] | 0]++;
        clipLimit = Math.max(1, (clip * total / 256) | 0);
        excess = 0;
        for (i = 0; i < 256; i++) if (hist[i] > clipLimit) { excess += hist[i] - clipLimit; hist[i] = clipLimit; }
        var extra = (excess / 256) | 0, rem = excess % 256;
        for (i = 0; i < 256; i++) hist[i] += extra + (i < rem ? 1 : 0);
        cdf = new Float32Array(256); cdf[0] = hist[0];
        for (i = 1; i < 256; i++) cdf[i] = cdf[i - 1] + hist[i];
        var cdfMin = 0;
        for (i = 0; i < 256; i++) if (cdf[i]) { cdfMin = cdf[i]; break; }
        var map = new Float32Array(256);
        for (i = 0; i < 256; i++) map[i] = clamp(Math.round((cdf[i] - cdfMin) / Math.max(1, total - cdfMin) * 255), 0, 255);
        maps[ty][tx] = map;
      }
    }
    for (y = 0; y < h; y++) {
      var gy = (y + 0.5) / th - 0.5;
      var yA = clamp(Math.floor(gy), 0, ny - 1), yB = clamp(yA + 1, 0, ny - 1), fy = clamp(gy - yA, 0, 1);
      for (x = 0; x < w; x++) {
        var gx = (x + 0.5) / tw - 0.5;
        var xA = clamp(Math.floor(gx), 0, nx - 1), xB = clamp(xA + 1, 0, nx - 1), fx = clamp(gx - xA, 0, 1);
        v = gray[y * w + x] | 0;
        gray[y * w + x] = maps[yA][xA][v] * (1 - fx) * (1 - fy) + maps[yA][xB][v] * fx * (1 - fy) +
          maps[yB][xA][v] * (1 - fx) * fy + maps[yB][xB][v] * fx * fy;
      }
    }
  }

  function estimateSkew(img) {
    var scale = 400 / Math.max(img.width, img.height);
    if (scale > 1) scale = 1;
    var small = (scale < 0.99) ? resizeImage(img, img.width * scale, img.height * scale) : img;
    var w = small.width, h = small.height, n = w * h, gray = new Float32Array(n), i, sum = 0;
    for (i = 0; i < n; i++) { gray[i] = lumaAt(small, i % w, (i / w) | 0); sum += gray[i]; }
    var mean = sum / n, bin = new Uint8Array(n);
    for (i = 0; i < n; i++) bin[i] = gray[i] < mean * 0.92 ? 1 : 0;
    function score(angle) {
      var rad = angle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
      var proj = new Float64Array(h), x, y, sx, sy, v, mu = 0, varc = 0;
      for (y = 0; y < h; y++) {
        v = 0;
        for (x = 0; x < w; x++) {
          sx = Math.round((x - w / 2) * c + (y - h / 2) * s + w / 2);
          sy = Math.round(-(x - w / 2) * s + (y - h / 2) * c + h / 2);
          if (sx >= 0 && sy >= 0 && sx < w && sy < h) v += bin[sy * w + sx];
        }
        proj[y] = v; mu += v;
      }
      mu /= h;
      for (y = 0; y < h; y++) varc += (proj[y] - mu) * (proj[y] - mu);
      return varc / h;
    }
    var best = 0, bestS = -1, a, s;
    for (a = -12; a <= 12; a += 1) {
      s = score(a);
      if (s > bestS) { bestS = s; best = a; }
    }
    for (a = best - 0.8; a <= best + 0.8; a += 0.2) {
      s = score(a);
      if (s > bestS) { bestS = s; best = a; }
    }
    return best;
  }

  function fitImageBounds(img) {
    var w = img.width, h = img.height, maxSide = Math.max(w, h), minSide = Math.min(w, h), scale = 1;
    if (maxSide > MAX_SIDE) scale = MAX_SIDE / maxSide;
    if (minSide * scale < MIN_SIDE) scale = MIN_SIDE / minSide;
    if (Math.abs(scale - 1) < 0.02) return img;
    return resizeImage(img, w * scale, h * scale);
  }

  function preprocessImage(img, opts) {
    opts = opts || {};
    var work = cloneImage(img);
    work = fitImageBounds(work);
    work = contrastStretchAndUnsharp(work);
    if (opts.deskew !== false) {
      var angle = estimateSkew(work);
      if (Math.abs(angle) >= 1.2 && Math.abs(angle) <= 15) {
        work = rotateImage(work, -angle, [255, 255, 255, 255]);
      }
    }
    return work;
  }

  function toDetTensor(img) {
    var w = img.width, h = img.height, ratio;
    if (Math.min(w, h) < DET_LIMIT) ratio = DET_LIMIT / Math.min(w, h);
    else ratio = 1;
    var nw = Math.max(32, Math.round(w * ratio / 32) * 32);
    var nh = Math.max(32, Math.round(h * ratio / 32) * 32);
    var resized = (nw === w && nh === h) ? img : resizeImage(img, nw, nh);
    return { tensor: imageToNchwBgr(resized), width: nw, height: nh, srcW: w, srcH: h };
  }

  function imageToNchwBgr(img, sx, sy, sw, sh, outW, outH) {
    if (sx == null) { sx = 0; sy = 0; sw = img.width; sh = img.height; outW = img.width; outH = img.height; }
    var plane = outW * outH;
    var arr = new Float32Array(3 * plane);
    var x, y, c, dx, dy, p, i;
    for (y = 0; y < outH; y++) {
      for (x = 0; x < outW; x++) {
        dx = sx + (x + 0.5) * sw / outW - 0.5;
        dy = sy + (y + 0.5) * sh / outH - 0.5;
        p = sampleBilinear(img, dx, dy);
        i = y * outW + x;
        // 模型按 OpenCV BGR 训练
        arr[0 * plane + i] = (p[2] / 255 - 0.5) / 0.5;
        arr[1 * plane + i] = (p[1] / 255 - 0.5) / 0.5;
        arr[2 * plane + i] = (p[0] / 255 - 0.5) / 0.5;
      }
    }
    return arr;
  }

  function dilate2(mask, w, h) {
    var out = new Uint8Array(w * h), x, y, i, a, b;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        a = mask[i] || (x + 1 < w && mask[i + 1]);
        if (!a && y + 1 < h) a = mask[i + w] || (x + 1 < w && mask[i + w + 1]);
        if (a) out[i] = 1;
      }
    }
    return out;
  }

  function convexHull(points) {
    if (points.length <= 3) return points.slice();
    var pts = points.slice().sort(function (a, b) { return a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]; });
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lower = [], upper = [], i;
    for (i = 0; i < pts.length; i++) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0) lower.pop();
      lower.push(pts[i]);
    }
    for (i = pts.length - 1; i >= 0; i--) {
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) upper.pop();
      upper.push(pts[i]);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function minAreaRect(points) {
    var hull = convexHull(points);
    if (hull.length === 0) return null;
    if (hull.length < 3) {
      var xs = hull.map(function (p) { return p[0]; }), ys = hull.map(function (p) { return p[1]; });
      var minx = Math.min.apply(null, xs), maxx = Math.max.apply(null, xs);
      var miny = Math.min.apply(null, ys), maxy = Math.max.apply(null, ys);
      return {
        points: [[minx, miny], [maxx, miny], [maxx, maxy], [minx, maxy]],
        width: Math.max(1, maxx - minx), height: Math.max(1, maxy - miny), angle: 0,
        cx: (minx + maxx) / 2, cy: (miny + maxy) / 2
      };
    }
    var best = { area: Infinity }, i, j, dx, dy, len, ux, uy, vx, vy, k, p, minU, maxU, minV, maxV, u, v, area, wdt, hgt;
    for (i = 0; i < hull.length; i++) {
      j = (i + 1) % hull.length;
      dx = hull[j][0] - hull[i][0]; dy = hull[j][1] - hull[i][1];
      len = Math.hypot(dx, dy) || 1;
      ux = dx / len; uy = dy / len; vx = -uy; vy = ux;
      minU = Infinity; maxU = -Infinity; minV = Infinity; maxV = -Infinity;
      for (k = 0; k < hull.length; k++) {
        p = hull[k];
        u = p[0] * ux + p[1] * uy;
        v = p[0] * vx + p[1] * vy;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
      wdt = maxU - minU; hgt = maxV - minV; area = wdt * hgt;
      if (area < best.area) {
        best = { area: area, minU: minU, maxU: maxU, minV: minV, maxV: maxV, ux: ux, uy: uy, vx: vx, vy: vy, width: wdt, height: hgt };
      }
    }
    function pt(u, v) { return [u * best.ux + v * best.vx, u * best.uy + v * best.vy]; }
    return {
      points: [pt(best.minU, best.minV), pt(best.maxU, best.minV), pt(best.maxU, best.maxV), pt(best.minU, best.maxV)],
      width: best.width, height: best.height, cx: 0, cy: 0, angle: 0
    };
  }

  function orderClockwise(pts) {
    var sorted = pts.slice().sort(function (a, b) { return a[0] - b[0]; });
    var left = sorted.slice(0, 2).sort(function (a, b) { return a[1] - b[1]; });
    var right = sorted.slice(2).sort(function (a, b) { return a[1] - b[1]; });
    return [left[0], right[0], right[1], left[1]];
  }

  function expandRect(pts, ratio) {
    var box = orderClockwise(pts);
    var w = Math.hypot(box[0][0] - box[1][0], box[0][1] - box[1][1]);
    var h = Math.hypot(box[0][0] - box[3][0], box[0][1] - box[3][1]);
    if (w < 1e-3 || h < 1e-3) return box;
    var d = (w * h * ratio) / (2 * (w + h));
    var ux = (box[1][0] - box[0][0]) / w, uy = (box[1][1] - box[0][1]) / w;
    var vx = (box[3][0] - box[0][0]) / h, vy = (box[3][1] - box[0][1]) / h;
    var cx = (box[0][0] + box[1][0] + box[2][0] + box[3][0]) / 4;
    var cy = (box[0][1] + box[1][1] + box[2][1] + box[3][1]) / 4;
    var nw = w + 2 * d, nh = h + 2 * d;
    return [
      [cx - ux * nw / 2 - vx * nh / 2, cy - uy * nw / 2 - vy * nh / 2],
      [cx + ux * nw / 2 - vx * nh / 2, cy + uy * nw / 2 - vy * nh / 2],
      [cx + ux * nw / 2 + vx * nh / 2, cy + uy * nw / 2 + vy * nh / 2],
      [cx - ux * nw / 2 + vx * nh / 2, cy - uy * nw / 2 + vy * nh / 2]
    ];
  }

  function boxScore(pred, w, h, pts) {
    var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
    var xmin = clamp(Math.floor(Math.min.apply(null, xs)), 0, w - 1);
    var xmax = clamp(Math.ceil(Math.max.apply(null, xs)), 0, w - 1);
    var ymin = clamp(Math.floor(Math.min.apply(null, ys)), 0, h - 1);
    var ymax = clamp(Math.ceil(Math.max.apply(null, ys)), 0, h - 1);
    var poly = pts.map(function (p) { return [p[0] - xmin, p[1] - ymin]; });
    var sum = 0, count = 0, x, y, inside;
    for (y = ymin; y <= ymax; y++) {
      for (x = xmin; x <= xmax; x++) {
        inside = pointInQuad(x + 0.5 - xmin, y + 0.5 - ymin, poly);
        if (inside) { sum += pred[y * w + x]; count++; }
      }
    }
    return count ? sum / count : 0;
  }

  function pointInQuad(x, y, q) {
    function cross(a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }
    var s1 = cross(q[0], q[1], [x, y]), s2 = cross(q[1], q[2], [x, y]);
    var s3 = cross(q[2], q[3], [x, y]), s4 = cross(q[3], q[0], [x, y]);
    return (s1 >= 0 && s2 >= 0 && s3 >= 0 && s4 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0 && s4 <= 0);
  }

  function collectComponents(mask, w, h) {
    var seen = new Uint8Array(w * h), comps = [], i, x, y, stack, pts, minx, maxx, miny, maxy, nx, ny, k, q, idx;
    var dirs = [1, -1, w, -w, w + 1, w - 1, -w + 1, -w - 1];
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        if (!mask[i] || seen[i]) continue;
        stack = [i]; seen[i] = 1; pts = [];
        minx = maxx = x; miny = maxy = y;
        while (stack.length) {
          q = stack.pop();
          nx = q % w; ny = (q / w) | 0;
          pts.push([nx, ny]);
          if (nx < minx) minx = nx; if (nx > maxx) maxx = nx;
          if (ny < miny) miny = ny; if (ny > maxy) maxy = ny;
          for (k = 0; k < 8; k++) {
            idx = q + dirs[k];
            if (idx < 0 || idx >= w * h) continue;
            var ix = idx % w;
            if (Math.abs(ix - nx) > 1) continue;
            if (mask[idx] && !seen[idx]) { seen[idx] = 1; stack.push(idx); }
          }
        }
        if (pts.length >= 8) comps.push({ points: pts, minx: minx, maxx: maxx, miny: miny, maxy: maxy });
      }
    }
    return comps;
  }

  function borderPoints(comp, w, h, mask) {
    var pts = [], i, p, x, y, edge;
    for (i = 0; i < comp.points.length; i++) {
      p = comp.points[i]; x = p[0]; y = p[1];
      edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !mask[y * w + x - 1] || !mask[y * w + x + 1] || !mask[(y - 1) * w + x] || !mask[(y + 1) * w + x];
      if (edge) pts.push(p);
    }
    if (pts.length < 4) pts = comp.points;
    if (pts.length > 1800) {
      var step = Math.ceil(pts.length / 1800), slim = [], j;
      for (j = 0; j < pts.length; j += step) slim.push(pts[j]);
      return slim;
    }
    return pts;
  }

  function boxesFromBitmap(pred, mask, sw, sh, srcW, srcH) {
    var comps = collectComponents(mask, sw, sh);
    var boxes = [], c, border, rect, score, expanded, sside, mapped, i;
    for (c = 0; c < comps.length && boxes.length < 1000; c++) {
      border = borderPoints(comps[c], sw, sh, mask);
      rect = minAreaRect(border);
      if (!rect) continue;
      sside = Math.min(rect.width, rect.height);
      if (sside < 3) continue;
      score = boxScore(pred, sw, sh, rect.points);
      if (score < BOX_THRESH) continue;
      expanded = expandRect(rect.points, UNCLIP);
      sside = Math.min(
        Math.hypot(expanded[0][0] - expanded[1][0], expanded[0][1] - expanded[1][1]),
        Math.hypot(expanded[0][0] - expanded[3][0], expanded[0][1] - expanded[3][1])
      );
      if (sside < 5) continue;
      mapped = expanded.map(function (p) {
        return [
          clamp(Math.round(p[0] / sw * srcW), 0, srcW - 1),
          clamp(Math.round(p[1] / sh * srcH), 0, srcH - 1)
        ];
      });
      mapped = orderClockwise(mapped);
      if (Math.hypot(mapped[0][0] - mapped[1][0], mapped[0][1] - mapped[1][1]) <= 3) continue;
      if (Math.hypot(mapped[0][0] - mapped[3][0], mapped[0][1] - mapped[3][1]) <= 3) continue;
      boxes.push({ points: mapped, score: score });
    }
    return sortBoxes(boxes);
  }

  function sortBoxes(boxes) {
    if (!boxes.length) return boxes;
    boxes = boxes.slice().sort(function (a, b) { return a.points[0][1] - b.points[0][1]; });
    var lines = [], i, last, dy;
    for (i = 0; i < boxes.length; i++) {
      if (!lines.length) { lines.push([boxes[i]]); continue; }
      last = lines[lines.length - 1];
      dy = boxes[i].points[0][1] - last[0].points[0][1];
      if (dy >= 12) lines.push([boxes[i]]);
      else last.push(boxes[i]);
    }
    var out = [];
    for (i = 0; i < lines.length; i++) {
      lines[i].sort(function (a, b) { return a.points[0][0] - b.points[0][0]; });
      out = out.concat(lines[i]);
    }
    return out;
  }

  function cropQuad(img, pts) {
    var w = Math.max(1, Math.round(Math.max(Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]), Math.hypot(pts[2][0] - pts[3][0], pts[2][1] - pts[3][1]))));
    var h = Math.max(1, Math.round(Math.max(Math.hypot(pts[0][0] - pts[3][0], pts[0][1] - pts[3][1]), Math.hypot(pts[1][0] - pts[2][0], pts[1][1] - pts[2][1]))));
    var dst = [[0, 0], [w, 0], [w, h], [0, h]];
    var homog = perspectiveFromTo(dst, pts);
    var out = createRgba(w, h, [255, 255, 255, 255]);
    if (!homog) return out;
    var x, y, p, i = 0;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        p = applyH(homog, x, y);
        var s = sampleBilinear(img, p[0], p[1]);
        out.data[i++] = s[0]; out.data[i++] = s[1]; out.data[i++] = s[2]; out.data[i++] = 255;
      }
    }
    if (h / w >= 1.5) out = rotate90ccw(out);
    return out;
  }

  function recTensor(img, outW) {
    var h = img.height, w = img.width, ratio = w / Math.max(h, 1);
    var rw = Math.min(outW, Math.max(1, Math.ceil(REC_H * ratio)));
    var arr = new Float32Array(3 * REC_H * outW);
    var plane = REC_H * outW, x, y, p, i;
    for (y = 0; y < REC_H; y++) {
      for (x = 0; x < rw; x++) {
        p = sampleBilinear(img, (x + 0.5) * w / rw - 0.5, (y + 0.5) * h / REC_H - 0.5);
        i = y * outW + x;
        arr[0 * plane + i] = (p[2] / 255 - 0.5) / 0.5;
        arr[1 * plane + i] = (p[1] / 255 - 0.5) / 0.5;
        arr[2 * plane + i] = (p[0] / 255 - 0.5) / 0.5;
      }
    }
    return arr;
  }

  function clsTensor(img) {
    var h = img.height, w = img.width;
    var keepW = Math.ceil(h * CLS_W / CLS_H);
    var sx = 0, sw = w;
    if (w > keepW) { sx = Math.floor((w - keepW) / 2); sw = keepW; }
    var ratio = sw / Math.max(h, 1);
    var rw = Math.min(CLS_W, Math.max(1, Math.ceil(CLS_H * ratio)));
    var crop = { width: img.width, height: img.height, data: img.data };
    // reuse rec-like padding into 48x192 from the (possibly centered) crop
    var tmp = createRgba(sw, h);
    var x, y, p, i;
    for (y = 0; y < h; y++) {
      for (x = 0; x < sw; x++) {
        p = sampleBilinear(img, sx + x, y);
        i = (y * sw + x) * 4;
        tmp.data[i] = p[0]; tmp.data[i + 1] = p[1]; tmp.data[i + 2] = p[2]; tmp.data[i + 3] = 255;
      }
    }
    tmp.width = sw; tmp.height = h;
    var arr = new Float32Array(3 * CLS_H * CLS_W);
    var plane = CLS_H * CLS_W;
    for (y = 0; y < CLS_H; y++) {
      for (x = 0; x < rw; x++) {
        p = sampleBilinear(tmp, (x + 0.5) * sw / rw - 0.5, (y + 0.5) * h / CLS_H - 0.5);
        i = y * CLS_W + x;
        arr[0 * plane + i] = (p[2] / 255 - 0.5) / 0.5;
        arr[1 * plane + i] = (p[1] / 255 - 0.5) / 0.5;
        arr[2 * plane + i] = (p[0] / 255 - 0.5) / 0.5;
      }
    }
    return arr;
  }

  function ctcDecode(logits, chars) {
    // logits: T * C or typed from [1,T,C]
    var t, T, C, offset, best, bestI, c, prev = -1, text = [], confs = [];
    if (logits.length && logits[0].length) {
      T = logits.length; C = logits[0].length;
      for (t = 0; t < T; t++) {
        best = -Infinity; bestI = 0;
        for (c = 0; c < C; c++) if (logits[t][c] > best) { best = logits[t][c]; bestI = c; }
        if (bestI === prev || bestI === 0) { prev = bestI; continue; }
        prev = bestI;
        if (bestI > 0 && bestI < chars.length) { text.push(chars[bestI]); confs.push(best); }
      }
    } else {
      // flat [T,C]
      return { text: "", conf: 0 };
    }
    var conf = 0;
    if (confs.length) {
      for (t = 0; t < confs.length; t++) conf += confs[t];
      conf /= confs.length;
    }
    return { text: text.join(""), conf: conf };
  }

  function ctcDecodeFlat(arr, batchIndex, T, C, chars) {
    var t, c, best, bestI, prev = -1, text = [], confs = [], base, off;
    base = batchIndex * T * C;
    for (t = 0; t < T; t++) {
      off = base + t * C;
      best = -Infinity; bestI = 0;
      for (c = 0; c < C; c++) if (arr[off + c] > best) { best = arr[off + c]; bestI = c; }
      if (bestI === prev || bestI === 0) { prev = bestI; continue; }
      prev = bestI;
      if (bestI > 0 && bestI < chars.length) { text.push(chars[bestI]); confs.push(best); }
    }
    var conf = 0, i;
    if (confs.length) { for (i = 0; i < confs.length; i++) conf += confs[i]; conf /= confs.length; }
    return { text: text.join(""), conf: conf };
  }

  function fullwidthToHalf(s) {
    return s.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).replace(/\u3000/g, " ");
  }

  function cleanupText(text, mode) {
    if (!text) return "";
    var lines = String(text).split(/\n+/), out = [], i, line;
    for (i = 0; i < lines.length; i++) {
      line = fullwidthToHalf(lines[i]).replace(/[ \t\u00a0]+/g, " ").trim();
      if (!line) continue;
      line = line.replace(/[✓✔√☑]/g, "√").replace(/[✕✖✗✘×]/g, "×").replace(/對/g, "对").replace(/錯/g, "错");
      if (mode === "scores") {
        line = line.replace(/([0-9A-Za-z])\s*分\s*$/g, "$1");
        line = line.replace(/([\u3400-\u9fff])\s*([0-9]{1,3}(?:\.[0-9]+)?)\s*$/g, "$1 $2");
      } else if (mode === "answers") {
        line = line.replace(/([\u3400-\u9fff])\s*([0-9A-Da-dTF对错√×])/g, "$1 $2");
        line = line.replace(/([对错√×])\s*([对错√×])/g, "$1 $2");
        line = line.replace(/([A-Da-d])\s+(?=[A-Da-d])/g, "$1");
      }
      out.push(line);
    }
    return out.join("\n");
  }

  function boxBounds(it) {
    var p = it.points, xs = [p[0][0], p[1][0], p[2][0], p[3][0]], ys = [p[0][1], p[1][1], p[2][1], p[3][1]];
    return { x0: Math.min.apply(null, xs), x1: Math.max.apply(null, xs), y0: Math.min.apply(null, ys), y1: Math.max.apply(null, ys) };
  }

  function sameLine(a, b) {
    var A = boxBounds(a), B = boxBounds(b);
    var ov = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0);
    var minH = Math.min(A.y1 - A.y0, B.y1 - B.y0);
    return ov > Math.max(8, minH * 0.28);
  }

  function joinLineTexts(items) {
    if (!items.length) return "";
    var remain = items.slice(), lines = [], i, j, used, group, changed;
    remain.sort(function (a, b) { return boxBounds(a).y0 - boxBounds(b).y0 || boxBounds(a).x0 - boxBounds(b).x0; });
    while (remain.length) {
      group = [remain.shift()];
      changed = true;
      while (changed) {
        changed = false;
        for (i = 0; i < remain.length; i++) {
          for (j = 0; j < group.length; j++) {
            if (sameLine(remain[i], group[j])) {
              group.push(remain.splice(i, 1)[0]);
              changed = true;
              break;
            }
          }
          if (changed) break;
        }
      }
      group.sort(function (a, b) { return boxBounds(a).x0 - boxBounds(b).x0; });
      lines.push(group.map(function (g) { return g.text; }).filter(Boolean).join(" "));
    }
    return lines.filter(Boolean).join("\n");
  }

  function parseDict(text) {
    var lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
    var chars = ["blank"];
    var i, line;
    for (i = 0; i < lines.length; i++) {
      line = lines[i].replace(/\r$/, "");
      if (i === lines.length - 1 && line === "") continue;
      chars.push(line);
    }
    chars.push(" ");
    return chars;
  }

  function createEngine(options) {
    options = options || {};
    var ortRef = options.ort;
    if (!ortRef) throw new Error("缺少识别引擎。");
    var onProgress = options.onProgress || function () {};
    var state = { det: null, rec: null, cls: null, chars: null, ready: false };

    async function load() {
      if (state.ready) return;
      onProgress("正在加载识别模型，第一次会稍久，请先不要离开这个页面。");
      var detBuf = await options.loadFile(options.detUrl, "detection");
      onProgress("正在准备文字检测模型。");
      state.det = await ortRef.InferenceSession.create(detBuf, sessionOpts());
      var recBuf = await options.loadFile(options.recUrl, "recognition");
      onProgress("正在准备文字识别模型。");
      state.rec = await ortRef.InferenceSession.create(recBuf, sessionOpts());
      if (options.clsUrl) {
        var clsBuf = await options.loadFile(options.clsUrl, "classifier");
        state.cls = await ortRef.InferenceSession.create(clsBuf, sessionOpts());
      }
      var dictText = await options.loadText(options.dictUrl);
      state.chars = parseDict(dictText);
      state.ready = true;
      onProgress("识别模型已经准备好。");
    }

    function sessionOpts() {
      var opts = { executionProviders: options.executionProviders || ["cpu"] };
      if (options.sessionOptions) {
        Object.keys(options.sessionOptions).forEach(function (k) { opts[k] = options.sessionOptions[k]; });
      }
      return opts;
    }

    async function runSession(session, name, arr, dims) {
      var t = new ortRef.Tensor("float32", arr, dims);
      var feeds = {};
      feeds[session.inputNames[0]] = t;
      var out = await session.run(feeds);
      return out[session.outputNames[0]];
    }

    async function recognize(image, recOpts) {
      recOpts = recOpts || {};
      await load();
      onProgress("正在处理照片。");
      var work = preprocessImage(image, { deskew: recOpts.deskew !== false });
      onProgress("正在找出照片里的字。");
      var packed = toDetTensor(work);
      var detOut = await runSession(state.det, "x", packed.tensor, [1, 3, packed.height, packed.width]);
      var pred = detOut.data;
      var ph = detOut.dims.length === 4 ? detOut.dims[2] : packed.height;
      var pw = detOut.dims.length === 4 ? detOut.dims[3] : packed.width;
      var mask = new Uint8Array(ph * pw), i;
      for (i = 0; i < ph * pw; i++) if (pred[i] > DET_THRESH) mask[i] = 1;
      mask = dilate2(mask, pw, ph);
      var boxes = boxesFromBitmap(pred, mask, pw, ph, work.width, work.height);
      if (!boxes.length) {
        return { text: "", lines: [], engine: "ppocrv5", note: "empty" };
      }
      var crops = [];
      for (i = 0; i < boxes.length; i++) crops.push(cropQuad(work, boxes[i].points));
      if (state.cls) {
        onProgress("正在判断文字方向。");
        await classifyCrops(crops);
      }
      onProgress("正在识别文字（" + crops.length + " 处）。");
      var recs = await recognizeCrops(crops);
      var items = [];
      for (i = 0; i < recs.length; i++) {
        if (!recs[i].text || recs[i].conf < (recOpts.textScore != null ? recOpts.textScore : TEXT_SCORE)) continue;
        items.push({ text: recs[i].text, conf: recs[i].conf, points: boxes[i].points, det: boxes[i].score });
      }
      var raw = joinLineTexts(items);
      var text = cleanupText(raw, recOpts.mode || "answers");
      return { text: text, raw: raw, lines: items, engine: "ppocrv5" };
    }

    async function classifyCrops(crops) {
      var i, batch, start, end, arr, out, label, score, row;
      for (start = 0; start < crops.length; start += REC_BATCH) {
        end = Math.min(crops.length, start + REC_BATCH);
        arr = new Float32Array((end - start) * 3 * CLS_H * CLS_W);
        for (i = start; i < end; i++) arr.set(clsTensor(crops[i]), (i - start) * 3 * CLS_H * CLS_W);
        out = await runSession(state.cls, "x", arr, [end - start, 3, CLS_H, CLS_W]);
        for (i = 0; i < end - start; i++) {
          row = i * (out.dims[1] || 2);
          // label 1 = 180°
          if (out.data[row + 1] > out.data[row + 0] && out.data[row + 1] > CLS_THRESH) {
            crops[start + i] = rotate180(crops[start + i]);
          }
        }
      }
    }

    async function recognizeCrops(crops) {
      var widthList = crops.map(function (im) { return im.width / Math.max(im.height, 1); });
      var indices = widthList.map(function (_, i) { return i; }).sort(function (a, b) { return widthList[a] - widthList[b]; });
      var recs = new Array(crops.length), start, end, i, ino, maxWh, outW, arr, out, T, C, decoded;
      for (start = 0; start < indices.length; start += REC_BATCH) {
        end = Math.min(indices.length, start + REC_BATCH);
        maxWh = 0;
        for (i = start; i < end; i++) maxWh = Math.max(maxWh, widthList[indices[i]]);
        outW = Math.max(REC_W, Math.ceil(REC_H * maxWh));
        if (outW > REC_MAX_W) outW = REC_MAX_W;
        arr = new Float32Array((end - start) * 3 * REC_H * outW);
        for (i = start; i < end; i++) arr.set(recTensor(crops[indices[i]], outW), (i - start) * 3 * REC_H * outW);
        out = await runSession(state.rec, "x", arr, [end - start, 3, REC_H, outW]);
        T = out.dims[1]; C = out.dims[2];
        for (i = start; i < end; i++) {
          recs[indices[i]] = ctcDecodeFlat(out.data, i - start, T, C, state.chars);
        }
      }
      return recs;
    }

    return {
      load: load,
      recognize: recognize,
      ready: function () { return state.ready; },
      dispose: async function () {
        try { if (state.det) await state.det.release(); } catch (e) {}
        try { if (state.rec) await state.rec.release(); } catch (e) {}
        try { if (state.cls) await state.cls.release(); } catch (e) {}
        state.det = state.rec = state.cls = null; state.ready = false;
      }
    };
  }

  function imageFromPngRgba(data, width, height) {
    return { data: data, width: width, height: height };
  }

  return {
    createEngine: createEngine,
    preprocessImage: preprocessImage,
    cleanupText: cleanupText,
    parseDict: parseDict,
    imageFromPngRgba: imageFromPngRgba
  };
});
