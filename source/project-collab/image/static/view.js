"use strict";
(async () => {
  const $ = (id) => document.getElementById(id), stage = $("stage"), canvas = stage.querySelector("canvas"), msg = $("msg");
  const fail = (t) => { msg.textContent = t; msg.hidden = false; };
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) return fail("这个浏览器看不了 3D，请换手机自带浏览器或 Chrome 打开。");
  let meta, buf;
  try {
    const src = stage.dataset.src;
    const [a, b] = await Promise.all([fetch(src + "model.json"), fetch(src + "model.bin.gz")]);
    if (!a.ok || !b.ok) throw 0;
    meta = await a.json();
    if (window.DecompressionStream) buf = await new Response(b.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    else return fail("浏览器版本太旧，看不了这个模型，请换手机自带浏览器打开。");
  } catch { return fail("模型没有加载成功，请刷新再试。"); }

  const head = new DataView(buf), nv = head.getUint32(0, true), ni = head.getUint32(4, true);
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o)); return o; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, `#version 300 es
in vec3 p;in vec3 n;uniform mat4 vp;uniform float up;out vec3 N,W;void main(){W=p*.01+vec3(0,0,up);N=n;gl_Position=vp*vec4(W,1);}`));
  gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float;in vec3 N,W;uniform vec3 eye,col;uniform int kind;out vec4 o;
void main(){vec3 v=normalize(eye-W),n=normalize(N);if(dot(n,v)<0.)n=-n;float f=pow(1.-max(dot(n,v),0.),3.);
if(kind==2){o=vec4(col*(.82+.3*dot(n,v)),1);return;}
vec3 a=normalize(vec3(.5,-.7,1.1)),b=normalize(vec3(-.8,.3,.5));
float d=.42+.5*max(dot(n,a),0.)+.22*max(dot(n,b),0.)+.1*n.z,s=pow(max(dot(n,normalize(a+v)),0.),50.);
if(kind==1){float t=.16+.5*f+.5*s;o=vec4(mix(col,vec3(1),.35)*t,t);return;}
o=vec4(pow(pow(col,vec3(2.2))*d+s*.12+f*.05,vec3(1./2.2)),1);}`));
  gl.linkProgram(pr); gl.useProgram(pr);
  const U = Object.fromEntries(["vp", "up", "eye", "col", "kind"].map((k) => [k, gl.getUniformLocation(pr, k)]));
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(buf, 8, nv * 10), gl.STATIC_DRAW);
  const ap = gl.getAttribLocation(pr, "p"), an = gl.getAttribLocation(pr, "n");
  gl.enableVertexAttribArray(ap); gl.vertexAttribPointer(ap, 3, gl.SHORT, false, 10, 0);
  gl.enableVertexAttribArray(an); gl.vertexAttribPointer(an, 3, gl.BYTE, true, 10, 6);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(buf.slice(8 + nv * 10, 8 + nv * 10 + ni * 4)), gl.STATIC_DRAW);
  gl.enable(gl.DEPTH_TEST); gl.clearColor(.812, .839, .863, 1);

  const parts = meta.parts.map((p) => ({ ...p, on: true, rgb: [1, 3, 5].map((i) => parseInt(p.color.slice(i, i + 2), 16) / 255) }));
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let yaw, tilt, zoom, apart = 0, spin = !calm, dirty = true, last = 0;
  const reset = () => { yaw = -.62; tilt = .36; zoom = 1; dirty = true; };
  reset();
  function draw() {
    const dpr = Math.min(devicePixelRatio || 1, 2), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const lo = Math.min(...parts.map((p) => p.up)) * apart, hi = Math.max(...parts.map((p) => p.up)) * apart;
    const rise = meta.height + hi - lo, mid = (meta.height + hi + lo) / 2, r = Math.hypot(meta.radius, rise / 2), F = 3.2;
    const D = r * F * 1.04 / Math.min(1, w / h) / zoom, cy = Math.cos(yaw), sy = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
    // Camera looks at the middle; the toolbar covers the foot of the canvas, so the target sits a little low.
    const back = [sy * ct, -cy * ct, st], right = [cy, sy, 0], upv = [-sy * st, cy * st, ct], at = [0, 0, mid - rise * .03], eye = at.map((x, i) => x + back[i] * D);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], near = Math.max(D - r * 1.6, 2), far = D + r * 1.6, A = w / h, f = F;
    const e = [-dot(right, eye), -dot(upv, eye), -dot(back, eye)], z = (far + near) / (near - far), zz = 2 * far * near / (near - far), m = [];
    for (let i = 0; i < 3; i++) m.push(right[i] * f / A, upv[i] * f, back[i] * z, -back[i]);
    m.push(e[0] * f / A, e[1] * f, e[2] * z + zz, -e[2]);
    gl.uniformMatrix4fv(U.vp, false, m); gl.uniform3fv(U.eye, eye);
    const pass = (kind) => { for (const p of parts) if (p.on && p.kind === kind) {
      gl.uniform1i(U.kind, kind); gl.uniform1f(U.up, p.up * apart); gl.uniform3fv(U.col, p.rgb);
      for (const [s, n] of p.r) gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, s * 4);
    } };
    gl.disable(gl.BLEND); gl.depthMask(true); pass(0); pass(2);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); pass(1); gl.depthMask(true);
  }
  const held = new Map(); let gap = 0;
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); held.set(e.pointerId, [e.clientX, e.clientY]); gap = 0; setSpin(false); });
  canvas.addEventListener("pointermove", (e) => {
    const was = held.get(e.pointerId); if (!was) return;
    held.set(e.pointerId, [e.clientX, e.clientY]);
    if (held.size === 1) { yaw -= (e.clientX - was[0]) * .008; tilt = Math.max(-.6, Math.min(1.5, tilt + (e.clientY - was[1]) * .008)); }
    else { const [a, b] = [...held.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) size(d / gap); gap = d; }
    dirty = true;
  });
  const size = (k) => { zoom = Math.max(.6, Math.min(5, zoom * k)); dirty = true; };
  for (const t of ["pointerup", "pointercancel"]) canvas.addEventListener(t, (e) => { held.delete(e.pointerId); gap = 0; });
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); size(Math.exp(-e.deltaY * .0012)); }, { passive: false });
  function setSpin(v) { spin = v; $("spin").setAttribute("aria-pressed", v); dirty = true; }
  $("spin").onclick = () => setSpin(!spin);
  $("apart").oninput = (e) => { apart = e.target.value / 100; dirty = true; };
  $("reset").onclick = () => { reset(); apart = 0; $("apart").value = 0; for (const p of parts) p.on = true; for (const b of $("parts").querySelectorAll("input")) b.checked = true; };
  $("list").onclick = () => { const s = $("parts").hidden; $("parts").hidden = !s; $("list").setAttribute("aria-expanded", s); };
  for (const p of parts) {
    const l = document.createElement("label"), i = document.createElement("input"); i.type = "checkbox"; i.checked = true;
    i.onchange = () => { p.on = i.checked; dirty = true; }; l.append(i, p.name); $("parts").append(l);
  }
  apart = $("apart").value / 100; // a browser may bring back the slider as it was left
  setSpin(spin); new ResizeObserver(() => { dirty = true; }).observe(canvas);
  canvas.addEventListener("webglcontextlost", () => fail("画面中断了，请刷新页面。"));
  $("tools").hidden = false; msg.hidden = true;
  requestAnimationFrame(function tick(t) {
    if (spin && last) { yaw += Math.min(t - last, 60) * .00025; dirty = true; }
    last = t; if (dirty) { dirty = false; draw(); }
    requestAnimationFrame(tick);
  });
})();
