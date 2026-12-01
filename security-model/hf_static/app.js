"use strict";
const $ = (id) => document.getElementById(id);
let inputText = null, records = [], blobURL = null, threshold = 0, busy = false;
const worker = new Worker("worker.js");
function status(text, error = false) { $("status").textContent = text; $("status").className = error ? "error" : ""; }
async function selectFile(file) {
  if (!file || busy) return;
  if (file.size > 15 * 1024 * 1024) { inputText = null; $("analyze").disabled = true; status("File exceeds 15 MiB.", true); return; }
  inputText = await file.text(); $("filename").textContent = file.name;
  $("example").value = ""; $("analyze").disabled = false; status("Ready. Analysis runs locally in this browser.");
}
$("file").addEventListener("change", (event) => selectFile(event.target.files[0]));
for (const event of ["dragover", "dragleave", "drop"]) $("drop").addEventListener(event, (e) => {
  e.preventDefault(); $("drop").classList.toggle("over", event === "dragover");
  if (event === "drop") selectFile(e.dataTransfer.files[0]);
});
$("example").addEventListener("change", async (event) => {
  if (!event.target.value || busy) return;
  $("analyze").disabled = true;
  try {
    status("Loading synthetic example…");
    const response = await fetch("examples/" + encodeURIComponent(event.target.value));
    if (!response.ok) throw Error("Example could not be loaded");
    inputText = await response.text(); $("filename").textContent = event.target.value;
    $("analyze").disabled = false; status("Example ready. Click Analyze CSV.");
  } catch (error) { inputText = null; status(error.message, true); }
});
$("analyze").addEventListener("click", () => {
  if (inputText === null || busy) return;
  busy = true; $("analyze").disabled = true; $("example").disabled = true; $("file").disabled = true;
  status("Scoring with the frozen forest and checking rule state…");
  worker.postMessage({ text: inputText });
});
function done() { busy = false; $("analyze").disabled = inputText === null; $("example").disabled = false; $("file").disabled = false; }
worker.onmessage = ({ data }) => {
  done(); if (data.error) { status(data.error, true); return; }
  const s = data.summary; records = data.records; threshold = s.threshold;
  for (const [id, value] of Object.entries({ rows: s.rows, scored: s.scored_windows,
    alerts: s.combined_alerts ?? s.model_alerts, safety: s.safety_bypass_rows })) $(id).textContent = value === null ? "—" : value.toLocaleString();
  $("threshold").textContent = threshold.toFixed(6); $("mode").textContent = s.input_type;
  $("table-note").textContent = `Showing ${Math.min(300, records.length).toLocaleString()} of ${records.length.toLocaleString()} rows. ${s.unscored_rows} rows have no score. Downloads include every row.`;
  const body = $("records"); body.replaceChildren();
  for (const row of records.slice(0, 300)) {
    const tr = document.createElement("tr");
    for (const value of [row.row, row.timestamp_s === "" ? "—" : Number(row.timestamp_s).toFixed(3),
      row.model_score === null ? "—" : row.model_score.toFixed(6), row.rule_reasons || "—"]) {
      const cell = document.createElement("td"); cell.textContent = value; tr.appendChild(cell);
    }
    const cell = document.createElement("td"), label = document.createElement("span");
    const alert = row.combined_flagged ?? row.model_flagged;
    label.className = "state " + (row.safety_bypass ? "safety" : alert ? "alert" : !row.model_scored ? "warmup" : "");
    label.textContent = row.safety_bypass ? "Safety bypass" : alert ? "Alert" : !row.model_scored ? "Unscored" : "Within baseline";
    cell.appendChild(label); tr.appendChild(cell); body.appendChild(tr);
  }
  if (blobURL) URL.revokeObjectURL(blobURL);
  blobURL = URL.createObjectURL(new Blob([data.csv], { type: "text/csv;charset=utf-8" }));
  $("download").href = blobURL; $("download").hidden = false;
  status(`Complete. ${s.sessions} session(s) analyzed in your browser. No commands were transmitted.`); draw();
};
worker.onerror = () => { done(); status("The inference worker failed. Reload the Space and try again.", true); };
function draw() {
  const canvas = $("chart"), width = canvas.clientWidth, height = canvas.clientHeight, scale = window.devicePixelRatio || 1;
  canvas.width = width * scale; canvas.height = height * scale;
  const ctx = canvas.getContext("2d"); ctx.scale(scale, scale); ctx.clearRect(0, 0, width, height);
  const left = 39, right = 13, top = 15, bottom = 25, w = width - left - right, h = height - top - bottom;
  const points = records.filter((r) => r.model_scored);
  const min = Math.min(.3, threshold - .05), max = Math.max(.8, threshold + .05);
  const y = (score) => top + h * (1 - (score - min) / (max - min));
  ctx.font = "10px system-ui";
  for (let i = 0; i <= 4; i++) {
    const value = min + (max - min) * i / 4, lineY = y(value);
    ctx.strokeStyle = "#edf1f5"; ctx.beginPath(); ctx.moveTo(left, lineY); ctx.lineTo(width - right, lineY); ctx.stroke();
    ctx.fillStyle = "#8598a8"; ctx.fillText(value.toFixed(2), 4, lineY + 3);
  }
  if (points.length) {
    ctx.strokeStyle = "#c65a5a"; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(left, y(threshold)); ctx.lineTo(width - right, y(threshold)); ctx.stroke(); ctx.setLineDash([]);
    ctx.strokeStyle = "#267c9c"; ctx.lineWidth = 1.4; ctx.beginPath();
    const stride = Math.max(1, Math.ceil(points.length / 2000));
    for (let i = 0; i < points.length; i += stride) {
      const point = points[i], x = left + w * (point.row - 1) / Math.max(1, records.length - 1);
      if (i === 0) ctx.moveTo(x, y(point.model_score)); else ctx.lineTo(x, y(point.model_score));
    }
    ctx.stroke(); ctx.fillStyle = "#8598a8"; ctx.fillText("Input row 1", left, height - 5);
    ctx.fillText(String(records.length), width - right - 30, height - 5);
  } else { ctx.fillStyle = "#8598a8"; ctx.fillText("No scored windows yet", left + 20, height / 2); }
}
new ResizeObserver(draw).observe($("chart"));
fetch("model_info.json").then((r) => r.json()).then((info) => {
  threshold = info.threshold; $("threshold").textContent = threshold.toFixed(6);
  $("model-info").textContent = `${info.trees} trees · ${info.features} features · ${info.training_windows.toLocaleString()} simulated training windows`;
  draw();
}).catch(() => status("Model metadata could not be loaded. Reload the Space.", true));
