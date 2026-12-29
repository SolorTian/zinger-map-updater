// Node tests: container parsing, CCD codec, patches, version stamp, assembly and reversal.
// If ZINGER_PY_REF points to a folder with archive_index.py and ccd_codec.py, results are cross-checked with Python.
// The OEM file is not in the repo; set ZINGER_OEM_SPD to run the real-file test.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const E = require("../js/engine.js");

const plan = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/verified_plan.json"), "utf8"));
const PY = process.env.ZINGER_PY_REF;
const CRLF = String.fromCharCode(13, 10);

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function str(name) { const v = Buffer.from(name + String.fromCharCode(0), "utf16le"); return Buffer.concat([u32(name.length + 1), v]); }
function entry(name, data) { return Buffer.concat([str(name), u32(data.length), data]); }
function tmp(name, buf) { const d = fs.mkdtempSync(path.join(os.tmpdir(), "zinger-")); const p = path.join(d, name); fs.writeFileSync(p, buf); return p; }
function py(code, args) { return JSON.parse(execFileSync("python3", ["-c", code, ...args], { encoding: "utf8" })); }

function synthCcd() {
  const header = [4, 10, 20, 11, 21];
  const lab = (s) => new Uint8Array(Buffer.from(s, "utf16le"));
  const tiles = [
    [{ fields: [100, 200, 5, 6, 0xffff, 0x51, 7, 0xffff], raw: lab("測試一路(北向)") }, { fields: [300, 400, 7, 8, 0xffff, 0x61, 0, 0xffff], raw: lab("") }],
    null, [],
    [{ fields: [1, 2, 3, 4, 0xffff, 0x37, 5, 0xffff], raw: lab("abc") }],
  ];
  return Buffer.from(E.rebuildCcd(header, tiles));
}

const INI_TEXT = ['[KERNEL_VERSION]	= "179" "TW_R1_PA30M_027_DN"   "TW_R1_PA30M_027_DN"', "[OTHER]", "x=1", ""].join(CRLF);
function iniBytes(text) { return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]); }

function synthSpd() {
  const ccd = synthCcd();
  const rdw = Buffer.alloc(1024); for (let i = 0; i < rdw.length; i++) rdw[i] = i & 255;
  const parts = [str("AS_V27"), str("SPD CopyRight"), str("\\USER\\PTW\\"),
    u32(2), u32(1),
    str("MAP"), u32(1), u32(1),
    str("TW"), u32(0), u32(2),
    entry("TW.CCD", ccd), entry("TW.RDW", rdw),
    entry("Version.dat", Buffer.from("61003501", "hex")),
    str("media"), u32(1), u32(0),
    str("nuroui"), u32(1), u32(0),
    str("data"), u32(0), u32(1),
    entry("String.ini", iniBytes(INI_TEXT)),
    entry("readme.txt", Buffer.from("hello world"))];
  return Buffer.concat(parts);
}

test("container index matches structure", async () => {
  const spd = synthSpd();
  const idx = await E.readIndex(E.blobReader(new Blob([spd])));
  assert.equal(idx.header, "AS_V27");
  assert.deepEqual(idx.files.map((f) => f.path), ["/MAP/TW/TW.CCD", "/MAP/TW/TW.RDW", "/MAP/Version.dat", "/media/nuroui/data/String.ini", "/readme.txt"]);
  assert.equal(idx.dirs.length, 6);
  for (const f of idx.files) assert.equal(spd.readUInt32LE(f.offset - 4), f.size);
  if (PY) {
    const ref = py("import sys,json,os;sys.path.insert(0,sys.argv[1]);import archive_index;f=open(sys.argv[2],'rb');print(json.dumps(archive_index.index(f,os.path.getsize(sys.argv[2]))))", [PY, tmp("synth.spd", spd)]);
    assert.deepEqual(idx.files, ref[0]);
    assert.deepEqual(idx.dirs, ref[1]);
  }
});

test("container rejects non-SPD and truncated data", async () => {
  await assert.rejects(E.readIndex(E.blobReader(new Blob([Buffer.from("MZ nothing like an spd file here")] ))));
  const spd = synthSpd();
  await assert.rejects(E.readIndex(E.blobReader(new Blob([spd.subarray(0, spd.length - 3)]))));
});

test("CCD parse/rebuild round trip", () => {
  const ccd = synthCcd();
  const p = E.parseCcd(new Uint8Array(ccd));
  assert.deepEqual(p.header, [4, 10, 20, 11, 21]);
  assert.equal(E.countCcd(p.tiles), 3);
  assert.ok(Buffer.from(E.rebuildCcd(p.header, p.tiles)).equals(ccd));
  if (PY) {
    const ref = py("import sys,json;sys.path.insert(0,sys.argv[1]);import ccd_codec;h,t=ccd_codec.parse(open(sys.argv[2],'rb').read());print(json.dumps({'h':h,'n':sum(len(x) for x in t if x is not None),'labels':[r[1].hex() for x in t if x for r in x],'fields':[list(r[0]) for x in t if x for r in x]}))", [PY, tmp("TW.CCD", ccd)]);
    assert.deepEqual(p.header, ref.h);
    assert.equal(E.countCcd(p.tiles), ref.n);
    const labels = [], fields = [];
    for (const t of p.tiles) if (t) for (const r of t) { labels.push(Buffer.from(r.raw).toString("hex")); fields.push(r.fields); }
    assert.deepEqual(labels, ref.labels);
    assert.deepEqual(fields, ref.fields);
  }
});

test("Python-compatible rounding", () => {
  const cases = [[118.327385, 180], [24.486645, 90], [22.471855, 90], [120.490395, 180], [120.124985, 180], [121.369965, 180], [120.357925, 180], [23.026245, 90]];
  const js = cases.map(([v, b]) => E.pyRound((v + b) * 1e5));
  const ref = py("import sys,json;print(json.dumps([round((float(a)+float(b))*1e5) for a,b in json.loads(sys.argv[1])]))", [JSON.stringify(cases)]);
  assert.deepEqual(js, ref);
  const all = plan.new_cameras.map((c) => [E.pyRound((c.lon + 180) * 1e5), E.pyRound((c.lat + 90) * 1e5)]);
  const refAll = py("import sys,json;print(json.dumps([[round((c['lon']+180.0)*1e5), round((c['lat']+90.0)*1e5)] for c in json.load(open(sys.argv[1]))['new_cameras']]))", [path.join(__dirname, "../data/verified_plan.json")]);
  assert.deepEqual(all, refAll);
});

test("new camera records and labels match Python add_new_cameras", () => {
  const ccd = synthCcd();
  const cams = [
    { city: "金門縣", district: "金城鎮", address: "金城鎮西海路一段(水頭路段)", direct: "東西雙向", lon: -180 + (10 * 20000 + 123.5) / 1e5, lat: -90 + (20 * 20000 + 432) / 1e5, snapped_rdw_tile_idx: 5512, snapped_rdw_line_idx: 213, computed_f5_hex: "0x51", computed_f6: 0 },
    { city: "A", district: "B", address: "", direct: "大金往烈嶼(區間測速)", lon: -180 + (11 * 20000 + 5) / 1e5, lat: -90 + (21 * 20000 + 7) / 1e5, snapped_rdw_tile_idx: 1, snapped_rdw_line_idx: 2, computed_f5_hex: "0x62", computed_f6: 5 },
    { city: "X", district: "Y", address: "很長的地址".repeat(20), direct: "", lon: -180 + (10 * 20000 + 19999) / 1e5, lat: -90 + (20 * 20000 + 1) / 1e5, snapped_rdw_tile_idx: 3, snapped_rdw_line_idx: 4, computed_f5_hex: "0x71", computed_f6: 7 },
    { city: "Z", district: "W", address: "外面", direct: "北向", lon: 0, lat: 0, snapped_rdw_tile_idx: 3, snapped_rdw_line_idx: 4, computed_f5_hex: "0x71", computed_f6: 7 },
  ].concat(plan.new_cameras.slice(0, 0));
  const r = E.addNewCameras(new Uint8Array(ccd), cams);
  assert.equal(r.added, 3);
  assert.equal(r.total, 6);
  if (PY) {
    const code = [
      "import sys, json, copy",
      "sys.path.insert(0, sys.argv[1])",
      "import ccd_codec",
      "ccd = open(sys.argv[2], 'rb').read()",
      "cams = json.loads(sys.argv[3])",
      "hdr, tiles = ccd_codec.parse(ccd)",
      "_, x0, y0, x1, y1 = hdr",
      "gw = x1 - x0 + 1",
      "tiles_mod = copy.deepcopy(tiles)",
      "added = 0",
      "for nc in cams:",
      "    rx = int(round((nc['lon'] + 180.0) * 1e5))",
      "    ry = int(round((nc['lat'] + 90.0) * 1e5))",
      "    gx, gy = rx // 20000, ry // 20000",
      "    if not (x0 <= gx <= x1 and y0 <= gy <= y1):",
      "        continue",
      "    ti = (gy - y0) * gw + (gx - x0)",
      "    fields = (rx - gx * 20000, ry - gy * 20000, int(nc['snapped_rdw_tile_idx']), int(nc['snapped_rdw_line_idx']), 0xFFFF, int(nc['computed_f5_hex'], 16), int(nc['computed_f6']), 0xFFFF)",
      "    label = ((nc['address'] or (nc['city'] + nc['district']))[:40] + (('(' + nc['direct'][:4] + ')') if nc['direct'] else '')).encode('utf-16le')[:254]",
      "    if tiles_mod[ti] is None:",
      "        tiles_mod[ti] = []",
      "    tiles_mod[ti].append((fields, label))",
      "    added += 1",
      "print(json.dumps({'hex': ccd_codec.rebuild(hdr, tiles_mod).hex(), 'added': added}))",
    ].join("\n");
    const ref = py(code, [PY, tmp("c.ccd", ccd), JSON.stringify(cams)]);
    assert.equal(Buffer.from(r.data).toString("hex"), ref.hex);
    assert.equal(r.added, ref.added);
  }
});

test("byte patches check old bytes", () => {
  const raw = Uint8Array.from([1, 2, 3, 4]);
  assert.deepEqual(Array.from(E.patchBytes(raw, [{ rel: 1, old: 2, new: 9 }], "x")), [1, 9, 3, 4]);
  assert.throws(() => E.patchBytes(raw, [{ rel: 1, old: 7, new: 9 }], "x"));
  assert.deepEqual(Array.from(raw), [1, 2, 3, 4]);
});

test("plan contents and offsets", () => {
  assert.equal(plan.oem_spd_size, 1296108038);
  assert.equal(plan.oem_spd_sha256, E.OEM_SHA256);
  assert.equal(plan.camera_updates.length, 58);
  assert.equal(plan.new_cameras.length, 199);
  assert.equal(plan.road_patches.length, 92);
  assert.equal(plan.existing_ccd_records, 8541);
  assert.deepEqual([plan.members[E.CCD].offset, plan.members[E.CCD].size], [13029221, 371215]);
  assert.deepEqual([plan.members[E.RDW].offset, plan.members[E.RDW].size], [529527217, 45297888]);
  assert.deepEqual([plan.members[E.VERSION].offset, plan.members[E.VERSION].size], [679599809, 4]);
  assert.deepEqual([plan.members[E.STRING_INI].offset, plan.members[E.STRING_INI].size], [744853441, 22782]);
  for (const p of plan.camera_updates) assert.ok(p.offset_in_ccd >= 0 && p.offset_in_ccd < plan.members[E.CCD].size);
  for (const p of plan.road_patches) assert.ok(p.offset_in_rdw >= 0 && p.offset_in_rdw < plan.members[E.RDW].size);
  const text = fs.readFileSync(path.join(__dirname, "../data/verified_plan.json"), "utf8");
  assert.ok(!text.includes("gaexp") && !text.includes("C:\\\\"), "plan must not contain Windows user paths");
});

test("version stamp uses hex digits of the date", () => {
  const v = E.stampVersionDat(Uint8Array.from([0x61, 0x00, 0x35, 0x01]), "20261229");
  assert.equal(E.hex(v), "29122620");
  assert.equal(E.versionDisplay(v), "TW.20261229");
  assert.equal(E.versionDisplay(Uint8Array.from([0x61, 0x00, 0x35, 0x01])), "TW.1350061");
  assert.throws(() => E.stampVersionDat(Uint8Array.from([0, 0, 0, 0]), "20261229"));
  assert.equal(E.taipeiDate(new Date("2026-12-28T16:30:00Z")), "20261229");
  assert.equal(E.taipeiDate(new Date("2026-12-28T15:30:00Z")), "20261228");
});

test("String.ini stamp preserves BOM and other bytes", () => {
  const extra = iniBytes(INI_TEXT + '"TW_R1_PA30M_027_DN"' + CRLF);
  assert.throws(() => E.stampStringIni(new Uint8Array(extra), "20261229"));
  const ok = iniBytes(INI_TEXT);
  const r = E.stampStringIni(new Uint8Array(ok), "20261229");
  const expected = iniBytes(INI_TEXT.split("TW_R1_PA30M_027_DN").join("TW_R1_PA30M_027_DN_20261229"));
  assert.ok(Buffer.from(r.data).equals(expected));
  assert.equal(r.data[0], 0xff); assert.equal(r.data[1], 0xfe);
  assert.equal(r.data.length, ok.length + 2 * 9 * 2);
});

test("assemble replaces members, updates sizes, and reversal restores original", async () => {
  const spd = synthSpd();
  const blob = new Blob([spd]);
  const idx = await E.readIndex(E.blobReader(blob));
  const by = Object.fromEntries(idx.files.map((f) => [f.path, f]));
  const get = async (src, m) => new Uint8Array(await src.slice(m.offset, m.offset + m.size).arrayBuffer());
  const ccd = await get(blob, by[E.CCD]);
  const added = E.addNewCameras(ccd, [{ city: "a", district: "b", address: "新點", direct: "北向", lon: -180 + (10 * 20000 + 50) / 1e5, lat: -90 + (20 * 20000 + 60) / 1e5, snapped_rdw_tile_idx: 1, snapped_rdw_line_idx: 1, computed_f5_hex: "0x51", computed_f6: 0 }]);
  assert.equal(added.added, 1);
  const ver = await get(blob, by[E.VERSION]);
  const ini = await get(blob, by[E.STRING_INI]);
  const repl = {};
  repl[E.CCD] = added.data;
  repl[E.VERSION] = E.stampVersionDat(ver, "20261229");
  repl[E.STRING_INI] = E.stampStringIni(ini, "20261229").data;
  const asm = await E.assembleParts(blob, idx, repl);
  const out = new Blob(asm.parts);
  assert.equal(out.size, asm.size);
  const oi = await E.readIndex(E.blobReader(out));
  assert.equal(oi.files.length, idx.files.length);
  const oby = Object.fromEntries(oi.files.map((f) => [f.path, f]));
  assert.equal(oby[E.CCD].size, added.data.length);
  assert.ok(Buffer.from(await get(out, oby[E.CCD])).equals(Buffer.from(added.data)));
  assert.equal(E.versionDisplay(await get(out, oby[E.VERSION])), "TW.20261229");
  for (const p of ["/MAP/TW/TW.RDW", "/readme.txt"]) assert.ok(Buffer.from(await get(out, oby[p])).equals(Buffer.from(await get(blob, by[p]))));
  const restore = {};
  restore[E.CCD] = ccd; restore[E.VERSION] = ver; restore[E.STRING_INI] = ini;
  const back = await E.assembleParts(out, oi, restore);
  const bb = Buffer.from(await new Blob(back.parts).arrayBuffer());
  assert.ok(bb.equals(spd));
  assert.equal(await E.sha256Blob(new Blob([bb])), crypto.createHash("sha256").update(spd).digest("hex"));
});

test("incremental SHA-256 matches crypto", async () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 70000]) {
    const b = crypto.randomBytes(n);
    const k = n >> 1;
    assert.equal(new E.Sha256().update(new Uint8Array(b.subarray(0, k))).update(new Uint8Array(b.subarray(k))).hex(), crypto.createHash("sha256").update(b).digest("hex"));
  }
});

test("input checks refuse exe and wrong size", async () => {
  const exe = new Blob([Buffer.from([0x4d, 0x5a, 0, 0])]);
  await assert.rejects(E.inspectInput(exe, plan), (e) => e.code === "exe");
  await assert.rejects(E.inspectInput(new Blob([synthSpd()]), plan), (e) => e.code === "wrong_size");
});

const OEM = process.env.ZINGER_OEM_SPD;
test("real OEM file (optional)", { skip: !OEM }, async () => {
  const buf = fs.readFileSync(OEM);
  const file = new Blob([buf]);
  const info = await E.inspectInput(file, plan);
  const built = E.buildReplacements(info.members, plan, { stamp: false });
  const asm = await E.assembleParts(file, info.index, built.replacements);
  const out = new Blob(asm.parts);
  assert.equal(out.size, 1296119599);
  assert.equal(await E.sha256Blob(out), "f84d70f21be874c6ee73a1dd0a444654402e561d894a9e5da470c7cb630a744a");
});
