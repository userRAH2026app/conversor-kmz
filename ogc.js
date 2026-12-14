/*
 * CONVERSOR DE KMZ - servicios OGC externos (WMS / WMTS), solo visualización.
 * Lectura de GetCapabilities y construcción de URL. Sin interfaz (window.OGC / module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OGC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var Z0_SCALE = 559082264.0287178; // escala del nivel 0 de GoogleMapsCompatible (EPSG:3857)
  var MERC = /(3857|900913|3785|102100|102113)/;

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
  function txt(el) { return el ? String(el.textContent || '').trim() : ''; }
  function kt(el, name) { return txt(kid(el, name)); }
  function href(el) {
    if (!el) return '';
    return el.getAttribute('xlink:href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || el.getAttribute('href') || '';
  }

  /** Añade/reemplaza parámetros de consulta sin perder los que ya tenga la URL (p. ej. un token). */
  function withParams(url, params, removeKeys) {
    var hashless = String(url).trim().split('#')[0];
    var qi = hashless.indexOf('?');
    var base = qi < 0 ? hashless : hashless.slice(0, qi);
    var query = qi < 0 ? '' : hashless.slice(qi + 1);
    var drop = (removeKeys || []).concat(Object.keys(params || {})).map(function (k) { return k.toLowerCase(); });
    var parts = query.split('&').filter(function (p) {
      if (!p) return false;
      var k = decodeURIComponent(p.split('=')[0]).toLowerCase();
      return drop.indexOf(k) < 0;
    });
    Object.keys(params || {}).forEach(function (k) {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    });
    return base + (parts.length ? '?' + parts.join('&') : '');
  }

  var OGC_KEYS = ['service', 'request', 'version', 'layers', 'layer', 'styles', 'style', 'format', 'crs', 'srs', 'bbox',
    'width', 'height', 'transparent', 'tilematrixset', 'tilematrix', 'tilerow', 'tilecol'];

  /** URL base limpia (sin parámetros OGC, conserva tokens). */
  function cleanBase(url) { return withParams(url, {}, OGC_KEYS); }

  function capabilitiesUrl(url, type) {
    if (/\{TileMatrix\}|WMTSCapabilities\.xml/i.test(url)) return url; // WMTS REST
    return withParams(url, { SERVICE: type === 'wmts' ? 'WMTS' : 'WMS', REQUEST: 'GetCapabilities' }, OGC_KEYS);
  }

  function parseXml(text, DP) {
    var P = DP || (typeof DOMParser !== 'undefined' ? DOMParser : null);
    var doc = new P().parseFromString(text, 'text/xml');
    var r = doc.documentElement;
    if (!r || r.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length)
      throw new Error('La respuesta no es un XML válido');
    if (/ServiceExceptionReport|ExceptionReport/.test(r.localName))
      throw new Error('El servidor devolvió un error: ' + txt(r).slice(0, 200));
    return r;
  }

  // ------------------------------------------------------------------ WMS
  function parseWms(text, DP) {
    var r = parseXml(text, DP);
    if (!/WMS_Capabilities|WMT_MS_Capabilities/.test(r.localName)) throw new Error('No es un GetCapabilities de WMS');
    var version = r.getAttribute('version') || '1.3.0';
    var service = kid(r, 'Service'), cap = kid(r, 'Capability');
    var req = kid(cap, 'Request'), gm = kid(req, 'GetMap');
    var formats = kids(gm, 'Format').map(txt);
    var getMap = '';
    var dcp = kid(gm, 'DCPType'); var http = kid(dcp, 'HTTP'); var get = kid(http, 'Get');
    if (get) getMap = href(kid(get, 'OnlineResource'));
    var layers = [];
    (function walk(el, inherited) {
      kids(el, 'Layer').forEach(function (L) {
        var crs = inherited.concat(kids(L, 'CRS').map(txt), kids(L, 'SRS').map(txt).join(' ').split(/\s+/).filter(Boolean));
        var name = kt(L, 'Name');
        if (name) layers.push({
          name: name, title: kt(L, 'Title') || name, abstract: kt(L, 'Abstract'),
          crs: crs, mercator: crs.some(function (c) { return MERC.test(c); }),
          styles: kids(L, 'Style').map(function (s) { return kt(s, 'Name'); }).filter(Boolean)
        });
        walk(L, crs);
      });
    })(cap, []);
    var fmt = ['image/png', 'image/png8', 'image/jpeg'].find(function (f) { return formats.indexOf(f) >= 0; }) || formats[0] || 'image/png';
    return { type: 'wms', version: version, title: kt(service, 'Title'), getMapUrl: getMap, format: fmt, layers: layers };
  }

  // ------------------------------------------------------------------ WMTS
  function parseWmts(text, DP) {
    var r = parseXml(text, DP);
    if (r.localName !== 'Capabilities') throw new Error('No es un GetCapabilities de WMTS');
    var contents = kid(r, 'Contents');
    var sid = kid(r, 'ServiceIdentification');
    var sets = {};
    kids(contents, 'TileMatrixSet').forEach(function (s) {
      var id = kt(s, 'Identifier');
      var mats = kids(s, 'TileMatrix').map(function (m) {
        return { id: kt(m, 'Identifier'), scale: parseFloat(kt(m, 'ScaleDenominator')) };
      });
      sets[id] = { id: id, crs: kt(s, 'SupportedCRS'), wellKnown: kt(s, 'WellKnownScaleSet'), matrices: mats };
    });
    // URL KVP de GetTile
    var kvp = '';
    var om = kid(r, 'OperationsMetadata');
    kids(om, 'Operation').forEach(function (op) {
      if (op.getAttribute('name') !== 'GetTile') return;
      var get = kid(kid(kid(op, 'DCP'), 'HTTP'), 'Get');
      if (get) kvp = href(get);
    });
    var layers = kids(contents, 'Layer').map(function (L) {
      var styles = kids(L, 'Style').map(function (s) { return { id: kt(s, 'Identifier'), def: s.getAttribute('isDefault') === 'true' }; });
      var res = kids(L, 'ResourceURL').filter(function (u) { return u.getAttribute('resourceType') === 'tile'; })
        .map(function (u) { return { format: u.getAttribute('format'), template: u.getAttribute('template') }; });
      var tms = kids(L, 'TileMatrixSetLink').map(function (l) { return kt(l, 'TileMatrixSet'); });
      return {
        name: kt(L, 'Identifier'), title: kt(L, 'Title') || kt(L, 'Identifier'),
        formats: kids(L, 'Format').map(txt), styles: styles, tms: tms, resource: res
      };
    });
    layers.forEach(function (l) {
      l.matrixSet = pickMatrixSet(l, sets);
      l.mercator = !!l.matrixSet;
    });
    return { type: 'wmts', title: kt(sid, 'Title'), kvpUrl: kvp, sets: sets, layers: layers };
  }

  /** Elige un TileMatrixSet compatible con EPSG:3857 y calcula el desfase de zoom. */
  function pickMatrixSet(layer, sets) {
    for (var i = 0; i < layer.tms.length; i++) {
      var s = sets[layer.tms[i]];
      if (!s || !s.matrices.length) continue;
      if (MERC.test(s.crs) || /GoogleMapsCompatible/i.test(s.wellKnown) || /GoogleMapsCompatible/i.test(s.id)) {
        var off = Math.round(Math.log(Z0_SCALE / s.matrices[0].scale) / Math.LN2);
        // comprobar que cada nivel es la mitad de escala que el anterior
        var ok = s.matrices.every(function (m, k) { return Math.abs(Math.log(Z0_SCALE / m.scale) / Math.LN2 - (off + k)) < 0.01; });
        if (!ok) continue;
        return { id: s.id, zoomOffset: off, matrixIds: s.matrices.map(function (m) { return m.id; }) };
      }
    }
    return null;
  }

  /** Configuración guardable de una capa a partir de las capacidades. */
  function layerConfig(caps, layer, srcUrl) {
    var id = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    if (caps.type === 'wms') {
      return {
        id: id, type: 'wms', url: cleanBase(caps.getMapUrl || srcUrl), srcUrl: srcUrl, name: layer.name,
        title: layer.title, version: caps.version, format: caps.format, visible: true, opacity: 1,
        warn: layer.mercator ? '' : 'El servicio no anuncia EPSG:3857 para esta capa; puede que no se vea.'
      };
    }
    var fmt = ['image/png', 'image/jpeg'].find(function (f) { return layer.formats.indexOf(f) >= 0; }) || layer.formats[0] || 'image/png';
    var style = (layer.styles.find(function (s) { return s.def; }) || layer.styles[0] || { id: 'default' }).id;
    var res = layer.resource.find(function (r) { return r.format === fmt; }) || layer.resource[0];
    var ms = layer.matrixSet;
    return {
      id: id, type: 'wmts', url: cleanBase(caps.kvpUrl || srcUrl), srcUrl: srcUrl, name: layer.name, title: layer.title,
      format: fmt, style: style, template: !caps.kvpUrl && res ? res.template : '',
      tms: ms ? ms.id : (layer.tms[0] || 'GoogleMapsCompatible'),
      matrixIds: ms ? ms.matrixIds : null, zoomOffset: ms ? ms.zoomOffset : 0,
      visible: true, opacity: 1,
      warn: ms ? '' : 'Ningún TileMatrixSet de esta capa es compatible con EPSG:3857 (p. ej. solo EPSG:25830); no se puede mostrar.'
    };
  }

  /** Capa añadida a mano (cuando el GetCapabilities no se puede leer). */
  function manualConfig(type, url, name, extra) {
    extra = extra || {};
    var id = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    if (type === 'wms') return {
      id: id, type: 'wms', url: cleanBase(url), srcUrl: url, name: name, title: name, version: extra.version || '1.3.0',
      format: extra.format || 'image/png', visible: true, opacity: 1, manual: true, warn: ''
    };
    var rest = /\{TileMatrix\}/i.test(url);
    return {
      id: id, type: 'wmts', url: rest ? url : cleanBase(url), srcUrl: url, name: name, title: name,
      format: extra.format || 'image/png', style: extra.style || 'default', template: rest ? url : '',
      tms: extra.tms || 'GoogleMapsCompatible', matrixIds: null, zoomOffset: 0, visible: true, opacity: 1, manual: true, warn: ''
    };
  }

  /** URL de una tesela WMTS (z, x, y de Leaflet en EPSG:3857). Devuelve null fuera de rango. */
  function wmtsTileUrl(cfg, z, x, y) {
    var idx = z - (cfg.zoomOffset || 0);
    var matrix;
    if (cfg.matrixIds) { if (idx < 0 || idx >= cfg.matrixIds.length) return null; matrix = cfg.matrixIds[idx]; }
    else matrix = String(z);
    if (cfg.template) {
      return cfg.template.replace(/\{TileMatrixSet\}/gi, cfg.tms).replace(/\{TileMatrix\}/gi, matrix)
        .replace(/\{TileRow\}/gi, y).replace(/\{TileCol\}/gi, x).replace(/\{Style\}/gi, cfg.style || 'default')
        .replace(/\{Layer\}/gi, cfg.name);
    }
    return withParams(cfg.url, {
      SERVICE: 'WMTS', REQUEST: 'GetTile', VERSION: '1.0.0', LAYER: cfg.name, STYLE: cfg.style || 'default',
      FORMAT: cfg.format, TILEMATRIXSET: cfg.tms, TILEMATRIX: matrix, TILEROW: y, TILECOL: x
    });
  }

  function detectType(text) {
    if (/<(\w+:)?Capabilities[\s>]/.test(text) && /TileMatrixSet/.test(text)) return 'wmts';
    if (/WMS_Capabilities|WMT_MS_Capabilities/.test(text)) return 'wms';
    return null;
  }

  return {
    withParams: withParams, cleanBase: cleanBase, capabilitiesUrl: capabilitiesUrl,
    parseWms: parseWms, parseWmts: parseWmts, detectType: detectType,
    layerConfig: layerConfig, manualConfig: manualConfig, wmtsTileUrl: wmtsTileUrl
  };
});
