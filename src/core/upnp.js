'use strict';
const { request } = require('./http');
const xml = require('./xml');
const { fail, localize, msg } = require('./i18n');

class UpnpError extends Error {
  constructor(code, description, action) {
    super();
    localize(this, code ? '{0} 失敗：{1}（代碼 {2}）' : '{0} 失敗：{1}', action, description || msg('UPnP 錯誤'), code);
    this.name = 'UpnpError';
    this.upnpCode = code;
  }
}

/** 呼叫 UPnP 動作。args 依服務定義的順序列出；回傳 { 輸出引數： 字串 }。 */
async function soap(service, action, args = {}, { timeout = 5000 } = {}) {
  const params = Object.entries(args).map(([k, v]) => {
    const value = typeof v === 'boolean' ? (v ? '1' : '0') : v;
    return `<${k}>${xml.escape(value)}</${k}>`;
  }).join('');
  const body = '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
    + `<s:Body><u:${action} xmlns:u="${service.type}">${params}</u:${action}></s:Body></s:Envelope>`;
  const res = await request(service.controlURL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${service.type}#${action}"` },
    body,
    timeout,
  });
  const doc = xml.parse(res.body);
  const fault = xml.find(doc, 'Fault');
  if (fault || res.status !== 200) {
    const err = xml.find(doc, 'UPnPError');
    throw new UpnpError(Number(xml.childText(err, 'errorCode')) || res.status, xml.childText(err, 'errorDescription'), action);
  }
  const out = {};
  for (const arg of xml.find(doc, `${action}Response`)?.children ?? []) out[arg.name] = arg.text;
  return out;
}

/** 下載並解析裝置描述檔。子裝置的服務會一併攤平。 */
async function fetchDescription(location, { timeout = 5000 } = {}) {
  const res = await request(location, { timeout, maxBytes: 2 * 1024 * 1024 });
  if (res.status !== 200) throw fail('裝置描述檔回應 HTTP {0}', res.status);
  const doc = xml.parse(res.body);
  const device = xml.find(doc, 'device');
  if (!device) throw fail('不是有效的 UPnP 裝置描述檔');
  const base = xml.childText(xml.find(doc, 'root'), 'URLBase') || location;
  const abs = (u) => { try { return u ? new URL(u, base).href : ''; } catch { return ''; } };
  const services = {};
  for (const s of xml.findAll(device, 'service')) {
    const type = xml.childText(s, 'serviceType');
    const m = /^urn:([^:]+):service:([^:]+):(\d+)$/.exec(type);
    const controlURL = abs(xml.childText(s, 'controlURL'));
    if (!m || !controlURL) continue;
    const entry = {
      type, domain: m[1], name: m[2], version: Number(m[3]), controlURL,
      eventSubURL: abs(xml.childText(s, 'eventSubURL')),
    };
    const key = `${entry.domain}/${entry.name}`;
    if (!services[key] || services[key].version < entry.version) services[key] = entry;
  }
  return {
    location,
    host: new URL(location).hostname,
    localAddress: res.localAddress,
    udn: xml.childText(device, 'UDN').replace(/^uuid:/i, ''),
    deviceType: xml.childText(device, 'deviceType'),
    friendlyName: xml.childText(device, 'friendlyName'),
    manufacturer: xml.childText(device, 'manufacturer'),
    modelName: xml.childText(device, 'modelName'),
    iconUrl: abs(xml.childText(xml.find(device, 'icon'), 'url')),
    services,
  };
}

const OH = 'av-openhome-org';
const isRenderer = (d) => Boolean(d.services[`${OH}/Product`]);
const isMediaServer = (d) => Boolean(d.services['schemas-upnp-org/ContentDirectory']);
/** LINN 的 UDN 以 4c494e4e(ASCII "LINN")開頭。 */
const isLinn = (d) => /\blinn\b/i.test(d.manufacturer) || /^4c494e4e/i.test(d.udn);

module.exports = { soap, fetchDescription, UpnpError, OH, isRenderer, isMediaServer, isLinn };
