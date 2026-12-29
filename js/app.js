/* 頁面流程：載入本機檔案、檢查、產生、下載。不會上傳任何檔案。 */
(function () {
  "use strict";
  const E = window.ZingerEngine;
  const $ = (id) => document.getElementById(id);
  const fileInput = $("file"), drop = $("drop"), fileInfo = $("fileInfo");
  const runBtn = $("run"), progressWrap = $("progressWrap"), progress = $("progress"), progressText = $("progressText");
  const errorBox = $("error"), result = $("result"), summary = $("summary"), download = $("download");

  let plan = null;
  let currentFile = null;
  let checked = null;
  let downloadUrl = null;
  let busy = false;

  const fmt = (n) => Number(n).toLocaleString("en-US");

  function setProgress(pct, text) {
    progressWrap.hidden = false;
    progress.value = Math.max(0, Math.min(100, pct));
    if (text) progressText.textContent = text;
  }
  function showError(msg) { errorBox.textContent = msg; errorBox.hidden = false; }
  function clearError() { errorBox.hidden = true; errorBox.textContent = ""; }
  function clearResult() {
    result.hidden = true;
    if (downloadUrl) { URL.revokeObjectURL(downloadUrl); downloadUrl = null; }
  }

  async function loadPlan() {
    const res = await fetch("data/verified_plan.json", { cache: "no-cache" });
    if (!res.ok) throw new Error("無法載入更新資料。");
    plan = await res.json();
    const d = plan.data_info || {};
    $("dataInfo").textContent = "本工具使用事先準備好的比對結果：政府測速點資料為 " + (d.camera_data_date || "2026-12-28") +
      " 版本，OpenStreetMap 台灣圖資為 " + (d.osm_data_date || "2026-12-28") +
      " 版本。網頁不會即時重新下載或比對最新資料；之後若政府或 OSM 資料更新，需要更新本工具內附的比對結果才會反映在輸出中。";
  }

  async function onFile(file) {
    if (!file || busy) return;
    clearError(); clearResult();
    progressWrap.hidden = true;
    checked = null; currentFile = null; runBtn.disabled = true;
    fileInfo.textContent = "正在檢查 " + file.name + " ...";
    try {
      if (!plan) await loadPlan();
      const info = await E.inspectInput(file, plan);
      checked = info; currentFile = file;
      const ymd = E.taipeiDate();
      fileInfo.textContent = "已載入 " + file.name + "（" + fmt(file.size) + " bytes），確認是支援的原廠 AppUpd.spd。今天的日期標記：" + ymd + "。";
      runBtn.disabled = false;
    } catch (e) {
      fileInfo.textContent = "";
      showError(e && e.code ? e.message : "讀取檔案時發生問題：" + (e && e.message ? e.message : e));
    }
  }

  async function run() {
    if (!checked || !currentFile || busy) return;
    busy = true; runBtn.disabled = true; clearError(); clearResult();
    const t0 = performance.now();
    try {
      setProgress(5, "正在讀取需要更新的資料 ...");
      // 重新檢查一次，避免載入後檔案有變動
      const info = await E.inspectInput(currentFile, plan);
      setProgress(25, "正在更新測速點與道路速限 ...");
      const ymd = E.taipeiDate();
      const built = E.buildReplacements(info.members, plan, { stamp: true, date: ymd });
      setProgress(40, "正在組合完整的 AppUpd.spd ...");
      const asm = await E.assembleParts(currentFile, info.index, built.replacements);
      const blob = new Blob(asm.parts, { type: "application/octet-stream" });
      if (blob.size !== asm.size) throw new Error("組合後的檔案大小不符。");
      setProgress(50, "正在檢查輸出檔 ...");
      const outIdx = await E.readIndex(E.blobReader(blob));
      if (outIdx.files.length !== 617 || outIdx.dirs.length !== 50 || outIdx.header !== "AS_V27") throw new Error("輸出檔結構檢查未通過。");
      const outBy = {};
      for (const f of outIdx.files) outBy[f.path] = f;
      const ccdOut = await E.blobReader(blob).read(outBy[E.CCD].offset, outBy[E.CCD].size);
      const camCount = E.countCcd(E.parseCcd(ccdOut).tiles);
      if (camCount !== built.summary.camerasAfter) throw new Error("輸出檔的測速點筆數檢查未通過。");
      const verOut = await E.blobReader(blob).read(outBy[E.VERSION].offset, outBy[E.VERSION].size);
      if (E.versionDisplay(verOut) !== "TW." + parseInt(ymd, 10).toString(16).toUpperCase()) throw new Error("輸出檔的版本日期檢查未通過。");
      const sha = await E.sha256Blob(blob, (p) => setProgress(50 + p * 48, "正在計算輸出檔的 SHA-256 ..."));
      downloadUrl = URL.createObjectURL(blob);
      download.href = downloadUrl;
      download.download = "AppUpd.spd";
      const s = built.summary;
      const rows = [
        ["輸出檔案", "AppUpd.spd（" + fmt(blob.size) + " bytes）"],
        ["SHA-256", sha],
        ["測速點筆數", fmt(s.camerasBefore) + " → " + fmt(camCount)],
        ["既有測速點更新", s.cameraUpdates + " 筆"],
        ["新增政府測速點", s.newCameras + " 筆"],
        ["道路速限更新（OpenStreetMap）", s.roadPatches + " 筆"],
        ["圖資版本", s.versionBefore + " → " + s.versionAfter + "（" + ymd + "）"],
        ["軟體版本標籤", s.kernelBefore + " → " + s.kernelAfter],
        ["日期標記", ymd + "（台北時間）"],
        ["耗時", ((performance.now() - t0) / 1000).toFixed(1) + " 秒"],
      ];
      summary.innerHTML = "";
      for (const [k, v] of rows) {
        const dt = document.createElement("dt"); dt.textContent = k;
        const dd = document.createElement("dd"); dd.textContent = v;
        summary.appendChild(dt); summary.appendChild(dd);
      }
      setProgress(100, "完成。");
      result.hidden = false;
      window.__zingerLastResult = { size: blob.size, sha256: sha, summary: s, cameras: camCount };
    } catch (e) {
      progressWrap.hidden = true;
      showError(e && e.code ? e.message : "產生更新檔時發生問題：" + (e && e.message ? e.message : e));
    } finally {
      busy = false;
      runBtn.disabled = !checked;
    }
  }

  fileInput.addEventListener("change", () => onFile(fileInput.files[0]));
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) onFile(f); });
  runBtn.addEventListener("click", run);
  loadPlan().catch((e) => showError(e.message));
})();
