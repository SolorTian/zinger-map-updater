// Zinger 圖資與測速更新引擎（純前端，瀏覽器與 Node 共用）
// 依 Stage 66 一鍵完整產生流程移植：保留原廠 AS_V27 容器標頭，替換 TW.CCD 與 TW.RDW，
// 並可選擇寫入當天日期的圖資版本標記。
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZingerEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const HEADER = ["AS_V27", "SPD CopyRight", "\\USER\\PTW\\"];
  const OEM_SIZE = 1296108038;
  const OEM_SHA256 = "7890e952fbd52c51ca4e264d1be90cd6d060afc77a5db24c56368c0fdf7c0a02";
  const CCD = "/MAP/TW/TW.CCD";
  const RDW = "/MAP/TW/TW.RDW";
  const VERSION = "/MAP/Version.dat";
  const STRING_INI = "/media/nuroui/data/String.ini";
  const OEM_VERSION_HEX = "61003501";
  const OEM_CCD_SHA256 = "de3336b1cfcb4a4b6447b78cf5f44856d3b045240b24505d477f46329f8bd34d";
  const OEM_RDW_SHA256 = "296d0730683a6efc5fef8cbeefa890eef88d187dcdf9edf725da3796ed77138a";
  const OEM_STRING_SHA256 = "25a72df06fe8dfc9be0dc5fb98ad48084a79cf9d120935e3eb5b1b32f42be690";
  const OEM_KERNEL = "TW_R1_PA30M_027_DN";
  const UNSTAMPED_OUTPUT = { size: 1296119599, sha256: "f84d70f21be874c6ee73a1dd0a444654402e561d894a9e5da470c7cb630a744a" };

  class InputError extends Error {
    constructor(code, message) { super(message); this.code = code; this.name = "InputError"; }
  }

  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  function putU32(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; }
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

  async function sha256Hex(bytes) {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const d = await crypto.subtle.digest("SHA-256", buf);
    return hex(new Uint8Array(d));
  }

  // ---------- 容器讀取（對應 archive_index.py） ----------
  // reader: { size, read(offset, length) -> Promise<Uint8Array> }
  async function readIndex(reader) {
    const size = reader.size;
    let pos = 0;
    async function exact(n) {
      if (pos + n > size) throw new InputError("truncated", "檔案內容不完整，無法解析。");
      const v = await reader.read(pos, n);
      if (v.length !== n) throw new InputError("truncated", "檔案內容不完整，無法解析。");
      pos += n;
      return v;
    }
    async function uint() { return u32(await exact(4), 0); }
    async function string(header) {
      const n = await uint();
      if (!(n > 0 && n <= 512)) throw new InputError("bad_format", "不是可辨識的 AppUpd.spd 格式。");
      const raw = await exact(n * 2);
      let v = "";
      for (let i = 0; i < n; i++) v += String.fromCharCode(u16(raw, i * 2));
      if (!v.endsWith("\0")) throw new InputError("bad_format", "不是可辨識的 AppUpd.spd 格式。");
      const name = v.replace(/\0+$/, "");
      if (!name || name.includes("\0")) throw new InputError("bad_format", "不是可辨識的 AppUpd.spd 格式。");
      if (!header) {
        if (v !== name + "\0" || name === "." || name === ".." || /[\/\\:]/.test(name))
          throw new InputError("bad_format", "AppUpd.spd 內的檔名格式不正確。");
      }
      return name;
    }
    const head = [];
    for (let i = 0; i < 3; i++) head.push(await string(true));
    if (head.some((h, i) => h !== HEADER[i])) {
      if (head[0] === "LAB_27") throw new InputError("lab_header", "這個檔案不是原廠格式的 AppUpd.spd。");
      throw new InputError("bad_format", "不是可辨識的 AppUpd.spd 格式。");
    }
    const files = [], dirs = [], seen = new Set();
    const seenPath = (p) => { const k = p.toLowerCase(); if (seen.has(k)) throw new InputError("bad_format", "AppUpd.spd 內有重複的檔案路徑。"); seen.add(k); };
    async function walk(p, depth) {
      if (depth > 32 || dirs.length >= 1000) throw new InputError("bad_format", "AppUpd.spd 目錄結構異常。");
      const nd = await uint(), nf = await uint();
      if (nd > 1000 || nf > 10000) throw new InputError("bad_format", "AppUpd.spd 目錄結構異常。");
      dirs.push(p || "/");
      for (let i = 0; i < nd; i++) { const name = await string(false); const path = p + "/" + name; seenPath(path); await walk(path, depth + 1); }
      for (let i = 0; i < nf; i++) {
        const name = await string(false); const path = p + "/" + name; seenPath(path);
        const length = await uint(); const off = pos;
        if (off + length > size) throw new InputError("truncated", "檔案內容不完整，無法解析。");
        files.push({ path, offset: off, size: length });
        if (files.length > 10000) throw new InputError("bad_format", "AppUpd.spd 檔案數量異常。");
        pos += length;
      }
    }
    await walk("", 0);
    if (pos !== size) throw new InputError("bad_format", "AppUpd.spd 結尾有多餘資料。");
    return { files, dirs, header: head[0] };
  }

  // ---------- TW.CCD 解析與重建（對應 ccd_codec.py） ----------
  const REC = 20; // <IHHIHHBBH
  function parseCcd(data) {
    const n = u32(data, 0), x0 = u32(data, 4), y0 = u32(data, 8), x1 = u32(data, 12), y1 = u32(data, 16);
    if (n !== (x1 - x0 + 1) * (y1 - y0 + 1)) throw new InputError("ccd", "測速點資料格式不符。");
    const ix = [];
    for (let i = 0; i < n; i++) ix.push(u32(data, 20 + 4 * i));
    let pos = 20 + 4 * n;
    const tiles = [], names = [];
    const dec = new TextDecoder("utf-16le", { fatal: true });
    for (const off of ix) {
      if (off === 0xffffffff) { tiles.push(null); continue; }
      if (off !== pos) throw new InputError("ccd", "測速點資料格式不符。");
      const c = u32(data, pos); pos += 4;
      const records = [];
      for (let k = 0; k < c; k++) {
        const no = u32(data, pos);
        const fields = [u16(data, pos + 4), u16(data, pos + 6), u32(data, pos + 8), u16(data, pos + 12),
          u16(data, pos + 14), data[pos + 16], data[pos + 17], u16(data, pos + 18)];
        pos += REC;
        const size = data[no];
        const raw = data.slice(no + 1, no + 1 + size);
        if (size % 2 !== 0 || raw.length !== size) throw new InputError("ccd", "測速點名稱格式不符。");
        dec.decode(raw);
        records.push({ fields, raw });
        names.push([no, raw]);
      }
      tiles.push(records);
    }
    for (const [off, raw] of names) {
      if (pos !== off) throw new InputError("ccd", "測速點名稱位置不符。");
      pos += raw.length + 1;
    }
    if (pos !== data.length) throw new InputError("ccd", "測速點資料長度不符。");
    return { header: [n, x0, y0, x1, y1], tiles };
  }

  function rebuildCcd(header, tiles) {
    const n = header[0];
    if (n !== tiles.length) throw new InputError("ccd", "測速點格網不符。");
    let off = 20 + 4 * n;
    const offsets = [];
    for (const t of tiles) {
      offsets.push(t === null ? 0xffffffff : off);
      if (t !== null) off += 4 + t.length * REC;
    }
    let nameOff = off;
    const bodyParts = [], nameParts = [];
    let bodyLen = 0, namesLen = 0;
    for (const t of tiles) {
      if (t === null) continue;
      const cnt = new Uint8Array(4); putU32(cnt, 0, t.length); bodyParts.push(cnt); bodyLen += 4;
      for (const { fields, raw } of t) {
        if (raw.length > 254 || raw.length % 2 !== 0) throw new InputError("ccd", "測速點名稱長度不符。");
        const r = new Uint8Array(REC);
        putU32(r, 0, nameOff + namesLen);
        r[4] = fields[0] & 255; r[5] = fields[0] >> 8;
        r[6] = fields[1] & 255; r[7] = fields[1] >> 8;
        putU32(r, 8, fields[2]);
        r[12] = fields[3] & 255; r[13] = fields[3] >> 8;
        r[14] = fields[4] & 255; r[15] = fields[4] >> 8;
        r[16] = fields[5]; r[17] = fields[6];
        r[18] = fields[7] & 255; r[19] = fields[7] >> 8;
        bodyParts.push(r); bodyLen += REC;
        const nm = new Uint8Array(1 + raw.length); nm[0] = raw.length; nm.set(raw, 1);
        nameParts.push(nm); namesLen += nm.length;
      }
    }
    const out = new Uint8Array(20 + 4 * n + bodyLen + namesLen);
    header.forEach((v, i) => putU32(out, 4 * i, v));
    offsets.forEach((v, i) => putU32(out, 20 + 4 * i, v));
    let p = 20 + 4 * n;
    for (const b of bodyParts) { out.set(b, p); p += b.length; }
    for (const b of nameParts) { out.set(b, p); p += b.length; }
    return out;
  }

  function countCcd(tiles) { let c = 0; for (const t of tiles) if (t !== null) c += t.length; return c; }

  // Python 3 round()：四捨六入五成雙，並以實際浮點值判斷
  function pyRound(x) {
    const f = Math.floor(x);
    const d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }

  function utf16leBytes(str) {
    const out = new Uint8Array(str.length * 2);
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); out[2 * i] = c & 255; out[2 * i + 1] = c >> 8; }
    return out;
  }

  // 對應 zinger_updater_cli.add_new_cameras
  function addNewCameras(ccdRaw, newCams) {
    const { header, tiles } = parseCcd(ccdRaw);
    const [, x0, y0, x1, y1] = header;
    const gw = x1 - x0 + 1;
    const mod = tiles.map((t) => (t === null ? null : t.map((r) => ({ fields: r.fields.slice(), raw: r.raw }))));
    let added = 0;
    for (const nc of newCams) {
      const rx = pyRound((nc.lon + 180.0) * 1e5);
      const ry = pyRound((nc.lat + 90.0) * 1e5);
      const gx = Math.floor(rx / 20000), gy = Math.floor(ry / 20000);
      if (!(x0 <= gx && gx <= x1 && y0 <= gy && gy <= y1)) continue;
      const ti = (gy - y0) * gw + (gx - x0);
      const fields = [rx - gx * 20000, ry - gy * 20000, nc.snapped_rdw_tile_idx, nc.snapped_rdw_line_idx,
        0xffff, parseInt(nc.computed_f5_hex, 16), nc.computed_f6, 0xffff];
      const base = nc.address || (nc.city + nc.district);
      const text = Array.from(base).slice(0, 40).join("") + (nc.direct ? "(" + Array.from(nc.direct).slice(0, 4).join("") + ")" : "");
      const label = utf16leBytes(text).slice(0, 254);
      if (mod[ti] === null) mod[ti] = [];
      mod[ti].push({ fields, raw: label });
      added++;
    }
    return { data: rebuildCcd(header, mod), added, total: countCcd(mod) };
  }

  function patchBytes(raw, list, what) {
    const b = raw.slice();
    for (const p of list) {
      if (b[p.rel] !== p.old) throw new InputError("byte_mismatch", what + "內容與原廠不符，已停止處理。");
      b[p.rel] = p.new;
    }
    return b;
  }

  // ---------- 版本日期 ----------
  function taipeiDate(d) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d || new Date());
    const g = (t) => parts.find((p) => p.type === t).value;
    return g("year") + g("month") + g("day");
  }

  function stampVersionDat(raw, ymd) {
    if (raw.length !== 4 || hex(raw) !== OEM_VERSION_HEX) throw new InputError("version", "Version.dat 內容與原廠不符。");
    if (!/^\d{8}$/.test(ymd)) throw new Error("bad date");
    const out = new Uint8Array(4);
    putU32(out, 0, parseInt(ymd, 10)); // 原廠格式：存十進位日期數字，車機以十六進位顯示（20250721 顯示為 TW.1350061）
    return out;
  }
  function versionDisplay(raw) { return "TW." + u32(raw, 0).toString(16).toUpperCase(); }

  function stampStringIni(raw, ymd) {
    if (!/^\d{8}$/.test(ymd)) throw new Error("bad date");
    if (!(raw[0] === 0xff && raw[1] === 0xfe)) throw new InputError("string_ini", "String.ini 不是 UTF-16LE 格式。");
    const needle = utf16leBytes('"' + OEM_KERNEL + '"');
    const hits = [];
    outer: for (let i = 0; i + needle.length <= raw.length; i += 2) {
      for (let j = 0; j < needle.length; j++) if (raw[i + j] !== needle[j]) continue outer;
      hits.push(i);
    }
    if (hits.length !== 2) throw new InputError("string_ini", "String.ini 內的版本標籤與原廠不符。");
    // 兩個值都必須位於 [KERNEL_VERSION] 這一行
    const text = new TextDecoder("utf-16le").decode(raw.slice(2));
    const line = text.split(/\r?\n/).find((l) => l.includes("[KERNEL_VERSION]") && l.includes('"' + OEM_KERNEL + '"'));
    if (!line || line.split('"' + OEM_KERNEL + '"').length !== 3) throw new InputError("string_ini", "String.ini 內的版本標籤與原廠不符。");
    const suffix = utf16leBytes("_" + ymd);
    const out = new Uint8Array(raw.length + suffix.length * hits.length);
    let src = 0, dst = 0;
    for (const h of hits) {
      const end = h + needle.length - 2; // 結尾引號之前
      out.set(raw.subarray(src, end), dst); dst += end - src;
      out.set(suffix, dst); dst += suffix.length;
      src = end;
    }
    out.set(raw.subarray(src), dst);
    return { data: out, before: OEM_KERNEL, after: OEM_KERNEL + "_" + ymd, line };
  }

  // ---------- 輸入檢查 ----------
  async function inspectInput(file, plan, onProgress) {
    const name = (file.name || "").toLowerCase();
    const size = file.size;
    const reader = blobReader(file);
    const magic = size >= 2 ? await reader.read(0, 2) : new Uint8Array(0);
    if (magic.length === 2 && magic[0] === 0x4d && magic[1] === 0x5a) {
      throw new InputError("exe", "這是下載下來的 .exe 自動解壓縮檔，還不是 AppUpd.spd。請先在電腦上執行（解壓縮）它，取得 AppUpd.spd 後再載入。");
    }
    if (size !== OEM_SIZE) {
      if (size === UNSTAMPED_OUTPUT.size || (size > OEM_SIZE && size < OEM_SIZE + 200000)) {
        throw new InputError("already_updated", "這個檔案的大小與原廠 AppUpd.spd 不同，可能是已經更新過的輸出檔。請載入原廠、未修改過的 AppUpd.spd。");
      }
      throw new InputError("wrong_size", "這個檔案的大小（" + size.toLocaleString("en-US") + " bytes）與原廠 AppUpd.spd（" + OEM_SIZE.toLocaleString("en-US") + " bytes）不同，不是支援的原廠檔案。");
    }
    let idx;
    try { idx = await readIndex(reader); }
    catch (e) { if (e instanceof InputError) throw new InputError(e.code, "無法把這個檔案當作原廠 AppUpd.spd 讀取：" + e.message); throw e; }
    if (idx.files.length !== 617 || idx.dirs.length !== 50) throw new InputError("bad_format", "這個 AppUpd.spd 的內容結構與支援的原廠版本不同。");
    const by = {};
    for (const f of idx.files) by[f.path] = f;
    const checks = [[CCD, plan.members[CCD]], [RDW, plan.members[RDW]], [VERSION, plan.members[VERSION]], [STRING_INI, plan.members[STRING_INI]]];
    const members = {};
    for (const [path, exp] of checks) {
      const m = by[path];
      if (!m) throw new InputError("missing_member", "這個 AppUpd.spd 缺少 " + path + "，不是支援的原廠檔案。");
      if (m.offset !== exp.offset || m.size !== exp.size) throw new InputError("member_layout", path + " 的位置或大小與原廠版本不同，可能不是支援的版本或已經更新過。");
      members[path] = await reader.read(m.offset, m.size);
      if (onProgress) onProgress(path);
    }
    const hashes = {
      [CCD]: await sha256Hex(members[CCD]),
      [RDW]: await sha256Hex(members[RDW]),
    };
    if (hashes[CCD] !== OEM_CCD_SHA256) throw new InputError("ccd_hash", "測速點資料（TW.CCD）與原廠版本不同，這個檔案可能已經更新過，或不是支援的原廠版本。");
    if (hashes[RDW] !== OEM_RDW_SHA256) throw new InputError("rdw_hash", "道路資料（TW.RDW）與原廠版本不同，這個檔案可能已經更新過，或不是支援的原廠版本。");
    if (await sha256Hex(members[STRING_INI]) !== OEM_STRING_SHA256) throw new InputError("string_hash", "版本標籤資料（String.ini）與原廠版本不同，這個檔案可能已經更新過，或不是支援的原廠版本。");
    if (hex(members[VERSION]) !== OEM_VERSION_HEX) throw new InputError("version_mismatch", "圖資版本資料與原廠版本不同，這個檔案可能已經更新過或不是支援的版本。");
    return { index: idx, by, members, hashes, name };
  }

  function blobReader(blob) {
    return {
      size: blob.size,
      async read(offset, length) { return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()); },
    };
  }

  // ---------- 產生更新後的成員 ----------
  function buildReplacements(members, plan, opts) {
    const stamp = opts && opts.stamp !== false;
    const ymd = (opts && opts.date) || taipeiDate();
    const ccdPatched = patchBytes(members[CCD], plan.camera_updates.map((p) => ({ rel: p.offset_in_ccd, old: p.old_byte, new: p.new_byte })), "測速點資料");
    const added = addNewCameras(ccdPatched, plan.new_cameras);
    if (added.added !== plan.new_cameras.length) throw new InputError("add", "新增測速點數量不符。");
    const rdw = patchBytes(members[RDW], plan.road_patches.map((p) => ({ rel: p.offset_in_rdw, old: p.old_byte, new: p.new_byte })), "道路資料");
    const repl = {};
    repl[CCD] = added.data;
    repl[RDW] = rdw;
    const summary = {
      cameraUpdates: plan.camera_updates.length,
      newCameras: added.added,
      roadPatches: plan.road_patches.length,
      camerasBefore: countCcd(parseCcd(members[CCD]).tiles),
      camerasAfter: added.total,
      date: ymd,
      stamped: stamp,
      versionBefore: versionDisplay(members[VERSION]),
      versionAfter: versionDisplay(members[VERSION]),
      kernelBefore: OEM_KERNEL,
      kernelAfter: OEM_KERNEL,
    };
    if (stamp) {
      repl[VERSION] = stampVersionDat(members[VERSION], ymd);
      const s = stampStringIni(members[STRING_INI], ymd);
      repl[STRING_INI] = s.data;
      summary.versionAfter = versionDisplay(repl[VERSION]);
      summary.kernelAfter = s.after;
    }
    return { replacements: repl, summary };
  }

  // ---------- 組合輸出（Blob 片段，不需把整個檔案讀進記憶體） ----------
  // 回傳 { parts, size, layout }；parts 可直接 new Blob(parts)
  async function assembleParts(file, index, replacements) {
    const parts = [];
    const layout = [];
    let cursor = 0; // 來源讀取位置
    let outPos = 0;
    const push = (p, len) => { parts.push(p); outPos += len; };
    const items = index.files;
    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      const prefixEnd = m.offset - 4;
      if (prefixEnd > cursor) push(file.slice(cursor, prefixEnd), prefixEnd - cursor);
      const rep = replacements[m.path];
      const newSize = rep ? (rep.size !== undefined ? rep.size : rep.length) : m.size;
      const sz = new Uint8Array(4); putU32(sz, 0, newSize);
      push(sz, 4);
      if (rep) { push(rep, newSize); layout.push({ path: m.path, offset: outPos, size: newSize, replaced: true }); }
      else { push(file.slice(m.offset, m.offset + m.size), m.size); layout.push({ path: m.path, offset: outPos, size: m.size, replaced: false }); }
      cursor = m.offset + m.size;
    }
    if (cursor !== file.size) throw new InputError("trailing", "來源檔案結尾異常。");
    return { parts, size: outPos, layout };
  }

  async function sha256Blob(blob, onProgress) {
    // 以串流方式計算，避免一次載入 1.2 GB
    if (typeof crypto.subtle === "undefined") throw new Error("no crypto");
    // WebCrypto 不支援串流，改用分段讀取 + 內建不了增量，因此使用純 JS SHA-256
    const h = new Sha256();
    const CH = 8 * 1024 * 1024;
    for (let off = 0; off < blob.size; off += CH) {
      const b = new Uint8Array(await blob.slice(off, Math.min(blob.size, off + CH)).arrayBuffer());
      h.update(b);
      if (onProgress) onProgress(Math.min(blob.size, off + CH) / blob.size);
    }
    return h.hex();
  }

  // 純 JS SHA-256（增量）
  class Sha256 {
    constructor() {
      this.h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
      this.buf = new Uint8Array(64); this.bufLen = 0; this.total = 0; this.w = new Uint32Array(64);
    }
    _block(b, o) {
      const w = this.w, H = this.h;
      for (let i = 0; i < 16; i++) w[i] = (b[o + 4 * i] << 24) | (b[o + 4 * i + 1] << 16) | (b[o + 4 * i + 2] << 8) | b[o + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], hh = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & bb) ^ (a & c) ^ (bb & c);
        const t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + hh) | 0;
    }
    update(data) {
      let p = 0;
      this.total += data.length;
      if (this.bufLen) {
        const need = 64 - this.bufLen;
        const take = Math.min(need, data.length);
        this.buf.set(data.subarray(0, take), this.bufLen); this.bufLen += take; p = take;
        if (this.bufLen === 64) { this._block(this.buf, 0); this.bufLen = 0; }
      }
      while (p + 64 <= data.length) { this._block(data, p); p += 64; }
      if (p < data.length) { this.buf.set(data.subarray(p), 0); this.bufLen = data.length - p; }
      return this;
    }
    hex() {
      const bitLen = this.total * 8;
      const padLen = this.bufLen < 56 ? 64 : 128;
      const pad = new Uint8Array(padLen);
      pad.set(this.buf.subarray(0, this.bufLen));
      pad[this.bufLen] = 0x80;
      const hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
      pad[padLen - 8] = hi >>> 24; pad[padLen - 7] = (hi >>> 16) & 255; pad[padLen - 6] = (hi >>> 8) & 255; pad[padLen - 5] = hi & 255;
      pad[padLen - 4] = lo >>> 24; pad[padLen - 3] = (lo >>> 16) & 255; pad[padLen - 2] = (lo >>> 8) & 255; pad[padLen - 1] = lo & 255;
      for (let o = 0; o < padLen; o += 64) this._block(pad, o);
      return Array.from(this.h, (x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
    }
  }
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

  return {
    HEADER, OEM_SIZE, OEM_SHA256, CCD, RDW, VERSION, STRING_INI, OEM_KERNEL, UNSTAMPED_OUTPUT,
    InputError, readIndex, parseCcd, rebuildCcd, countCcd, pyRound, addNewCameras, patchBytes,
    taipeiDate, stampVersionDat, versionDisplay, stampStringIni, inspectInput, blobReader,
    buildReplacements, assembleParts, sha256Blob, sha256Hex, Sha256, hex,
  };
});
