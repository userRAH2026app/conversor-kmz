/* CONVERSOR DE KMZ - interfaz */
(function () {
  'use strict';
  var C = window.KMZCore;
  var $ = function (id) { return document.getElementById(id); };
  var STORE = 'conversorKmz.settings.v1';

  var state = {
    fileName: '', kml: null, roles: {}, zone: null, zoneAuto: 30, zoneInfo: null,
    rules: C.DEFAULT_RULES.map(function (r) { return Object.assign({}, r); }),
    rows: [], warnings: [], selected: null
  };

  // ------------------------------------------------------------ ajustes guardados
  function loadSettings() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!s) return;
      if (Array.isArray(s.rules) && s.rules.length) state.rules = C.migrateRules(s.rules);
      ['propietaria', 'usuaria', 'estado', 'prefix', 'start', 'labels', 'textHeight'].forEach(function (k) { if (s[k] != null) $(k).value = s[k]; });
      if (s.sameUser != null) $('sameUser').checked = s.sameUser;
      if (s.origName != null) $('origName').checked = s.origName;
    } catch (e) { /* ajustes corruptos: se ignoran */ }
  }
  function saveSettings() {
    var s = { rules: state.rules, sameUser: $('sameUser').checked, origName: $('origName').checked };
    ['propietaria', 'usuaria', 'estado', 'prefix', 'start', 'labels', 'textHeight'].forEach(function (k) { s[k] = $(k).value; });
    try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) { /* sin almacenamiento */ }
  }

  // ------------------------------------------------------------ mapa
  var map = L.map('map', { preferCanvas: true }).setView([40.2, -3.7], 6);
  var ignAttr = '© <a href="https://www.ign.es" target="_blank">Instituto Geográfico Nacional</a>';
  var base = {
    'Ortofoto PNOA (IGN)': L.tileLayer('https://www.ign.es/wmts/pnoa-ma?request=GetTile&service=WMTS&version=1.0.0&layer=OI.OrthoimageCoverage&style=default&format=image/jpeg&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}', { maxZoom: 20, maxNativeZoom: 19, attribution: 'PNOA ' + ignAttr }),
    'Mapa base IGN': L.tileLayer('https://www.ign.es/wmts/ign-base?request=GetTile&service=WMTS&version=1.0.0&layer=IGNBaseTodo&style=default&format=image/png&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}', { maxZoom: 20, maxNativeZoom: 17, attribution: ignAttr }),
    'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '© colaboradores de OpenStreetMap' })
  };
  base['Ortofoto PNOA (IGN)'].addTo(map);
  var overlay = L.featureGroup().addTo(map);
  // etiquetas de nombre: panel propio, por encima de las entidades y siempre visibles (sin umbral de zoom)
  map.createPane('etiquetas'); map.getPane('etiquetas').style.zIndex = 450; map.getPane('etiquetas').style.pointerEvents = 'none';
  var labelLayer = L.layerGroup().addTo(map);
  var layerCtl = L.control.layers(base, { 'Entidades del KMZ': overlay, 'Etiquetas KMZ': labelLayer }).addTo(map);
  function addLabel(latlng, text, kind) {
    if (!text) return;
    L.marker(latlng, {
      pane: 'etiquetas', interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'kmzlabel ' + kind, html: '<span>' + esc(text) + '</span>', iconSize: [0, 0] })
    }).addTo(labelLayer);
  }
  // punto medio (por longitud) de una línea en lat/lon
  function midpoint(ll) {
    if (ll.length === 1) return ll[0];
    var k = Math.cos(ll[0][0] * Math.PI / 180), segs = [], L0 = 0;
    for (var i = 1; i < ll.length; i++) {
      var d = Math.hypot((ll[i][1] - ll[i - 1][1]) * k, ll[i][0] - ll[i - 1][0]); segs.push(d); L0 += d;
    }
    var half = L0 / 2, acc = 0;
    for (var j = 0; j < segs.length; j++) {
      if (acc + segs[j] >= half) {
        var t = segs[j] ? (half - acc) / segs[j] : 0;
        return [ll[j][0] + (ll[j + 1][0] - ll[j][0]) * t, ll[j][1] + (ll[j + 1][1] - ll[j][1]) * t];
      }
      acc += segs[j];
    }
    return ll[ll.length - 1];
  }
  L.control.scale({ imperial: false }).addTo(map);
  var markerByKey = {};

  var TIPO_COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#9333ea', '#0891b2', '#db2777', '#65a30d'];
  function tipoColor(tipo) {
    var tipos = tipoList();
    var i = tipos.indexOf(tipo);
    return i < 0 ? '#dc2626' : TIPO_COLORS[i % TIPO_COLORS.length];
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmt(n, d) { return n.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }); }

  function drawMap(fit) {
    overlay.clearLayers(); labelLayer.clearLayers(); markerByKey = {};
    if (!state.kml) return;
    var fwd = C.projector(state.zone, proj4);
    var rowByKey = {}; state.rows.forEach(function (r) { rowByKey[r.key] = r; });
    state.kml.placemarks.forEach(function (p) {
      var role = state.roles[p.folderId];
      var folder = state.kml.folders[p.folderId];
      p.geoms.forEach(function (g, gi) {
        var ll = g.coords.map(function (c) { return [c[1], c[0]]; });
        var layer;
        var popup = function () {
          var c = g.coords[0], xy = fwd(c[0], c[1]);
          var row = rowByKey[p.id + ':' + gi];
          var h = '<b>' + esc(p.name || '(sin nombre)') + '</b><table>' +
            '<tr><td>Carpeta</td><td>' + esc(folder.path) + '</td></tr>' +
            (p.description ? '<tr><td>Descripción</td><td>' + esc(p.description) + '</td></tr>' : '') +
            (row ? '<tr><td>Nombre Excel</td><td>' + esc(row.code || '(excluido)') + '</td></tr><tr><td>Tipo de Apoyo</td><td>' + esc(row.tipo || '— sin asignar —') + '</td></tr>' : '') +
            (g.type === 'Point'
              ? '<tr><td>Lon, Lat</td><td>' + c[0].toFixed(7) + ', ' + c[1].toFixed(7) + '</td></tr>' +
                '<tr><td>' + C.epsgForZone(state.zone) + '</td><td>X ' + fmt(xy[0], 3) + '<br>Y ' + fmt(xy[1], 3) + '</td></tr>'
              : '<tr><td>Vértices</td><td>' + g.coords.length + '</td></tr>') +
            '</table>';
          return h;
        };
        if (g.type === 'Point') {
          var row = rowByKey[p.id + ':' + gi];
          var inExcel = !!row && row.include;
          var color = inExcel ? tipoColor(row.tipo) : '#6b7280';
          layer = L.circleMarker(ll[0], {
            radius: inExcel ? 6 : 5, color: '#fff', weight: 1.5, fillColor: color,
            fillOpacity: role === 'ninguno' ? 0.45 : 0.95
          });
          if (row) markerByKey[row.key] = layer;
        } else {
          var col = p.style.lineColor || p.style.polyColor || '#ffff00';
          var opt = { color: col, weight: Math.min(Math.max(p.style.lineWidth || 3, 2), 6), opacity: C.toDxf(role) ? 0.95 : 0.4, dashArray: C.toDxf(role) ? null : '6 6' };
          layer = g.type === 'Polygon' ? L.polygon(ll, Object.assign({ fillOpacity: 0.1 }, opt)) : L.polyline(ll, opt);
        }
        layer.bindPopup(popup);
        layer.bindTooltip(esc(p.name || ''), { direction: 'top', sticky: g.type !== 'Point' });
        // con las etiquetas activas no se repite el nombre al pasar el ratón
        layer.on('tooltipopen', function () { if (map.hasLayer(labelLayer)) layer.closeTooltip(); });
        layer.addTo(overlay);
        addLabel(g.type === 'Point' ? ll[0] : midpoint(ll), p.name, g.type === 'Point' ? 'pt' : 'ln');
      });
    });
    if (fit && overlay.getLayers().length) map.fitBounds(overlay.getBounds(), { padding: [20, 20] });
  }

  // ------------------------------------------------------------ carpetas
  var ROLE_LABEL = { excel: 'Puntos → Excel', dxf: 'Líneas → DXF', ambos: 'Excel y DXF', ninguno: 'No exportar' };
  function renderFolders() {
    var el = $('folders');
    if (!state.kml) return;
    var k = state.kml;
    function node(id) {
      var f = k.folders[id];
      var c = f.counts, parts = [];
      if (c.points) parts.push(c.points + ' puntos');
      if (c.lines) parts.push(c.lines + ' líneas');
      if (c.polygons) parts.push(c.polygons + ' polígonos');
      var h = '<li>';
      if (f.placemarks.length) {
        h += '<div class="frow"><span class="fname">' + esc(f.parent === null ? 'Raíz del documento' : f.name) + '</span><span class="fcount">' + parts.join(', ') + '</span>' +
          '<select data-folder="' + f.id + '">' + Object.keys(ROLE_LABEL).map(function (r) {
            return '<option value="' + r + '"' + (state.roles[f.id] === r ? ' selected' : '') + '>' + ROLE_LABEL[r] + '</option>';
          }).join('') + '</select></div>';
      } else {
        h += '<div class="frow"><span class="fname">' + esc(f.name) + '</span></div>';
      }
      if (f.children.length) h += '<ul>' + f.children.map(node).join('') + '</ul>';
      return h + '</li>';
    }
    el.innerHTML = '<ul>' + node(k.rootId) + '</ul>';
  }
  $('folders').addEventListener('change', function (e) {
    var id = e.target.getAttribute('data-folder');
    if (!id) return;
    state.roles[id] = e.target.value;
    recompute(); drawMap(false);
  });

  // ------------------------------------------------------------ huso
  function renderZone() {
    var sel = $('zone');
    var zones = [28, 29, 30, 31];
    sel.innerHTML = zones.map(function (z) {
      return '<option value="' + z + '"' + (z === state.zone ? ' selected' : '') + '>ETRS89 / UTM huso ' + z + 'N (' + C.epsgForZone(z) + ')' + (z === state.zoneAuto ? ' · automático' : '') + '</option>';
    }).join('');
    var info = state.zoneInfo, h = '';
    if (info) {
      var parts = Object.keys(info.zones).sort().map(function (z) { return 'huso ' + z + ': ' + info.zones[z] + ' vértices'; });
      h = 'Origen: EPSG:4326 (WGS84, Google Earth). ' + parts.join(' · ') + '.';
      if (info.multiple) h += '<br><b style="color:#b45309">Las entidades cruzan el límite entre husos.</b> Se proyecta todo en el huso elegido (un solo huso por proyecto), lo habitual para el SIG.';
    }
    $('zoneInfo').innerHTML = h;
  }
  $('zone').addEventListener('change', function () { state.zone = Number(this.value); renderZone(); recompute(); drawMap(false); });

  // ------------------------------------------------------------ reglas
  function tipoList() {
    var seen = [];
    state.rules.forEach(function (r) { var t = (r.tipo || '').trim(); if (t && seen.indexOf(t) < 0) seen.push(t); });
    state.rows.forEach(function (r) { if (r.tipo && seen.indexOf(r.tipo) < 0) seen.push(r.tipo); });
    return seen;
  }
  function renderRules() {
    $('rules').innerHTML = state.rules.map(function (r, i) {
      return '<tr><td><input data-i="' + i + '" data-k="pattern" value="' + esc(r.pattern) + '"></td>' +
        '<td><input data-i="' + i + '" data-k="tipo" list="tipos" value="' + esc(r.tipo) + '"></td>' +
        '<td><select data-i="' + i + '" data-k="naming" title="Nombre que llevará en el Excel">' +
        '<option value="code"' + (r.naming !== 'kmz' ? ' selected' : '') + '>Correlativo</option>' +
        '<option value="kmz"' + (r.naming === 'kmz' ? ' selected' : '') + '>Del KMZ</option></select></td>' +
        '<td class="act"><button class="btn icon" data-up="' + i + '" title="Subir">↑</button>' +
        '<button class="btn icon" data-del="' + i + '" title="Quitar">✕</button></td></tr>';
    }).join('');
    $('tipos').innerHTML = tipoList().map(function (t) { return '<option value="' + esc(t) + '">'; }).join('');
  }
  $('rules').addEventListener('change', function (e) {
    var i = e.target.getAttribute('data-i'); if (i === null) return;
    state.rules[i][e.target.getAttribute('data-k')] = e.target.value.trim();
    saveSettings(); renderRules(); recompute(); drawMap(false);
  });
  $('rules').addEventListener('click', function (e) {
    var up = e.target.getAttribute('data-up'), del = e.target.getAttribute('data-del');
    if (up !== null && up > 0) { var t = state.rules[up]; state.rules[up] = state.rules[up - 1]; state.rules[up - 1] = t; }
    else if (del !== null) state.rules.splice(del, 1);
    else return;
    saveSettings(); renderRules(); recompute(); drawMap(false);
  });
  $('addRule').addEventListener('click', function () { state.rules.push({ pattern: '', tipo: '', naming: 'code' }); renderRules(); var ins = $('rules').querySelectorAll('input'); ins[ins.length - 2].focus(); });
  $('resetRules').addEventListener('click', function () {
    state.rules = C.DEFAULT_RULES.map(function (r) { return Object.assign({}, r); });
    saveSettings(); renderRules(); recompute(); drawMap(false);
  });

  // ------------------------------------------------------------ datos
  $('sameUser').addEventListener('change', syncUser);
  $('propietaria').addEventListener('input', syncUser);
  function syncUser() {
    $('usuaria').disabled = $('sameUser').checked;
    if ($('sameUser').checked) $('usuaria').value = $('propietaria').value;
    saveSettings();
  }
  ['usuaria', 'estado', 'labels', 'textHeight', 'origName'].forEach(function (id) { $(id).addEventListener('change', saveSettings); });
  ['prefix', 'start'].forEach(function (id) { $(id).addEventListener('change', function () { saveSettings(); recompute(); }); });

  // ------------------------------------------------------------ filas y avisos
  function recompute() {
    if (!state.kml) return;
    state.rows = C.buildPointRows(state.kml, state.roles, state.zone, proj4, state.rules, state.rows);
    C.assignCodes(state.rows, $('prefix').value.trim(), $('start').value.trim() || '1');
    state.warnings = C.computeWarnings(state.rows, state.kml, { zone: state.zone, minDist: 1 });
    renderGrid();
    var hasDxf = state.kml.placemarks.some(function (p) { return C.toDxf(state.roles[p.folderId]); });
    $('exportXlsx').disabled = !state.rows.some(function (r) { return r.include; });
    $('exportDxf').disabled = !hasDxf;
  }

  var WARN_LABEL = { tipo: 'sin tipo', duplicado: 'duplicado', nombreExcel: 'nombre repetido', cercano: 'muy cercano', nombre: 'nombre ≠ atributo', huso: 'otro huso' };
  function renderGrid() {
    var tipos = tipoList();
    var q = C.normName($('search').value);
    var only = $('onlyIssues').checked;
    var inc = state.rows.filter(function (r) { return r.include; });
    var noTipo = inc.filter(function (r) { return !r.tipo; }).length;
    var withW = inc.filter(function (r) { return r.warnings.some(function (w) { return w.type !== 'huso'; }); }).length;
    $('summary').innerHTML = inc.length + ' puntos al Excel' +
      (noTipo ? ' · <b style="color:#b91c1c">' + noTipo + ' sin Tipo de Apoyo</b>' : ' · todos con Tipo de Apoyo') +
      (withW ? ' · ' + withW + ' con otros avisos' : '');
    var rows = state.rows.filter(function (r) {
      if (q && C.normName(r.name).indexOf(q) < 0 && C.normName(r.code).indexOf(q) < 0) return false;
      if (only && !r.warnings.some(function (w) { return w.type !== 'huso'; })) return false;
      return true;
    });
    if (!state.rows.length) {
      $('grid').innerHTML = '<tr><td colspan="7" class="muted pad">No hay puntos que vayan al Excel. Asigna «Puntos → Excel» a alguna carpeta.</td></tr>';
      return;
    }
    $('grid').innerHTML = rows.map(function (r) {
      var cls = [];
      if (!r.include) cls.push('excluded'); else if (!r.tipo) cls.push('notipo');
      if (state.selected === r.key) cls.push('sel');
      var opts = '<option value="">— elegir —</option>' + tipos.map(function (t) {
        return '<option' + (t === r.tipo ? ' selected' : '') + '>' + esc(t) + '</option>';
      }).join('');
      var warns = r.warnings.map(function (w) { return '<span class="warn ' + w.type + '" title="' + esc(w.msg) + '">' + WARN_LABEL[w.type] + '</span>'; }).join('');
      return '<tr data-key="' + r.key + '" class="' + cls.join(' ') + '">' +
        '<td><input type="checkbox" data-inc="' + r.key + '"' + (r.include ? ' checked' : '') + '></td>' +
        '<td>' + (r.include ? '<input type="text" class="name" data-name="' + r.key + '" value="' + esc(r.code) + '" placeholder="' + esc(r.autoName) + '">' +
          (r.nameManual ? '<span class="tag" title="Escrito a mano (automático: «' + esc(r.autoName || 'número correlativo') + '»). Bórralo para volver al automático.">manual</span>' : '') : '') + '</td>' +
        '<td>' + esc(r.name) + '</td>' +
        '<td><select data-tipo="' + r.key + '" class="' + (r.tipo ? '' : 'bad') + '">' + opts + '</select>' +
        (r.tipoManual ? '<span class="tag" title="Cambiado a mano (la regla daba «' + esc(r.tipoAuto || 'nada') + '»)">manual</span>' : '') + '</td>' +
        '<td class="num">' + fmt(r.x, 3) + '</td><td class="num">' + fmt(r.y, 3) + '</td>' +
        '<td>' + warns + '</td></tr>';
    }).join('');
  }
  $('search').addEventListener('input', renderGrid);
  $('onlyIssues').addEventListener('change', renderGrid);
  $('grid').addEventListener('change', function (e) {
    var k = e.target.getAttribute('data-tipo'), inc = e.target.getAttribute('data-inc'), nm = e.target.getAttribute('data-name');
    var row = state.rows.find(function (r) { return r.key === (k || inc || nm); });
    if (!row) return;
    if (nm) {
      var v = e.target.value.trim();
      // vacío o igual al automático = volver al nombre automático
      row.nameManual = v && v !== row.autoName ? v : '';
    }
    if (k) { row.tipo = e.target.value || null; row.tipoManual = row.tipo !== row.tipoAuto; }
    if (inc) row.include = e.target.checked;
    recompute(); drawMap(false);
  });
  $('grid').addEventListener('click', function (e) {
    if (/^(SELECT|INPUT|OPTION)$/.test(e.target.tagName)) return;
    var tr = e.target.closest('tr[data-key]'); if (!tr) return;
    state.selected = tr.getAttribute('data-key');
    var m = markerByKey[state.selected];
    if (m) { map.setView(m.getLatLng(), Math.max(map.getZoom(), 19)); m.openPopup(); }
    renderGrid();
  });

  // ------------------------------------------------------------ carga
  function loadFile(file) {
    if (!file) return;
    $('fileName').textContent = 'Leyendo ' + file.name + '…';
    file.arrayBuffer().then(function (buf) { return C.readKmlText(buf, JSZip); }).then(function (txt) {
      var kml = C.parseKml(txt);
      state.kml = kml; state.fileName = file.name; state.rows = []; state.selected = null;
      state.roles = C.defaultRoles(kml, state.rules);
      state.zoneInfo = C.zoneStats(kml);
      state.zoneAuto = state.zoneInfo.auto; state.zone = state.zoneAuto;
      var n = kml.placemarks.length;
      $('fileName').textContent = file.name + ' · ' + n + ' entidades en ' + (Object.keys(kml.folders).length - 1) + ' carpetas';
      renderFolders(); renderZone(); renderRules(); recompute(); drawMap(true);
      $('exportMsg').textContent = '';
    }).catch(function (err) {
      console.error(err);
      $('fileName').textContent = 'No se pudo leer ' + file.name + ': ' + err.message;
    });
  }
  $('file').addEventListener('change', function () { loadFile(this.files[0]); this.value = ''; });
  var dragDepth = 0;
  window.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth++; $('drop').classList.add('on'); });
  window.addEventListener('dragleave', function () { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('on'); } });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    e.preventDefault(); dragDepth = 0; $('drop').classList.remove('on');
    loadFile(e.dataTransfer.files[0]);
  });

  // ------------------------------------------------------------ exportar
  function baseName() { return state.fileName.replace(/\.km[lz]$/i, ''); }
  function download(data, name, type) {
    var url = URL.createObjectURL(new Blob([data], { type: type }));
    var a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  $('exportXlsx').addEventListener('click', function () {
    var inc = state.rows.filter(function (r) { return r.include; });
    var noTipo = inc.filter(function (r) { return !r.tipo; }).length;
    if (noTipo && !window.confirm(noTipo + ' puntos no tienen Tipo de Apoyo (en rojo en la tabla). ¿Exportar igualmente con esa celda vacía?')) return;
    syncUser();
    C.buildXlsx(state.rows, {
      propietaria: $('propietaria').value.trim(), usuaria: $('usuaria').value.trim(),
      estado: $('estado').value.trim(), includeOriginalName: $('origName').checked
    }, ExcelJS).then(function (buf) {
      var name = 'UTM ' + excelFolderNames() + ' - ' + baseName() + '.xlsx';
      download(buf, name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      $('exportMsg').textContent = 'Excel generado: ' + name + ' (' + inc.length + ' puntos, ' + C.epsgForZone(state.zone) + ').';
    }).catch(function (err) { $('exportMsg').textContent = 'Error al generar el Excel: ' + err.message; });
  });
  function excelFolderNames() {
    var names = Object.keys(state.roles).filter(function (id) { return C.toExcel(state.roles[id]) && state.kml.folders[id].parent !== null; })
      .map(function (id) { return state.kml.folders[id].name; });
    return names.length === 1 ? names[0] : 'PUNTOS';
  }

  $('exportDxf').addEventListener('click', function () {
    var r = C.buildDxf(state.kml, state.roles, state.zone, proj4, { labels: $('labels').value, textHeight: parseFloat($('textHeight').value) || 2 });
    var layers = r.layers.filter(function (l) { return !/_TXT$/.test(l); });
    var name = (layers.length === 1 ? layers[0] : baseName()) + ' (ETRS89 H' + state.zone + ').dxf';
    download(r.bytes, name, 'application/dxf');
    $('exportMsg').textContent = 'DXF generado: ' + name + ' · capas: ' + r.layers.join(', ') + ' · ' + C.epsgForZone(state.zone) + ', metros.';
  });

  // ------------------------------------------------------------ capas externas WMS / WMTS
  var OGC_STORE = 'conversorKmz.ogc.v1';
  map.createPane('externas'); map.getPane('externas').style.zIndex = 250; // sobre el fondo, bajo las entidades
  var ogc = { layers: [], caps: null, leaflet: {}, errors: {} };
  try { ogc.layers = JSON.parse(localStorage.getItem(OGC_STORE) || '[]') || []; } catch (e) { ogc.layers = []; }
  function ogcSave() { try { localStorage.setItem(OGC_STORE, JSON.stringify(ogc.layers)); } catch (e) { /* sin almacenamiento */ } }

  var WmtsLayer = L.TileLayer.extend({
    getTileUrl: function (c) { return window.OGC.wmtsTileUrl(this.options.cfg, c.z, c.x, c.y) || L.Util.emptyImageUrl; }
  });
  function makeLeaflet(cfg) {
    var common = { pane: 'externas', opacity: cfg.opacity, maxZoom: 20, attribution: esc(cfg.title) };
    var lyr;
    if (cfg.type === 'wms') {
      lyr = L.tileLayer.wms(cfg.url, Object.assign(common, {
        layers: cfg.name, format: cfg.format || 'image/png', transparent: true, version: cfg.version || '1.3.0', styles: ''
      }));
    } else {
      var maxNative = cfg.matrixIds ? cfg.matrixIds.length - 1 + (cfg.zoomOffset || 0) : 19;
      lyr = new WmtsLayer('', Object.assign(common, { cfg: cfg, maxNativeZoom: Math.min(maxNative, 20), minNativeZoom: cfg.zoomOffset || 0 }));
    }
    ogc.errors[cfg.id] = 0;
    lyr.on('tileerror', function () { ogc.errors[cfg.id]++; updateErr(cfg.id); });
    return lyr;
  }
  function updateErr(id) {
    var el = document.querySelector('[data-err="' + id + '"]');
    if (el) el.textContent = ogc.errors[id] ? ogc.errors[id] + ' teselas no se han podido cargar (¿URL, nombre de capa, autenticación o proyección?)' : '';
  }
  function ogcSync() {
    Object.keys(ogc.leaflet).forEach(function (id) {
      if (!ogc.layers.some(function (l) { return l.id === id; })) { map.removeLayer(ogc.leaflet[id]); delete ogc.leaflet[id]; }
    });
    ogc.layers.forEach(function (cfg, i) {
      var lyr = ogc.leaflet[cfg.id] || (ogc.leaflet[cfg.id] = makeLeaflet(cfg));
      lyr.setOpacity(cfg.opacity); lyr.setZIndex(i + 1);
      if (cfg.visible && !map.hasLayer(lyr)) lyr.addTo(map);
      if (!cfg.visible && map.hasLayer(lyr)) map.removeLayer(lyr);
    });
    ogcSave(); renderOgcLayers();
  }
  function renderOgcLayers() {
    var el = $('ogcLayers');
    if (!ogc.layers.length) { el.innerHTML = '<p class="muted">Ninguna.</p>'; return; }
    // se listan de arriba (encima) a abajo
    el.innerHTML = ogc.layers.slice().reverse().map(function (c) {
      var host = ''; try { host = new URL(c.url || c.template).host; } catch (e) { host = ''; }
      return '<div class="lay"><div class="lhead">' +
        '<input type="checkbox" data-vis="' + c.id + '"' + (c.visible ? ' checked' : '') + ' title="Mostrar u ocultar">' +
        '<span class="ltitle" title="' + esc(c.name + ' · ' + host) + '">' + esc(c.title) + '</span>' +
        '<span class="ltype">' + c.type.toUpperCase() + '</span>' +
        '<button class="btn icon" data-ozup="' + c.id + '" title="Subir (dibujar encima)">↑</button>' +
        '<button class="btn icon" data-ozdn="' + c.id + '" title="Bajar">↓</button>' +
        '<button class="btn icon" data-odel="' + c.id + '" title="Quitar">✕</button></div>' +
        '<div class="lopac">Opacidad <input type="range" min="0" max="100" step="5" value="' + Math.round(c.opacity * 100) + '" data-op="' + c.id + '"><span>' + Math.round(c.opacity * 100) + ' %</span></div>' +
        (c.warn ? '<div class="lwarn">' + esc(c.warn) + '</div>' : '') +
        '<div class="lwarn" data-err="' + c.id + '"></div></div>';
    }).join('');
    ogc.layers.forEach(function (c) { updateErr(c.id); });
  }
  function findOgc(id) { return ogc.layers.findIndex(function (l) { return l.id === id; }); }
  $('ogcLayers').addEventListener('change', function (e) {
    var id = e.target.getAttribute('data-vis'); if (id === null) return;
    ogc.layers[findOgc(id)].visible = e.target.checked; ogcSync();
  });
  $('ogcLayers').addEventListener('input', function (e) {
    var id = e.target.getAttribute('data-op'); if (id === null) return;
    var c = ogc.layers[findOgc(id)]; c.opacity = Number(e.target.value) / 100;
    if (ogc.leaflet[id]) ogc.leaflet[id].setOpacity(c.opacity);
    e.target.nextElementSibling.textContent = e.target.value + ' %';
    ogcSave();
  });
  $('ogcLayers').addEventListener('click', function (e) {
    var t = e.target, id, i;
    if ((id = t.getAttribute('data-odel')) !== null) ogc.layers.splice(findOgc(id), 1);
    else if ((id = t.getAttribute('data-ozup')) !== null) { i = findOgc(id); if (i < ogc.layers.length - 1) ogc.layers.splice(i + 1, 0, ogc.layers.splice(i, 1)[0]); }
    else if ((id = t.getAttribute('data-ozdn')) !== null) { i = findOgc(id); if (i > 0) ogc.layers.splice(i - 1, 0, ogc.layers.splice(i, 1)[0]); }
    else return;
    ogcSync();
  });

  function ogcType(url) {
    var t = $('ogcType').value;
    if (t !== 'auto') return t;
    return /wmts|\{TileMatrix\}/i.test(url) ? 'wmts' : 'wms';
  }
  $('ogcRead').addEventListener('click', function () {
    var url = $('ogcUrl').value.trim();
    if (!url) { $('ogcMsg').textContent = 'Escribe la URL del servicio.'; return; }
    var type = ogcType(url);
    var capUrl = window.OGC.capabilitiesUrl(url, type);
    $('ogcMsg').textContent = 'Leyendo capacidades…';
    $('ogcCaps').hidden = true; $('ogcManual').hidden = true;
    fetch(capUrl).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 401 || r.status === 403 ? ' (requiere autenticación)' : ''));
      return r.text();
    }).then(function (text) {
      var kind = window.OGC.detectType(text) || type;
      var caps = kind === 'wmts' ? window.OGC.parseWmts(text) : window.OGC.parseWms(text);
      caps.srcUrl = url; ogc.caps = caps;
      if (!caps.layers.length) throw new Error('el servicio no publica capas');
      $('ogcMsg').textContent = (caps.title || 'Servicio') + ' · ' + kind.toUpperCase() + ' · ' + caps.layers.length + ' capas.';
      $('ogcFilter').value = ''; renderCaps(); $('ogcCaps').hidden = false;
    }).catch(function (err) {
      var cors = err instanceof TypeError;
      $('ogcMsg').innerHTML = 'No se ha podido leer el GetCapabilities' +
        (cors ? ': el servidor no permite leerlo desde el navegador (CORS) o no responde.' : ': ' + esc(err.message) + '.') +
        ' Puedes añadir la capa a mano con su nombre.';
      showManual(type);
    });
  });
  function renderCaps() {
    var q = $('ogcFilter').value.trim().toLowerCase();
    var caps = ogc.caps;
    $('ogcCapsList').innerHTML = caps.layers.map(function (l, i) {
      if (q && (l.title + ' ' + l.name).toLowerCase().indexOf(q) < 0) return '';
      return '<label><input type="checkbox" data-cap="' + i + '"' + (l.mercator ? '' : ' disabled') + '><span>' + esc(l.title) +
        ' <span class="lname">(' + esc(l.name) + ')</span>' +
        (l.mercator ? '' : ' <span class="nomerc">· no admite EPSG:3857</span>') + '</span></label>';
    }).join('');
  }
  $('ogcFilter').addEventListener('input', renderCaps);
  $('ogcAddSel').addEventListener('click', function () {
    var sel = Array.prototype.slice.call($('ogcCapsList').querySelectorAll('input[data-cap]:checked'));
    if (!sel.length) { $('ogcMsg').textContent = 'Marca al menos una capa.'; return; }
    sel.forEach(function (cb) { ogc.layers.push(window.OGC.layerConfig(ogc.caps, ogc.caps.layers[cb.getAttribute('data-cap')], ogc.caps.srcUrl)); });
    $('ogcMsg').textContent = sel.length + ' capa(s) añadida(s).';
    $('ogcCaps').hidden = true; ogcSync();
  });
  function showManual(type) {
    $('ogcManual').hidden = false;
    $('mVersion').parentNode.style.display = type === 'wmts' ? 'none' : '';
    $('mTms').parentNode.parentNode.style.display = type === 'wmts' ? '' : 'none';
    $('mName').focus();
  }
  $('ogcManualBtn').addEventListener('click', function () {
    $('ogcCaps').hidden = true;
    showManual(ogcType($('ogcUrl').value.trim()));
  });
  $('mAdd').addEventListener('click', function () {
    var url = $('ogcUrl').value.trim(), name = $('mName').value.trim();
    if (!url || !name) { $('ogcMsg').textContent = 'Hacen falta la URL y el nombre de la capa.'; return; }
    var type = ogcType(url);
    ogc.layers.push(window.OGC.manualConfig(type, url, name, {
      format: $('mFormat').value.trim(), version: $('mVersion').value.trim(), tms: $('mTms').value.trim(), style: $('mStyle').value.trim()
    }));
    $('ogcMsg').textContent = 'Capa «' + name + '» añadida (' + type.toUpperCase() + ').';
    $('ogcManual').hidden = true; ogcSync();
  });
  ogcSync();

  // ------------------------------------------------------------ apartados desplegables
  var FOLD_STORE = 'conversorKmz.folds.v1';
  var folds = {};
  try { folds = JSON.parse(localStorage.getItem(FOLD_STORE) || '{}') || {}; } catch (e) { folds = {}; }
  ['fold4', 'fold6'].forEach(function (id) {
    var d = $(id);
    d.open = !!folds[id]; // cerrados al inicio salvo que se dejaran abiertos
    d.addEventListener('toggle', function () {
      folds[id] = d.open;
      try { localStorage.setItem(FOLD_STORE, JSON.stringify(folds)); } catch (e) { /* sin almacenamiento */ }
    });
  });

  // ------------------------------------------------------------ disposición mapa / tabla
  var LAYOUT_STORE = 'conversorKmz.layout.v1';
  var lay = { mode: 'bottom', frac: { bottom: 0.6, right: 0.6 } };
  try { var ls = JSON.parse(localStorage.getItem(LAYOUT_STORE) || 'null'); if (ls && ls.frac) lay = ls; } catch (e) { /* por defecto */ }
  function laySave() { try { localStorage.setItem(LAYOUT_STORE, JSON.stringify(lay)); } catch (e) { /* sin almacenamiento */ } }
  var mapResizePending = false;
  function refreshMap() {
    if (mapResizePending) return;
    mapResizePending = true;
    requestAnimationFrame(function () { mapResizePending = false; map.invalidateSize({ pan: false }); });
  }
  function applyLayout() {
    var right = lay.mode === 'right';
    $('mainarea').classList.toggle('right', right);
    $('map').style.flexBasis = (lay.frac[lay.mode] * 100).toFixed(2) + '%';
    $('layBottom').classList.toggle('on', !right);
    $('layRight').classList.toggle('on', right);
    checkNarrow(); refreshMap();
  }
  function checkNarrow() { $('mainarea').querySelector('.review').classList.toggle('narrow', $('mainarea').querySelector('.review').clientWidth < 640); }
  if (window.ResizeObserver) new ResizeObserver(function () { checkNarrow(); refreshMap(); }).observe($('mainarea').querySelector('.review'));
  window.addEventListener('resize', function () { checkNarrow(); refreshMap(); });
  $('layBottom').addEventListener('click', function () { lay.mode = 'bottom'; laySave(); applyLayout(); });
  $('layRight').addEventListener('click', function () { lay.mode = 'right'; laySave(); applyLayout(); });

  (function splitter() {
    var sp = $('splitter'), area = $('mainarea'), dragging = false;
    sp.addEventListener('pointerdown', function (e) {
      dragging = true; sp.setPointerCapture(e.pointerId);
      sp.classList.add('drag'); area.classList.add('dragging'); e.preventDefault();
    });
    sp.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var r = area.getBoundingClientRect();
      var f = lay.mode === 'right' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
      lay.frac[lay.mode] = Math.min(0.85, Math.max(0.15, f));
      $('map').style.flexBasis = (lay.frac[lay.mode] * 100).toFixed(2) + '%';
      checkNarrow(); refreshMap();
    });
    function end() { if (!dragging) return; dragging = false; sp.classList.remove('drag'); area.classList.remove('dragging'); laySave(); refreshMap(); }
    sp.addEventListener('pointerup', end); sp.addEventListener('pointercancel', end);
    sp.addEventListener('dblclick', function () { lay.frac[lay.mode] = 0.6; laySave(); applyLayout(); });
  })();
  applyLayout();

  // ------------------------------------------------------------ inicio
  loadSettings(); syncUser(); renderRules(); renderZone();
  window.__app = state; window.__ogc = ogc; window.__map = map; // para depuración
})();
