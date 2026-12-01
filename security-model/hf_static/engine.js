/* Portable inference for the exported frozen forest. No network or rover access. */
(function (root) {
  "use strict";
  const EPS = 1e-12; // Avoid treating cross-runtime power-function rounding as a threshold crossing.
  function number(value, name) {
    if (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))
      throw Error(`${name} must be numeric`);
    const result = Number(value);
    if (!Number.isFinite(result)) throw Error(`${name} must be finite`);
    return result;
  }
  function parseCSV(text, maxRows = 20000) {
    text = text.replace(/^\uFEFF/, "");
    const rows = []; let row = [], field = "", quoted = false, closed = false;
    function cell() { row.push(field); field = ""; closed = false; }
    function line() {
      cell();
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      if (rows.length > maxRows + 1) throw Error("CSV exceeds 20,000 rows; split it by session");
    }
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') { quoted = false; closed = true; }
        else field += c;
      } else if (c === '"' && !field && !closed) quoted = true;
      else if (c === ",") cell();
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; line(); }
      else { if (closed) throw Error("Unexpected text after a quoted CSV field"); field += c; }
    }
    if (quoted) throw Error("Unclosed quoted CSV field");
    if (field || row.length || closed) line();
    if (!rows.length) throw Error("CSV has no headers");
    const headers = rows.shift();
    if (new Set(headers).size !== headers.length) throw Error("CSV headers must be unique");
    if (!rows.length) throw Error("CSV contains no data rows");
    return { headers, rows: rows.map((values, i) => {
      if (values.length !== headers.length) throw Error(`CSV data row ${i + 1} has the wrong number of fields`);
      return Object.fromEntries(headers.map((name, j) => [name, values[j]]));
    }) };
  }
  function score(model, values) {
    if (values.length !== model.feature_names.length) throw Error("Expected 14 numerical features");
    const x = values.map((v) => Math.fround(number(v, "Feature")));
    if (x.some((v) => !Number.isFinite(v))) throw Error("Feature exceeds float32 range");
    let depth = 0;
    for (const tree of model.trees) {
      let node = 0;
      while (tree.left[node] !== -1) {
        node = x[tree.feature[node]] <= tree.threshold[node] ? tree.left[node] : tree.right[node];
      }
      depth += tree.path_length[node];
    }
    return Math.pow(2, model.denominator ? -depth / model.denominator : -1);
  }
  function decode(timestamp, wire) {
    const p = wire.trim().split(",");
    if (p.length !== 7 || p[0] !== "CMD") throw Error("Malformed command");
    const f = { t: timestamp, ver: number(p[1], "Version"), seq: number(p[2], "Sequence"),
                arm: number(p[3], "Arm"), fwd: number(p[4], "Forward"),
                turn: number(p[5], "Turn"), stop: number(p[6], "STOP") };
    if (!Number.isSafeInteger(f.ver) || !Number.isInteger(f.seq) || f.seq < 0 || f.seq > 4294967295 ||
        ![0, 1].includes(f.arm) || ![0, 1].includes(f.stop)) throw Error("Malformed command fields");
    return f;
  }
  function sum(values) { let s = 0, correction = 0; for (const x of values) {
    const t = s + x; correction += Math.abs(s) >= Math.abs(x) ? (s - t) + x : (x - t) + s; s = t;
  } return s + correction; }
  const mean = (v) => sum(v) / v.length;
  class State {
    constructor(model) { this.cfg = model.feature_config; this.rules = model.rule_config;
      this.frames = []; this.arrivals = []; this.lastArrival = null; this.high = null;
      this.motion = null; this.started = null; }
    observe(t, wire) {
      if (t < 0 || (this.lastArrival !== null && t < this.lastArrival))
        throw Error("Receiver timestamps must be nonnegative and nondecreasing within a session");
      const r = this.rules;
      this.arrivals = this.arrivals.filter((v) => v >= t - r.rate_window_s);
      this.arrivals.push(t); this.arrivals = this.arrivals.slice(-(r.max_frames_per_window + 1));
      this.lastArrival = t;
      const flood = this.arrivals.length > r.max_frames_per_window;
      let frame;
      try { frame = decode(t, wire); }
      catch (_) { return { frame: null, reasons: ["malformed_frame", ...(flood ? ["rate_limit"] : [])], bypass: false }; }
      const f = frame, step = this.high === null ? 1 : f.seq - this.high;
      const seqReason = step <= 0 ? "sequence_replay" : step > r.max_sequence_step ? "sequence_jump" : null;
      const versionOK = f.ver === r.expected_version;
      const axesOK = Math.abs(f.fwd) <= 1 && Math.abs(f.turn) <= 1;
      if (f.stop || !f.arm) {
        if (versionOK && !seqReason) this.high = f.seq;
        this.motion = { t, fwd: 0, turn: 0 };
        return { frame, reasons: [], bypass: true };
      }
      const reasons = [];
      if (!versionOK) reasons.push("version");
      if (!axesOK) reasons.push("axis_range");
      if (seqReason) reasons.push(seqReason);
      if (flood) reasons.push("rate_limit");
      if (this.motion) {
        const dt = t - this.motion.t;
        if (Math.abs(f.fwd - this.motion.fwd) > r.max_throttle_slew_per_s * dt + r.axis_tolerance) reasons.push("throttle_slew");
        if (Math.abs(f.turn - this.motion.turn) > r.max_steering_slew_per_s * dt + r.axis_tolerance) reasons.push("steering_slew");
      }
      if (versionOK && axesOK && !seqReason) this.high = f.seq;
      if (!reasons.length) this.motion = f;
      return { frame, reasons, bypass: false };
    }
    features(frame) {
      const c = this.cfg, t = frame.t;
      this.frames = this.frames.filter((f) => f.t >= t - c.window_seconds);
      if (this.frames.length >= Math.min(c.max_window_frames, 1000)) throw Error("Feature window capacity exceeded (1,000 commands)");
      if (this.started === null) this.started = t;
      this.frames.push(frame);
      if (t - this.started < c.window_seconds || this.frames.length < 2) return null;
      const frames = this.frames, gaps = [], throttle = [], steering = [], steps = [];
      for (let i = 1; i < frames.length; i++) {
        const a = frames[i - 1], b = frames[i], gap = b.t - a.t;
        gaps.push(gap); steps.push(b.seq - a.seq);
        throttle.push(Math.abs(b.fwd - a.fwd) / Math.max(gap, c.min_time_gap_s));
        steering.push(Math.abs(b.turn - a.turn) / Math.max(gap, c.min_time_gap_s));
      }
      const signs = frames.filter((f) => Math.abs(f.turn) > c.steering_deadband).map((f) => f.turn > 0 ? 1 : -1);
      let flips = 0; for (let i = 1; i < signs.length; i++) if (signs[i] !== signs[i - 1]) flips++;
      const avgGap = mean(gaps);
      return [mean(throttle), Math.max(...throttle), mean(steering), Math.max(...steering), flips,
              avgGap, mean(gaps.map((g) => (g - avgGap) ** 2)),
              gaps.length / Math.max(gaps.reduce((a, b) => a + b, 0), c.min_time_gap_s),
              mean(steps), Math.min(...steps), Math.max(...steps), steps.filter((s) => s !== 1).length / steps.length,
              frames.filter((f) => !f.arm).length / frames.length, frames.filter((f) => f.stop).length / frames.length];
    }
  }
  function analyze(model, text) {
    const parsed = parseCSV(text), raw = parsed.headers.includes("frame");
    if (raw ? !parsed.headers.includes("timestamp_s") : !model.feature_names.every((f) => parsed.headers.includes(f)))
      throw Error("Upload timestamp_s,frame columns or all 14 named feature columns");
    const seen = new Set(), records = []; let previous = null, state = null, scored = 0;
    for (let i = 0; i < parsed.rows.length; i++) {
      const row = parsed.rows[i], dataset = row.dataset ?? "UNLABELED", session = row.session_id ?? "uploaded-session";
      const identity = JSON.stringify([dataset, session]);
      if (identity !== previous) {
        if (seen.has(identity)) throw Error("Keep each session contiguous");
        seen.add(identity); previous = identity; state = new State(model);
      }
      const record = { row: i + 1, dataset, session_id: session, timestamp_s: row.timestamp_s ?? "",
        model_score: null, model_scored: 0, model_raw_flagged: 0, model_flagged: 0,
        rules_flagged: raw ? 0 : null, combined_flagged: raw ? 0 : null, safety_bypass: raw ? 0 : null, rule_reasons: "" };
      try {
        let vector;
        if (raw) {
          const t = number(row.timestamp_s, "Receiver timestamp");
          if (row.frame.length > 1024) throw Error("Command payload exceeds 1024 characters");
          record.timestamp_s = t;
          const observed = state.observe(t, row.frame);
          record.rules_flagged = record.combined_flagged = observed.reasons.length ? 1 : 0;
          record.safety_bypass = Number(observed.bypass); record.rule_reasons = observed.reasons.join("|");
          vector = observed.frame ? state.features(observed.frame) : null;
        } else vector = model.feature_names.map((f) => number(row[f], f));
        if (vector) {
          record.model_score = score(model, vector); record.model_scored = 1; scored++;
          record.model_raw_flagged = Number(record.model_score > model.threshold + EPS);
          record.model_flagged = Number(record.model_raw_flagged && !record.safety_bypass);
          if (raw) record.combined_flagged = Number(record.rules_flagged || record.model_flagged);
        }
      } catch (error) { throw Error(`Data row ${i + 1}: ${error.message}`); }
      records.push(record);
    }
    return { summary: { input_type: raw ? "Raw commands · model + rules" : "Features · model only",
      rows: records.length, sessions: seen.size, scored_windows: scored, unscored_rows: records.length - scored,
      threshold: model.threshold, model_alerts: records.reduce((s, r) => s + r.model_flagged, 0),
      rule_alerts: raw ? records.reduce((s, r) => s + r.rules_flagged, 0) : null,
      combined_alerts: raw ? records.reduce((s, r) => s + r.combined_flagged, 0) : null,
      safety_bypass_rows: raw ? records.reduce((s, r) => s + r.safety_bypass, 0) : null }, records };
  }
  function resultsCSV(records) {
    const headers = Object.keys(records[0]);
    const cell = (value) => {
      if (value === null || value === undefined) return "";
      let s = String(value);
      if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return "\uFEFF" + [headers.join(","), ...records.map((r) => headers.map((h) => cell(r[h])).join(","))].join("\r\n");
  }
  const api = { parseCSV, score, analyze, resultsCSV, threshold_tolerance: EPS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RoverXEngine = api;
})(typeof self !== "undefined" ? self : globalThis);
