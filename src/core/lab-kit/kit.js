/* Lab kit v2 (docs/LESSON_ARCHITECTURE.md 5.1). INFRASTRUCTURE, not a format: it carries the lab's identity, the events
   back to the teacher, theming, the truth probes and a few optional helpers. It imposes no layout and no controls.
   The builder invents the interaction (a canvas to drag on, a race, a wiring board, a bug hunt, two runs side by side ...)
   and calls Lab.init once. Optional helpers: Lab.h, Lab.now, Lab.gate, Lab.mark, Lab.stepper, Lab.runMany.
   Inlined into every lab page; no network, no storage. */
(function () {
  "use strict";
  var VERSION = 2;
  var CSS = [
    ":root{--paper:#f6f7f9;--sheet:#fff;--sheet2:#eef1f5;--rule:#d2d9e3;--ink:#17202c;--ink2:#586477;--blue:#2350c2;--mark:#ffe65c;--markink:#2d2500;--good:#1b7a48;--bad:#b3302d;--badsoft:#fae3e2;color-scheme:light}",
    ":root[data-theme=dark]{--paper:#0f141b;--sheet:#171e28;--sheet2:#1d2632;--rule:#2c3746;--ink:#e4e9f0;--ink2:#9aa7b8;--blue:#82a5ff;--mark:#5e5000;--markink:#fff3ad;--good:#52c78a;--bad:#ff7f77;--badsoft:#3c1b1b;color-scheme:dark}",
    "*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}",
    "button,input,select{font:inherit;color:inherit}code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}svg{max-width:100%;height:auto}",
    ".lk-row{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}.lk-lbl{font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--ink2)}",
    ".lk-btn{padding:6px 12px;border:1px solid var(--rule);background:var(--sheet);border-radius:8px;cursor:pointer;font-weight:500}.lk-btn:hover:not(:disabled){background:var(--sheet2)}.lk-btn:disabled{opacity:.4}.lk-btn.primary{background:var(--ink);color:var(--paper);border-color:var(--ink)}",
    ".lk-now{margin:0;background:var(--sheet);border:1px solid var(--rule);border-radius:8px;padding:7px 12px;min-height:2.9em;display:flex;gap:10px;align-items:baseline}.lk-now b{font:600 11px ui-monospace,Menlo,Consolas,monospace;letter-spacing:.08em;color:var(--ink2)}.lk-now.err{background:var(--badsoft);border-color:var(--bad)}",
    ".lk-gate{background:var(--sheet);border:2px solid var(--blue);border-radius:10px;padding:10px 12px;display:grid;gap:8px}.lk-gate p{margin:0;font-weight:600}.lk-gate input{padding:6px 9px;border:1px solid var(--rule);border-radius:8px;background:var(--sheet);width:12rem;max-width:100%}",
    ".lk-card{background:var(--sheet);border:1px solid var(--rule);border-radius:10px;padding:10px;min-width:0}",
    ".hl{background:var(--mark)!important;color:var(--markink)!important;outline:2px solid var(--mark);border-radius:3px}svg .hl{fill:var(--mark)!important;stroke:var(--markink)!important;outline:0}",
    ":focus-visible{outline:2px solid var(--blue);outline-offset:2px}"
  ].join("\n");

  var SVGNS = "http://www.w3.org/2000/svg";
  /** h("div.cls", {attr, onclick}, children...); "svg:rect" makes an SVG element; use data-key to name what Lab.mark highlights. */
  function h(tag, attrs) {
    var svg = tag.indexOf("svg:") === 0, parts = (svg ? tag.slice(4) : tag).split(".");
    var el = svg ? document.createElementNS(SVGNS, parts[0]) : document.createElement(parts[0]);
    if (parts.length > 1) el.setAttribute("class", parts.slice(1).join(" "));
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v === false || v == null) continue;
      if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function post(msg) { try { window.parent.postMessage(msg, "*"); } catch (e) { /* standalone preview */ } }

  var Lab = { version: VERSION, h: h, def: null };
  var labId = "lab";
  /** Tell the teacher what the learner did: kind is one of step|back|reset|play|toggle|slider|chip|gate|done|say|action. */
  Lab.emit = function (kind, extra) { post(Object.assign({ type: "lab-event", v: 1, lab: labId, t: Date.now(), kind: kind }, extra || {})); };

  /** Highlight (one colour) the [data-key] elements named in `keys` inside `root`, and clear the others. */
  Lab.mark = function (root, keys) {
    (root || document).querySelectorAll(".hl").forEach(function (e) { e.classList.remove("hl"); });
    (root || document).querySelectorAll("[data-key]").forEach(function (e) { if ((keys || []).indexOf(e.getAttribute("data-key")) >= 0) e.classList.add("hl"); });
  };

  /** A NOW line (aria-live). Returns say(text, isError). */
  Lab.now = function (mount) {
    var k = h("b", { text: "NOW" }), t = h("span"), box = h("p.lk-now", { "aria-live": "polite" }, k, t), last = "";
    if (mount) mount.appendChild(box);
    var say = function (text, err) {
      box.className = "lk-now" + (err ? " err" : ""); k.textContent = err ? "ERROR" : "NOW"; t.textContent = text || "";
      if (text && text !== last) { last = text; Lab.emit("say", { text: String(text).slice(0, 300) }); }
    };
    say.el = box;
    return say;
  };

  /** A predict gate: { id, prompt, answer:{kind:"number"|"choice"|"text", options?} }. Calls onAnswer(value) once and emits the gate event. */
  Lab.gate = function (g, mount, onAnswer) {
    var a = g.answer || { kind: "text" }, box = h("div.lk-gate", {}, h("div.lk-lbl", { text: "Predict first" }), h("p", { text: g.prompt }));
    var commit = function (v) {
      if (v === "" || v == null) return;
      Lab.emit("gate", { gate: g.id, value: String(v).slice(0, 200), i: 0 });
      box.remove(); if (onAnswer) onAnswer(String(v));
    };
    if (a.kind === "choice") box.appendChild(h("div.lk-row", {}, (a.options || []).map(function (o) { return h("button.lk-btn", { text: o, "data-choice": o, onclick: function () { commit(o); } }); })));
    else {
      var f = h("input", { type: a.kind === "number" ? "number" : "text", "aria-label": g.prompt, "data-gate-input": g.id });
      f.addEventListener("keydown", function (e) { if (e.key === "Enter") commit(f.value.trim()); });
      box.appendChild(h("div.lk-row", {}, f, h("button.lk-btn.primary", { text: "Commit", onclick: function () { commit(f.value.trim()); } })));
    }
    if (mount) mount.appendChild(box);
    return box;
  };

  /** OPTIONAL timeline helper, for a mechanism that really is a sequence. opts: { gates?, onFrame(frame, i) }.
      Returns { go(i), step(), back(), reset(), index() }. A gate blocks the first frame of its stage until answered. */
  Lab.stepper = function (frames, mount, opts) {
    opts = opts || {};
    var i = 0, timer = null, answers = {}, gates = opts.gates || [];
    var first = function (g) { for (var k = 0; k < frames.length; k++) if (frames[k].stage === g.atStage && (k === 0 || frames[k - 1].stage !== g.atStage)) return k; return -1; };
    var blocked = function (n) { for (var q = 0; q < gates.length; q++) { if (answers[gates[q].id] !== undefined) continue; var g = first(gates[q]); if (g >= 0 && g <= n) return gates[q]; } return null; };
    var bB = h("button.lk-btn", { text: "Back" }), bS = h("button.lk-btn.primary", { text: "Step" }), bP = h("button.lk-btn", { text: "Play" }), bR = h("button.lk-btn", { text: "Reset" });
    var count = h("span.lk-lbl"), gateSlot = h("div");
    mount.appendChild(h("div.lk-row", {}, bB, bS, bP, bR, count)); mount.appendChild(gateSlot);
    var draw = function () {
      var bl = blocked(i + 1);
      count.textContent = "step " + (i + 1) + " / " + frames.length; bB.disabled = i === 0; bS.disabled = i >= frames.length - 1 && !bl; bS.textContent = bl ? "Check" : "Step"; bP.textContent = timer ? "Pause" : "Play";
      gateSlot.innerHTML = ""; if (bl) Lab.gate(bl, gateSlot, function (v) { answers[bl.id] = v; draw(); });
      if (opts.onFrame) opts.onFrame(frames[i], i);
      if (i === frames.length - 1) Lab.emit("done", { i: i });
    };
    var stop = function () { if (timer) { clearInterval(timer); timer = null; } };
    var api = {
      index: function () { return i; },
      go: function (n) { var b = blocked(n); i = Math.max(0, Math.min(b ? first(b) - 1 : n, frames.length - 1)); draw(); },
      step: function () { if (blocked(i + 1)) { stop(); draw(); var f = gateSlot.querySelector("input,button"); if (f) f.focus(); return; } if (i < frames.length - 1) { i++; Lab.emit("step", { i: i }); draw(); } else stop(); },
      back: function () { if (i > 0) { i--; Lab.emit("back", { i: i }); draw(); } },
      reset: function () { stop(); i = 0; answers = {}; Lab.emit("reset", { i: 0 }); draw(); }
    };
    bS.addEventListener("click", api.step); bB.addEventListener("click", api.back); bR.addEventListener("click", api.reset);
    bP.addEventListener("click", function () {
      if (timer) { stop(); Lab.emit("play", { on: false }); draw(); return; }
      Lab.emit("play", { on: true });
      timer = setInterval(function () { if (blocked(i + 1) || i >= frames.length - 1) { stop(); api.step(); } else api.step(); }, 1100); draw();
    });
    draw();
    return api;
  };

  /** n seeded runs of the model, the last frame's state of each (for histograms and "run it 1000 times"). */
  Lab.runMany = function (n, params) {
    var out = [], d = Lab.def;
    for (var s = 1; s <= n; s++) { var fr = d.simulate(Object.assign(clone(d.params || {}), params || {}), s); out.push(fr[fr.length - 1].state); }
    return out;
  };

  /** Call once. def: { id, params, simulate(params, seed) -> frames, state?(), onConfig?(cfg), fallback }.
      A frame is { stage, state, say?, changed? }: a named checkpoint of the model with its state. The truth check calls
      window.lab.simulate(params) and reads the state at a stage, whatever the interaction looks like. */
  Lab.init = function (def) {
    Lab.def = def; labId = def.id || "lab";
    try { document.documentElement.setAttribute("data-theme", window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); } catch (e) { /* light */ }
    document.head.appendChild(h("style", { text: CSS }));
    window.lab = {
      id: labId, version: VERSION,
      simulate: function (p) { return def.simulate(Object.assign(clone(def.params || {}), clone(p || {})), 1); },
      state: function () { return def.state ? def.state() : null; }
    };
    window.addEventListener("message", function (e) { // the parent sends only lab-config: { scenario?, params?, theme? }
      var d = e.data; if (!d || d.type !== "lab-config" || e.source !== window.parent) return;
      if (d.theme === "dark" || d.theme === "light") document.documentElement.setAttribute("data-theme", d.theme);
      if (def.onConfig) def.onConfig(d);
    });
    window.addEventListener("error", function () {
      if (def.fallback && !document.querySelector(".lk-fallback")) document.body.appendChild(h("div.lk-fallback", { style: "padding:12px;border:1px dashed var(--bad);border-radius:8px", text: def.fallback }));
    });
    Lab.emit("ready", { n: 0 });
  };
  window.Lab = Lab;
})();
