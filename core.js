/*
 * CONVERSOR DE KMZ - lógica de conversión (sin interfaz).
 * Funciona en el navegador (window.KMZCore) y en Node (module.exports) para pruebas.
 * Dependencias que se inyectan: proj4, JSZip, ExcelJS y un DOMParser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KMZCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- utilidades
  function kids(el, name) {
    var out = [];
    if (!el || !el.childNodes) return out;
    for (var i = 0; i < el.childNodes.length; i++) {
      var c = el.childNodes[i];
      if (c.nodeType === 1 && (!name || c.localName === name)) out.push(c);
    }
    return out;
  }
  function kid(el, name) { return kids(el, name)[0] || null; }
  function desc(el, name) {
    var out = [];
    (function walk(e) {
      kids(e).forEach(function (c) { if (c.localName === name) out.push(c); walk(c); });
    })(el);
    return out;
  }
  function text(el) { return el ? String(el.textContent || '').trim() : ''; }
  function kidText(el, name) { return text(kid(el, name)); }

  function htmlToText(s) {
    if (!s) return '';
    return String(s)
      .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  }

  // KML guarda los colores como aabbggrr
  function kmlColor(s) {
    s = (s || '').trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{8}$/.test(s)) return null;
    return '#' + s.substr(6, 2) + s.substr(4, 2) + s.substr(2, 2);
  }

  function parseCoords(s) {
    return String(s || '').trim().split(/\s+/).filter(Boolean).map(function (t) {
      var p = t.split(',').map(Number);
      return [p[0], p[1], isFinite(p[2]) ? p[2] : 0];
    }).filter(function (p) { return isFinite(p[0]) && isFinite(p[1]); });
  }

  // ---------------------------------------------------------------- lectura
  function isZip(buf) {
    var b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    return b[0] === 0x50 && b[1] === 0x4b;
  }

  /** Devuelve el texto KML de un .kmz (zip) o .kml. */
  function readKmlText(arrayBuffer, JSZip) {
    if (!isZip(arrayBuffer)) {
      return Promise.resolve(new TextDecoder('utf-8').decode(arrayBuffer));
    }
    return JSZip.loadAsync(arrayBuffer).then(function (zip) {
      var names = Object.keys(zip.files).filter(function (n) { return /\.kml$/i.test(n) && !zip.files[n].dir; });
      if (!names.length) throw new Error('El KMZ no contiene ningún archivo .kml');
      var main = names.find(function (n) { return /(^|\/)doc\.kml$/i.test(n); }) ||
        names.sort(function (a, b) { return a.split('/').length - b.split('/').length; })[0];
      return zip.file(main).async('string');
    });
  }

  /**
   * Analiza el KML: árbol de carpetas, entidades (placemarks) y estilos.
   */
  function parseKml(kmlText, DOMParserImpl) {
    var DP = DOMParserImpl || (typeof DOMParser !== 'undefined' ? DOMParser : null);
    var doc = new DP().parseFromString(kmlText, 'text/xml');
    var kmlEl = doc.documentElement;
    if (!kmlEl || kmlEl.localName !== 'kml') throw new Error('El archivo no es un KML válido');

    // estilos
    var styles = {}, styleMaps = {};
    desc(kmlEl, 'Style').forEach(function (s) { var id = s.getAttribute('id'); if (id) styles[id] = readStyle(s); });
    desc(kmlEl, 'StyleMap').forEach(function (sm) {
      var id = sm.getAttribute('id'); if (!id) return;
      kids(sm, 'Pair').forEach(function (p) {
        if (kidText(p, 'key') === 'normal') styleMaps[id] = kidText(p, 'styleUrl').replace(/^.*#/, '');
      });
    });
    function resolveStyle(url) {
      var id = (url || '').replace(/^.*#/, '');
      if (styleMaps[id]) id = styleMaps[id];
      return styles[id] || {};
    }

    var folders = {}, placemarks = [], fid = 0, pid = 0;
    var top = kid(kmlEl, 'Document') || kid(kmlEl, 'Folder') || kmlEl;
    var rootName = kidText(top, 'name') || 'KML';

    function makeFolder(name, parent) {
      var f = {
        id: 'f' + (fid++), name: name, parent: parent ? parent.id : null,
        path: parent && parent.parent !== null ? parent.path + ' / ' + name : (parent ? name : name),
        children: [], placemarks: [], counts: { points: 0, lines: 0, polygons: 0 }
      };
      folders[f.id] = f;
      if (parent) parent.children.push(f.id);
      return f;
    }
    var root = makeFolder(rootName, null);

    (function walk(el, folder) {
      kids(el).forEach(function (c) {
        if (c.localName === 'Folder' || c.localName === 'Document') {
          walk(c, makeFolder(kidText(c, 'name') || '(sin nombre)', folder));
        } else if (c.localName === 'Placemark') {
          var pm = readPlacemark(c, folder);
          if (pm) { placemarks.push(pm); folder.placemarks.push(pm.id); }
        }
      });
    })(top, root);

    function readPlacemark(el, folder) {
      var st = resolveStyle(kidText(el, 'styleUrl'));
      var inline = kid(el, 'Style');
      if (inline) { var s2 = readStyle(inline); st = Object.assign({}, st, s2); }
      var geoms = [];
      (function g(e) {
        kids(e).forEach(function (c) {
          switch (c.localName) {
            case 'Point': geoms.push({ type: 'Point', coords: parseCoords(kidText(c, 'coordinates')) }); break;
            case 'LineString': geoms.push({ type: 'Line', coords: parseCoords(kidText(c, 'coordinates')) }); break;
            case 'LinearRing': geoms.push({ type: 'Polygon', coords: parseCoords(kidText(c, 'coordinates')) }); break;
            case 'Polygon':
              var outer = kid(c, 'outerBoundaryIs');
              var ring = outer ? kid(outer, 'LinearRing') : null;
              var inners = kids(c, 'innerBoundaryIs').map(function (ib) { return parseCoords(kidText(kid(ib, 'LinearRing'), 'coordinates')); });
              if (ring) geoms.push({ type: 'Polygon', coords: parseCoords(kidText(ring, 'coordinates')), holes: inners });
              break;
            case 'MultiGeometry': g(c); break;
          }
        });
      })(el);
      geoms = geoms.filter(function (x) { return x.coords.length > 0; });
      if (!geoms.length) return null;
      var ext = {};
      desc(el, 'Data').forEach(function (d) { ext[d.getAttribute('name')] = kidText(d, 'value'); });
      desc(el, 'SimpleData').forEach(function (d) { ext[d.getAttribute('name')] = text(d); });
      geoms.forEach(function (g) {
        if (g.type === 'Point') folder.counts.points++;
        else if (g.type === 'Line') folder.counts.lines++;
        else folder.counts.polygons++;
      });
      return {
        id: 'p' + (pid++), folderId: folder.id, name: kidText(el, 'name'),
        description: htmlToText(kidText(el, 'description')), ext: ext, style: st, geoms: geoms
      };
    }

    return { name: rootName, rootId: root.id, folders: folders, placemarks: placemarks };
  }

  function readStyle(s) {
    var o = {};
    var ls = kid(s, 'LineStyle'), ps = kid(s, 'PolyStyle'), is = kid(s, 'IconStyle');
    if (ls) { o.lineColor = kmlColor(kidText(ls, 'color')); o.lineWidth = parseFloat(kidText(ls, 'width')) || null; }
    if (ps) o.polyColor = kmlColor(kidText(ps, 'color'));
    if (is) {
      o.iconColor = kmlColor(kidText(is, 'color'));
      var ic = kid(is, 'Icon'); if (ic) o.iconHref = kidText(ic, 'href');
    }
    Object.keys(o).forEach(function (k) { if (o[k] == null) delete o[k]; });
    return o;
  }

  /** Carpetas ancestras (incluida la propia) de una carpeta. */
  function folderChain(kml, folderId) {
    var out = [];
    for (var f = kml.folders[folderId]; f; f = f.parent !== null ? kml.folders[f.parent] : null) out.push(f);
    return out;
  }

  // ---------------------------------------------------------------- proyección
  function utmZone(lon) { return Math.floor((lon + 180) / 6) + 1; }

  function zoneStats(kml) {
    var z = {}, sumLon = 0, n = 0;
    kml.placemarks.forEach(function (p) {
      p.geoms.forEach(function (g) {
        g.coords.forEach(function (c) { var k = utmZone(c[0]); z[k] = (z[k] || 0) + 1; sumLon += c[0]; n++; });
      });
    });
    var auto = n ? utmZone(sumLon / n) : 30;
    return { auto: auto, zones: z, multiple: Object.keys(z).length > 1 };
  }

  function epsgForZone(zone) { return 'EPSG:' + (25800 + Number(zone)); }

  /** Proyector EPSG:4326 -> ETRS89 / UTM huso N (EPSG:258NN). */
  function projector(zone, proj4) {
    var def = '+proj=utm +zone=' + zone + ' +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
    var t = proj4('EPSG:4326', def);
    return function (lon, lat) { return t.forward([lon, lat]); };
  }

  // ---------------------------------------------------------------- tipo de apoyo
  // naming: 'code' = código correlativo (AR10001...), 'kmz' = nombre del punto en el KMZ
  var DEFAULT_RULES = [
    { pattern: 'CR*', tipo: 'Cámara', naming: 'code' },
    { pattern: 'ARQ D*', tipo: 'Doble', naming: 'code' },
    { pattern: 'ARQUETA D*', tipo: 'Doble', naming: 'code' },
    { pattern: 'ARQ H*', tipo: 'Sencilla', naming: 'code' },
    { pattern: 'ARQ I*', tipo: 'Sencilla', naming: 'code' },
    { pattern: 'IM*', tipo: 'Sencilla', naming: 'code' },
    { pattern: '400*', tipo: 'Apoyo', naming: 'kmz' },
    { pattern: '220*', tipo: 'Apoyo', naming: 'kmz' },
    { pattern: '132*', tipo: 'Apoyo', naming: 'kmz' },
    { pattern: '66*', tipo: 'Apoyo', naming: 'kmz' },
    { pattern: 'POSTE*', tipo: 'Poste', naming: 'kmz' }
  ];

  /**
   * Reglas guardadas por una versión anterior (sin «naming»): se completa el campo
   * y se añaden al final las reglas por defecto que falten.
   */
  function migrateRules(rules) {
    if (!Array.isArray(rules) || !rules.length) return DEFAULT_RULES.map(function (r) { return Object.assign({}, r); });
    var old = rules.some(function (r) { return !r.naming; });
    var out = rules.map(function (r) {
      var o = Object.assign({}, r);
      if (!o.naming) { var d = DEFAULT_RULES.find(function (x) { return x.tipo === o.tipo; }); o.naming = d ? d.naming : 'code'; }
      return o;
    });
    if (old) DEFAULT_RULES.forEach(function (d) {
      if (!out.some(function (r) { return normName(r.pattern) === normName(d.pattern); })) out.push(Object.assign({}, d));
    });
    return out;
  }

  /** Cómo se nombra en el Excel un tipo: según la primera regla con ese tipo. */
  function namingForTipo(tipo, rules) {
    if (!tipo) return 'code';
    var r = rules.find(function (x) { return x.tipo === tipo; });
    return r && r.naming === 'kmz' ? 'kmz' : 'code';
  }

  function normName(s) { return String(s || '').trim().replace(/\s+/g, ' ').toUpperCase(); }

  function ruleRegex(pattern) {
    var p = normName(pattern);
    if (!p) return null;
    if (p.indexOf('*') < 0 && p.indexOf('?') < 0) p += '*';
    var re = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp('^' + re + '$');
  }

  /** Primera regla que encaja con el nombre (en el orden de la tabla). */
  function matchTipo(name, rules) {
    var n = normName(name);
    for (var i = 0; i < rules.length; i++) {
      var re = ruleRegex(rules[i].pattern);
      if (re && rules[i].tipo && re.test(n)) return rules[i].tipo;
    }
    return null;
  }

  // ---------------------------------------------------------------- roles de carpeta
  /**
   * Rol por defecto de cada carpeta: 'excel' (puntos), 'dxf' (líneas), 'ninguno'.
   * Una carpeta de puntos va al Excel si la mayoría de sus nombres encaja con alguna regla.
   */
  function defaultRoles(kml, rules) {
    var roles = {};
    Object.keys(kml.folders).forEach(function (id) {
      var f = kml.folders[id];
      var pms = f.placemarks.map(function (pid) { return kml.placemarks.find(function (p) { return p.id === pid; }); });
      if (!pms.length) { roles[id] = 'ninguno'; return; }
      if (f.counts.lines + f.counts.polygons > 0 && f.counts.points === 0) { roles[id] = 'dxf'; return; }
      var pts = pms.filter(function (p) { return p.geoms.some(function (g) { return g.type === 'Point'; }); });
      var ok = pts.filter(function (p) { return matchTipo(p.name, rules); }).length;
      if (pts.length && ok / pts.length >= 0.5) roles[id] = f.counts.lines + f.counts.polygons > 0 ? 'ambos' : 'excel';
      else if (f.counts.lines + f.counts.polygons > 0) roles[id] = 'dxf';
      else roles[id] = 'ninguno';
    });
    return roles;
  }
  function toExcel(role) { return role === 'excel' || role === 'ambos'; }
  function toDxf(role) { return role === 'dxf' || role === 'ambos'; }

  // ---------------------------------------------------------------- filas del Excel
  /**
   * Construye las filas de puntos (sin código asignado todavía).
   * prev: filas anteriores, para conservar ediciones manuales (tipo, incluir).
   */
  function buildPointRows(kml, roles, zone, proj4, rules, prev) {
    var fwd = projector(zone, proj4);
    var keep = {};
    (prev || []).forEach(function (r) { keep[r.key] = r; });
    var rows = [];
    kml.placemarks.forEach(function (p) {
      if (!toExcel(roles[p.folderId])) return;
      p.geoms.forEach(function (g, gi) {
        if (g.type !== 'Point') return;
        var c = g.coords[0], xy = fwd(c[0], c[1]);
        var key = p.id + ':' + gi;
        var auto = matchTipo(p.name, rules);
        var old = keep[key];
        rows.push({
          key: key, pid: p.id, folderId: p.folderId, name: p.name, lon: c[0], lat: c[1],
          x: xy[0], y: xy[1], zoneNatural: utmZone(c[0]),
          tipoAuto: auto,
          tipo: old && old.tipoManual ? old.tipo : auto,
          tipoManual: !!(old && old.tipoManual),
          nameManual: old && old.nameManual ? old.nameManual : '',
          naming: 'code',
          include: old ? old.include : true,
          code: '', autoName: '', warnings: []
        });
      });
    });
    rows.forEach(function (r) { r.naming = namingForTipo(r.tipo, rules); });
    rows.sort(function (a, b) { return a.x - b.x || a.y - b.y; });
    return rows;
  }

  /**
   * Nombre de cada fila incluida, en orden de X:
   * - tipos con nombre «correlativo»: AR10001, AR10002... (solo estos consumen números)
   * - tipos con nombre «KMZ» (Apoyo, Poste): el nombre del punto en el KMZ
   * - un nombre escrito a mano en la tabla tiene prioridad y no consume número.
   */
  function assignCodes(rows, prefix, start) {
    var n = parseInt(start, 10); if (!isFinite(n)) n = 1;
    var width = String(start).length;
    rows.forEach(function (r) {
      r.autoName = '';
      if (!r.include) { r.code = ''; return; }
      if (r.naming === 'kmz') r.autoName = r.name;
      else if (!r.nameManual) { var s = String(n++); while (s.length < width) s = '0' + s; r.autoName = (prefix || '') + s; }
      r.code = r.nameManual || r.autoName;
    });
    return rows;
  }

  /** Avisos: sin tipo, nombres duplicados, puntos muy cercanos, nombre distinto del atributo text, otro huso. */
  function computeWarnings(rows, kml, opts) {
    opts = opts || {};
    var minDist = opts.minDist != null ? opts.minDist : 1;
    var zone = opts.zone;
    var list = [];
    var pmById = {}; kml.placemarks.forEach(function (p) { pmById[p.id] = p; });
    rows.forEach(function (r) { r.warnings = []; });
    function add(r, type, msg) { r.warnings.push({ type: type, msg: msg }); list.push({ key: r.key, name: r.name, type: type, msg: msg }); }

    var inc = rows.filter(function (r) { return r.include; });
    inc.forEach(function (r) { if (!r.tipo) add(r, 'tipo', 'Ningún patrón de Tipo de Apoyo encaja con el nombre'); });

    var byCode = {};
    inc.forEach(function (r) { if (r.code) { var k = normName(r.code); (byCode[k] = byCode[k] || []).push(r); } });
    Object.keys(byCode).forEach(function (k) {
      var g = byCode[k];
      if (g.length > 1) g.forEach(function (r) { add(r, 'nombreExcel', 'El nombre «' + r.code + '» saldría ' + g.length + ' veces en el Excel'); });
    });

    var byName = {};
    inc.forEach(function (r) { var k = normName(r.name); (byName[k] = byName[k] || []).push(r); });
    Object.keys(byName).forEach(function (k) {
      var g = byName[k];
      if (g.length > 1) g.forEach(function (r) { add(r, 'duplicado', 'Nombre repetido ' + g.length + ' veces'); });
    });

    // puntos cercanos (filas ordenadas por X: basta mirar hacia delante mientras dx < minDist)
    var sorted = inc.slice().sort(function (a, b) { return a.x - b.x; });
    for (var i = 0; i < sorted.length; i++) {
      for (var j = i + 1; j < sorted.length && sorted[j].x - sorted[i].x < minDist; j++) {
        var d = Math.hypot(sorted[j].x - sorted[i].x, sorted[j].y - sorted[i].y);
        if (d < minDist) {
          add(sorted[i], 'cercano', 'A ' + d.toFixed(2) + ' m de «' + sorted[j].name + '»');
          add(sorted[j], 'cercano', 'A ' + d.toFixed(2) + ' m de «' + sorted[i].name + '»');
        }
      }
    }

    inc.forEach(function (r) {
      var p = pmById[r.pid];
      var t = p && p.ext && (p.ext.text || p.ext.name);
      if (t) {
        var a = normName(r.name).replace(/\s+CE$/, ''), b = normName(t);
        if (a && b && b.indexOf(a) !== 0 && a.indexOf(b) !== 0)
          add(r, 'nombre', 'El atributo «text» dice «' + t + '»');
      }
      if (zone && r.zoneNatural !== Number(zone))
        add(r, 'huso', 'Geográficamente está en el huso ' + r.zoneNatural + ' (se proyecta en el ' + zone + ')');
    });
    return list;
  }

  // ---------------------------------------------------------------- Excel
  var XLS_COLUMNS = [
    { header: 'Código BDI', width: 11.44 },
    { header: 'Nombre', width: 26.89 },
    { header: 'Estado Constructivo', width: 18 },
    { header: 'Tipo de Apoyo', width: 11.44 },
    { header: 'Empresa Propietaria', width: 11.44 },
    { header: 'Empresa Eléctrica Usuaria', width: 11.44 },
    { header: 'Coordenada X', width: 14.66 },
    { header: 'Coordenada Y', width: 13.89 }
  ];

  /**
   * Excel con el formato de «UTM ARQUETAS»: cabecera gris en negrita con bordes,
   * coordenadas con formato 0.00 (se guardan con 3 decimales) y el nombre original del KMZ en la columna I.
   */
  function buildXlsx(rows, opts, ExcelJS) {
    var wb = new ExcelJS.Workbook();
    wb.creator = 'Conversor de KMZ';
    var ws = wb.addWorksheet(opts.sheetName || 'UTM ARQUETAS');
    var cols = XLS_COLUMNS.map(function (c) { return { width: c.width }; });
    cols.push({ width: 26.89 });
    ws.columns = cols;
    var font = { name: 'Calibri', size: 11 };
    var thin = { style: 'thin', color: { argb: 'FF000000' } };

    var h = ws.getRow(1);
    XLS_COLUMNS.forEach(function (c, i) {
      var cell = h.getCell(i + 1);
      cell.value = c.header;
      cell.font = Object.assign({ bold: true }, font);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0C0C0' } };
      cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    h.height = 43.2;

    var r = 2;
    rows.filter(function (x) { return x.include; }).forEach(function (row) {
      var vals = [null, row.code, opts.estado || 'En Servicio', row.tipo || '',
        opts.propietaria || '', opts.usuaria || '',
        Math.round(row.x * 1000) / 1000, Math.round(row.y * 1000) / 1000];
      var xr = ws.getRow(r++);
      vals.forEach(function (v, i) {
        var cell = xr.getCell(i + 1);
        if (v !== null) cell.value = v;
        cell.font = font;
        cell.alignment = { horizontal: 'center' };
        if (i >= 6) cell.numFmt = '0.00';
      });
      if (opts.includeOriginalName !== false) {
        var ci = xr.getCell(9); ci.value = row.name; ci.font = font;
      }
      xr.height = 14.4;
    });
    return wb.xlsx.writeBuffer();
  }

  // ---------------------------------------------------------------- DXF
  // Paleta ACI básica (1-9) + grises para aproximar colores de KML
  var ACI = {
    1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255],
    6: [255, 0, 255], 7: [255, 255, 255], 8: [128, 128, 128], 9: [192, 192, 192],
    30: [255, 127, 0], 140: [0, 170, 255], 150: [0, 127, 255], 200: [170, 0, 255], 40: [255, 191, 0]
  };
  function hexToAci(hex) {
    if (!hex) return 7;
    var r = parseInt(hex.substr(1, 2), 16), g = parseInt(hex.substr(3, 2), 16), b = parseInt(hex.substr(5, 2), 16);
    var best = 7, bd = Infinity;
    Object.keys(ACI).forEach(function (k) {
      var c = ACI[k], d = (c[0] - r) * (c[0] - r) + (c[1] - g) * (c[1] - g) + (c[2] - b) * (c[2] - b);
      if (d < bd) { bd = d; best = Number(k); }
    });
    return best;
  }

  function layerName(s) {
    var n = String(s || '0').trim().replace(/[<>\/\\":;?*|=',`]/g, '_').replace(/\s+/g, '_').toUpperCase();
    return n.substr(0, 250) || '0';
  }

  /**
   * DXF R12 (AC1009), la versión que lee cualquier CAD o SIG.
   * Una capa por carpeta (color tomado del estilo KML), polilíneas 2D en metros ETRS89 UTM.
   * opts.labels: 'none' | 'name' | 'description' | 'both'; opts.textHeight (m)
   */
  function buildDxf(kml, roles, zone, proj4, opts) {
    opts = opts || {};
    var fwd = projector(zone, proj4);
    var th = opts.textHeight || 2;
    var labels = opts.labels || 'none';
    var layers = {}, ents = [];
    var ext = { minx: Infinity, miny: Infinity, maxx: -Infinity, maxy: -Infinity };
    function grow(x, y) { if (x < ext.minx) ext.minx = x; if (y < ext.miny) ext.miny = y; if (x > ext.maxx) ext.maxx = x; if (y > ext.maxy) ext.maxy = y; }
    function f(n) { return (Math.round(n * 10000) / 10000).toFixed(4); }
    function layerFor(p) {
      var folder = kml.folders[p.folderId];
      var name = layerName(folder.parent === null ? kml.name.replace(/\.km[lz]$/i, '') : folder.name);
      if (!layers[name]) layers[name] = { color: hexToAci(p.style.lineColor || p.style.polyColor || p.style.iconColor) };
      return name;
    }

    kml.placemarks.forEach(function (p) {
      if (!toDxf(roles[p.folderId])) return;
      var ly = layerFor(p);
      p.geoms.forEach(function (g) {
        var pts = g.coords.map(function (c) { var xy = fwd(c[0], c[1]); grow(xy[0], xy[1]); return xy; });
        if (g.type === 'Point') {
          ents.push(['0', 'POINT', '8', ly, '10', f(pts[0][0]), '20', f(pts[0][1]), '30', '0.0']);
        } else {
          var closed = g.type === 'Polygon';
          if (closed && pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts = pts.slice(0, -1);
          if (pts.length < 2) return;
          var col = hexToAci(p.style.lineColor || p.style.polyColor);
          if (col === layers[ly].color) col = null; // color «por capa»
          polyline(ly, pts, closed, col);
          (g.holes || []).forEach(function (h) {
            var hp = h.map(function (c) { return fwd(c[0], c[1]); });
            if (hp.length > 2) polyline(ly, hp, true, col);
          });
        }
        var lab = labelText(p, labels);
        if (lab) addLabel(ly + '_TXT', lab, pts, layers[ly].color);
      });
    });

    function polyline(ly, pts, closed, color) {
      var e = ['0', 'POLYLINE', '8', ly];
      if (color) e.push('62', String(color));
      e.push('66', '1', '10', '0.0', '20', '0.0', '30', '0.0', '70', closed ? '1' : '0');
      pts.forEach(function (q) { e.push('0', 'VERTEX', '8', ly, '10', f(q[0]), '20', f(q[1]), '30', '0.0'); });
      e.push('0', 'SEQEND', '8', ly);
      ents.push(e);
    }
    function addLabel(ly, txt, pts, color) {
      if (!layers[ly]) layers[ly] = { color: color };
      var x, y, ang = 0;
      if (pts.length === 1) { x = pts[0][0] + th * 0.6; y = pts[0][1] + th * 0.6; }
      else {
        // punto medio de la longitud total
        var L = 0, segs = [];
        for (var i = 1; i < pts.length; i++) { var d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); segs.push(d); L += d; }
        var half = L / 2, acc = 0;
        for (var k = 0; k < segs.length; k++) {
          if (acc + segs[k] >= half || k === segs.length - 1) {
            var t = segs[k] ? (half - acc) / segs[k] : 0, a = pts[k], b = pts[k + 1];
            x = a[0] + (b[0] - a[0]) * t; y = a[1] + (b[1] - a[1]) * t;
            ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
            if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
            break;
          }
          acc += segs[k];
        }
      }
      txt.split('\n').forEach(function (line, i) {
        var off = i * th * 1.4, rad = (ang - 90) * Math.PI / 180;
        ents.push(['0', 'TEXT', '8', ly, '10', f(x + Math.cos(rad) * off), '20', f(y + Math.sin(rad) * off), '30', '0.0',
          '40', f(th), '1', line, '50', f(ang)]);
      });
    }

    var out = [];
    function push() { for (var i = 0; i < arguments.length; i++) out.push(arguments[i]); }
    if (!isFinite(ext.minx)) ext = { minx: 0, miny: 0, maxx: 0, maxy: 0 };
    push('0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1009',
      '9', '$DWGCODEPAGE', '3', 'ANSI_1252',
      '9', '$INSBASE', '10', '0.0', '20', '0.0', '30', '0.0',
      '9', '$EXTMIN', '10', f(ext.minx), '20', f(ext.miny), '30', '0.0',
      '9', '$EXTMAX', '10', f(ext.maxx), '20', f(ext.maxy), '30', '0.0',
      '0', 'ENDSEC');
    var lnames = Object.keys(layers);
    push('0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LTYPE', '70', '1',
      '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
      '0', 'ENDTAB',
      '0', 'TABLE', '2', 'LAYER', '70', String(lnames.length + 1),
      '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS');
    lnames.forEach(function (n) { push('0', 'LAYER', '2', n, '70', '0', '62', String(layers[n].color), '6', 'CONTINUOUS'); });
    push('0', 'ENDTAB',
      '0', 'TABLE', '2', 'STYLE', '70', '1',
      '0', 'STYLE', '2', 'STANDARD', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', '2.5', '3', 'txt', '4', '',
      '0', 'ENDTAB', '0', 'ENDSEC');
    push('0', 'SECTION', '2', 'ENTITIES');
    ents.forEach(function (e) { push.apply(null, e); });
    push('0', 'ENDSEC', '0', 'EOF');

    var str = out.join('\r\n') + '\r\n';
    return { text: str, bytes: encodeAnsi(str), layers: lnames, entities: ents.length, extent: ext };
  }

  function labelText(p, mode) {
    if (mode === 'name') return p.name;
    if (mode === 'description') return p.description;
    if (mode === 'both') return [p.name, p.description].filter(Boolean).join('\n');
    return '';
  }

  /** Windows-1252 (tildes, ñ...). Los caracteres fuera de rango se escriben como \U+XXXX (AutoCAD los entiende). */
  function encodeAnsi(s) {
    var extra = { 0x20AC: 0x80, 0x201A: 0x82, 0x2026: 0x85, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2013: 0x96, 0x2014: 0x97 };
    var bytes = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80 || (c >= 0xA0 && c <= 0xFF)) bytes.push(c);
      else if (extra[c]) bytes.push(extra[c]);
      else {
        var u = '\\U+' + ('0000' + c.toString(16).toUpperCase()).slice(-4);
        for (var k = 0; k < u.length; k++) bytes.push(u.charCodeAt(k));
      }
    }
    return new Uint8Array(bytes);
  }

  return {
    readKmlText: readKmlText, parseKml: parseKml, folderChain: folderChain,
    utmZone: utmZone, zoneStats: zoneStats, epsgForZone: epsgForZone, projector: projector,
    DEFAULT_RULES: DEFAULT_RULES, migrateRules: migrateRules, namingForTipo: namingForTipo, matchTipo: matchTipo, normName: normName,
    defaultRoles: defaultRoles, toExcel: toExcel, toDxf: toDxf,
    buildPointRows: buildPointRows, assignCodes: assignCodes, computeWarnings: computeWarnings,
    buildXlsx: buildXlsx, buildDxf: buildDxf, kmlColor: kmlColor, layerName: layerName
  };
});
