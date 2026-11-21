/* Homey-Energy style house with the heat unit in an opened attic. Returns { update(state) }. */
function buildHero(svg, uid) {
  var NS = 'http://www.w3.org/2000/svg';
  var el = function (n, a, p) { var e = document.createElementNS(NS, n); for (var k in a) e.setAttribute(k, a[k]); if (p) p.appendChild(e); return e; };
  var id = function (n) { return n + uid; };
  var url = function (n) { return 'url(#' + n + uid + ')'; };

  // two-point view on the front corner: x along the front, y into the depth, z up
  var S = 12, OX = 118, OY = 184;
  var A1 = 12 * Math.PI / 180, A2 = 24 * Math.PI / 180;
  var iso = function (x, y, z) {
    return [OX + x * Math.cos(A1) * S + y * Math.cos(A2) * S, OY + x * Math.sin(A1) * S - y * Math.sin(A2) * S - z * S * 0.95];
  };
  var vec = function (v) { var a = iso(v[0], v[1], v[2]), o = iso(0, 0, 0); return [a[0] - o[0], a[1] - o[1]]; };
  var P = function (l) { return l.map(function (p) { return iso(p[0], p[1], p[2]).map(function (n) { return n.toFixed(1); }).join(','); }).join(' '); };
  var poly = function (l, fill, parent, extra) { var a = { points: P(l), fill: fill }; for (var k in extra || {}) a[k] = extra[k]; return el('polygon', a, parent || svg); };
  var line = function (l, a, parent) { var b = { points: P(l), fill: 'none' }; for (var k in a) b[k] = a[k]; return el('polyline', b, parent || svg); };
  // 2D drawing on a plane: local x along u, local y along v (v = up for walls)
  var face = function (o, u, v, parent) {
    var a = vec(u), b = vec(v), e = iso(o[0], o[1], o[2]);
    return el('g', { transform: 'matrix(' + [a[0], a[1], b[0], b[1], e[0], e[1]].map(function (n) { return n.toFixed(3); }).join(' ') + ')' }, parent || svg);
  };

  el('defs', {}, svg).innerHTML = ''
    + '<filter id="' + id('b8') + '" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="8"/></filter>'
    + '<filter id="' + id('b3') + '" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="2.5"/></filter>'
    + '<filter id="' + id('b1') + '" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="0.8"/></filter>'
    + '<linearGradient id="' + id('wallF') + '" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="var(--h-front-a)"/><stop offset="1" stop-color="var(--h-front-b)"/></linearGradient>'
    + '<linearGradient id="' + id('wallS') + '" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="var(--h-side-a)"/><stop offset="1" stop-color="var(--h-side-b)"/></linearGradient>'
    + '<linearGradient id="' + id('roof') + '" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="var(--h-roof-a)"/><stop offset="1" stop-color="var(--h-roof-b)"/></linearGradient>'
    + '<linearGradient id="' + id('win') + '" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="var(--h-win-a)"/><stop offset="1" stop-color="var(--h-win-b)"/></linearGradient>'
    + '<linearGradient id="' + id('unitF') + '" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#d9dce2"/><stop offset="1" stop-color="#fbfbfc"/></linearGradient>'
    + '<linearGradient id="' + id('unitS') + '" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#a9aeb8"/><stop offset="1" stop-color="#c9cdd4"/></linearGradient>'
    + '<linearGradient id="' + id('glass') + '" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#0d0e11"/><stop offset="1" stop-color="#2a2d33"/></linearGradient>'
    + '<radialGradient id="' + id('ground') + '" cx="0.5" cy="0.45" r="0.6"><stop offset="0" stop-color="var(--h-ground)"/><stop offset="1" stop-color="var(--h-ground)" stop-opacity="0"/></radialGradient>';

  var W = 11, D = 9, H = 5, R = 9.4, OV = 0.45; // main house: front length, depth, eave, ridge, overhang
  var GX = -8.5, GH = 3.4, GD = 7.4;              // garage to the left
  var edge = { stroke: 'var(--h-edge)', 'stroke-width': 0.7, 'stroke-linejoin': 'round' };

  // ground with a few path lines, like Homey Energy
  var gc = iso(2, 4, 0);
  el('ellipse', { cx: gc[0], cy: gc[1] + 8, rx: 200, ry: 58, fill: url('ground') }, svg);
  line([[-10, -3.2, 0], [14, -3.2, 0]], { stroke: 'var(--h-path)', 'stroke-width': 0.8 });
  line([[-10, -6, 0], [14, -6, 0]], { stroke: 'var(--h-path)', 'stroke-width': 0.8 });
  line([[W + 2.2, -6, 0], [W + 2.2, D + 2, 0]], { stroke: 'var(--h-path)', 'stroke-width': 0.8 });
  el('ellipse', { cx: iso(1, 2, 0)[0], cy: iso(1, 2, 0)[1] + 2, rx: 150, ry: 18, fill: '#000', style: 'opacity:var(--h-shadow)', filter: url('b8') }, svg);

  // ---- garage ----
  poly([[GX - 0.3, -0.3, GH], [0, -0.3, GH], [0, GD / 2, GH + 1.6], [GX - 0.3, GD / 2, GH + 1.6]], url('roof'), null, edge);
  poly([[GX, 0, 0], [0, 0, 0], [0, 0, GH], [GX, 0, GH]], url('wallF'), null, edge);
  var door = face([GX + 2.6, 0, 0], [1, 0, 0], [0, 0, 1]);
  el('rect', { x: 0, y: 0, width: 5.2, height: 2.7, fill: 'var(--h-door)' }, door);
  for (var s = 0.18; s < 2.7; s += 0.18) el('line', { x1: 0, x2: 5.2, y1: s, y2: s, stroke: 'var(--h-slat)', 'stroke-width': 0.05 }, door);
  var gwin = face([GX + 0.5, 0, 1.3], [1, 0, 0], [0, 0, 1]);
  var gwinLit = el('g', {}, gwin);
  el('rect', { x: 0, y: 0, width: 1.5, height: 1.1, fill: url('win') }, gwinLit);
  el('line', { x1: 0.75, x2: 0.75, y1: 0, y2: 1.1, stroke: 'var(--h-mullion)', 'stroke-width': 0.1 }, gwinLit);
  el('line', { x1: 0, x2: 1.5, y1: 0.55, y2: 0.55, stroke: 'var(--h-mullion)', 'stroke-width': 0.1 }, gwinLit);

  // ---- main house: attic interior first, then the roof with its opening ----
  var HX0 = 1.2, HX1 = 6.4, T0 = 0.26, T1 = 0.88; // opening in the front roof plane
  var roofPt = function (x, t) { return [x, -OV + (D / 2 + OV) * t, H - 0.25 + (R - H + 0.25) * t]; };
  // attic: the opening is filled first, then floor and back
  poly([roofPt(HX0 - 0.2, T0 - 0.05), roofPt(HX1 + 0.2, T0 - 0.05), roofPt(HX1 + 0.2, T1 + 0.05), roofPt(HX0 - 0.2, T1 + 0.05)], 'var(--h-attic-back)');
  poly([[HX0, 0.2, H], [HX1, 0.2, H], [HX1, D / 2, H], [HX0, D / 2, H]], 'var(--h-attic-floor)');
  poly([[HX0, D / 2, H], [HX1, D / 2, H], [HX1, D / 2, R - 0.1], [HX0, D / 2, R - 0.1]], 'var(--h-attic-back)');
  var atticGlow = el('ellipse', { cx: iso(5.4, 3, H + 1.8)[0], cy: iso(5.4, 3, H + 1.8)[1], rx: 46, ry: 26, fill: 'var(--flow)', opacity: 0, filter: url('b8') }, svg);

  // the heat unit: a slim floor-standing cabinet
  var UX = 2.25, UY = 2.3, UW = 1.6, UD = 0.9, UH = 3.5, UZ = H;
  poly([[UX + UW, UY, UZ], [UX + UW, UY + UD, UZ], [UX + UW, UY + UD, UZ + UH], [UX + UW, UY, UZ + UH]], url('unitS'));
  poly([[UX, UY, UZ + UH], [UX + UW, UY, UZ + UH], [UX + UW, UY + UD, UZ + UH], [UX, UY + UD, UZ + UH]], '#f4f5f7');
  var uf = face([UX, UY, UZ], [1, 0, 0], [0, 0, 1]);
  el('rect', { x: 0, y: 0, width: UW, height: UH, rx: 0.12, fill: url('unitF') }, uf);
  el('rect', { x: 0.18, y: UH - 1.35, width: UW - 0.36, height: 1.15, rx: 0.2, fill: url('glass') }, uf);
  var ring = el('circle', { cx: UW / 2, cy: UH - 0.78, r: 0.3, fill: 'none', stroke: '#5b5f68', 'stroke-width': 0.07 }, uf);
  var ringGlow = el('circle', { cx: UW / 2, cy: UH - 0.78, r: 0.3, fill: 'none', stroke: 'var(--flow)', 'stroke-width': 0.22, opacity: 0, filter: url('b1') }, uf);
  var dot = el('circle', { cx: UW / 2, cy: UH - 0.78, r: 0.06, fill: '#5b5f68' }, uf);
  var led = el('rect', { x: 0.3, y: 0.25, width: UW - 0.6, height: 0.06, rx: 0.03, fill: '#8c9099' }, uf);
  var ledGlow = el('rect', { x: 0.2, y: 0.12, width: UW - 0.4, height: 0.32, rx: 0.16, fill: 'var(--flow)', opacity: 0, filter: url('b3') }, uf);
  el('line', { x1: 0.18, x2: UW - 0.18, y1: 1.6, y2: 1.6, stroke: 'rgba(0,0,0,.08)', 'stroke-width': 0.03 }, uf);

  // gable (right) and front wall
  poly([[W, 0, 0], [W, D, 0], [W, D, H], [W, D / 2, R], [W, 0, H]], url('wallS'), null, edge);
  poly([[0, 0, 0], [W, 0, 0], [W, 0, H], [0, 0, H]], url('wallF'), null, edge);
  // big gable window, shaped to the roof like in Homey Energy
  var gw = face([W, 1.3, 0.55], [0, 1, 0], [0, 0, 1]);
  var gwW = D / 2 - 1.3 + 2.2, gwTop = H - 0.55 + (R - H) * ((gwW - 0.5) / (D / 2)) - 0.9;
  var shape = 'M0,0 H' + gwW.toFixed(2) + ' V' + (H - 0.95).toFixed(2) + ' L' + (D / 2 - 1.3).toFixed(2) + ',' + (R - 1.6).toFixed(2) + ' L0,' + (H - 0.95 + (R - H) * 0 + 0.0).toFixed(2) + ' Z';
  // the slope rises from the left (front) edge toward the ridge
  shape = 'M0,0 H' + gwW.toFixed(2) + ' V' + (R - 1.75 - (gwW - (D / 2 - 1.3)) * (R - H) / (D / 2)).toFixed(2)
    + ' L' + (D / 2 - 1.3).toFixed(2) + ',' + (R - 1.75).toFixed(2) + ' L0,' + (R - 1.75 - (D / 2 - 1.3) * (R - H) / (D / 2)).toFixed(2) + ' Z';
  var gwGlow = el('g', {}, svg);
  var gwc = iso(W, D / 2 - 0.2, 3.2);
  var bigGlow = el('ellipse', { cx: gwc[0] + 10, cy: gwc[1] + 10, rx: 58, ry: 30, fill: '#ffcf8a', opacity: 0.18, filter: url('b8') }, gwGlow);
  el('path', { d: shape, fill: url('win') }, gw);
  [gwW / 3, 2 * gwW / 3].forEach(function (x) { el('line', { x1: x, x2: x, y1: 0, y2: 9, stroke: 'var(--h-mullion)', 'stroke-width': 0.14 }, gw); });
  [1.6, 3.4].forEach(function (y) { el('line', { x1: 0, x2: gwW, y1: y, y2: y, stroke: 'var(--h-mullion)', 'stroke-width': 0.14 }, gw); });
  el('path', { d: shape, fill: 'none', stroke: 'var(--h-mullion)', 'stroke-width': 0.18 }, gw);
  // the window bars poke out of the shape: clip them
  var cp = el('clipPath', { id: id('gwclip') }, gw);
  el('path', { d: shape }, cp);
  [].slice.call(gw.querySelectorAll('line')).forEach(function (l) { l.setAttribute('clip-path', url('gwclip')); });

  // bathroom window on the front wall
  var bw = face([W - 1.8, 0, 2.2], [1, 0, 0], [0, 0, 1]);
  el('rect', { x: 0, y: 0, width: 1.25, height: 1.5, fill: 'var(--h-dark-win)' }, bw);
  var bathLit = el('rect', { x: 0, y: 0, width: 1.25, height: 1.5, fill: '#bfe9ff', opacity: 0 }, bw);
  var bathGlow = el('ellipse', { cx: iso(W - 1.2, 0, 3)[0], cy: iso(W - 1.2, 0, 3)[1], rx: 22, ry: 16, fill: 'var(--dhw)', opacity: 0, filter: url('b8') }, svg);
  el('line', { x1: 0.62, x2: 0.62, y1: 0, y2: 1.5, stroke: 'var(--h-mullion)', 'stroke-width': 0.1 }, bw);
  // front door
  var fd = face([1.2, 0, 0], [1, 0, 0], [0, 0, 1]);
  el('rect', { x: 0, y: 0, width: 1.3, height: 2.6, fill: 'var(--h-door)' }, fd);
  el('rect', { x: 0.15, y: 0.4, width: 0.25, height: 1.9, fill: url('win'), opacity: 0.7 }, fd);

  // front roof plane with the opening (evenodd), opening edges catch the light
  var outer = [[-0.3, -OV, H - 0.25], [W + 0.4, -OV, H - 0.25], [W + 0.4, D / 2, R], [-0.3, D / 2, R]];
  var hole = [roofPt(HX0, T0), roofPt(HX1, T0), roofPt(HX1, T1), roofPt(HX0, T1)];
  var d = 'M' + outer.map(function (p) { return iso(p[0], p[1], p[2]).join(','); }).join(' L') + ' Z M' + hole.map(function (p) { return iso(p[0], p[1], p[2]).join(','); }).join(' L') + ' Z';
  el('path', { d: d, 'fill-rule': 'evenodd', fill: url('roof'), stroke: 'var(--h-edge)', 'stroke-width': 0.7, 'stroke-linejoin': 'round' }, svg);
  // roof tile lines
  for (var t = 0.1; t < 1; t += 0.09) {
    if (t > T0 && t < T1) {
      line([roofPt(-0.3, t), roofPt(HX0, t)], { stroke: 'var(--h-tile)', 'stroke-width': 0.6 });
      line([roofPt(HX1, t), roofPt(W + 0.4, t)], { stroke: 'var(--h-tile)', 'stroke-width': 0.6 });
    } else line([roofPt(-0.3, t), roofPt(W + 0.4, t)], { stroke: 'var(--h-tile)', 'stroke-width': 0.6 });
  }
  // thickness of the cut on its lower edge, and a light rim
  var rim = line(hole.concat([hole[0]]), { stroke: 'var(--flow)', 'stroke-width': 1.2, opacity: 0, 'stroke-linejoin': 'round' });
  var rimGlow = line(hole.concat([hole[0]]), { stroke: 'var(--flow)', 'stroke-width': 3, opacity: 0, filter: url('b3') });
  poly([roofPt(HX0, T0), roofPt(HX1, T0), [HX1, roofPt(HX1, T0)[1], roofPt(HX1, T0)[2] - 0.35], [HX0, roofPt(HX0, T0)[1], roofPt(HX0, T0)[2] - 0.35]], 'var(--h-cut)');
  // ridge cap
  line([[-0.3, D / 2, R], [W + 0.4, D / 2, R]], { stroke: 'var(--h-edge-strong)', 'stroke-width': 1 });

  var anchors = {
    unit: iso(UX + UW / 2, UY, UZ + UH),
    room: iso(W, 5.2, 3.2),
    dhw: iso(W - 1.18, 0, 3.7),
  };

  return {
    anchors: anchors,
    update: function (st) {
      var col = st.dhw ? 'var(--dhw)' : 'var(--flow)';
      var on = st.flame || st.heat || st.dhw;
      [ringGlow, ledGlow, atticGlow, rim, rimGlow].forEach(function (e) { e.style.stroke = e.getAttribute('stroke') ? col : ''; e.style.fill = e.getAttribute('fill') && e.getAttribute('fill') !== 'none' ? col : ''; });
      ringGlow.style.opacity = on ? 1 : 0;
      ring.setAttribute('stroke', on ? '#fff' : '#5b5f68');
      dot.setAttribute('fill', on ? '#fff' : '#5b5f68');
      led.setAttribute('fill', on ? '#fff' : '#8c9099');
      ledGlow.style.opacity = on ? 1 : 0;
      atticGlow.style.opacity = on ? 0.55 * (0.5 + 0.5 * (st.mod || 0) / 100) + 0.2 : 0;
      rim.style.opacity = on ? 0.75 : 0;
      rimGlow.style.opacity = on ? 0.6 : 0;
      bigGlow.setAttribute('opacity', st.heat ? 0.4 : 0.15);
      bathLit.style.opacity = st.dhw ? 1 : 0;
      bathGlow.style.opacity = st.dhw ? 0.6 : 0;
    },
  };
}
