'use strict';
// API keys for the API providers, encrypted with the OS keychain (Electron safeStorage).
// Where no keychain is available (plain-Node tests, some Linux desktops) keys live in memory only.
// Keys never cross to the renderer: it only ever sees "key set: …last4".
const path = require('path');
const { readJson, writeJsonAtomic } = require('../util');
const P = require('./providers');

module.exports = function accounts(core) {
  const file = path.join(core.dataDir, 'agents', 'accounts.json');
  let secretsReady = null; // resolved on first use: the keychain check can be asynchronous
  const keychain = () => (secretsReady || (secretsReady = (async () => {
    const s = core.hooks.secrets;
    try { return s && (await s.available()) ? s : null; } catch { return null; }
  })()));
  const memory = {}; // provider -> plaintext key (session only)
  let data = null; // { [provider]: { enc?, last4?, model?, baseURL? } }
  let cliCache = null; let cliAt = 0;

  async function load() { if (!data) data = (await readJson(file, {})) || {}; return data; }
  async function save() { await writeJsonAtomic(file, data); }

  async function key(provider) {
    await load();
    if (memory[provider]) return memory[provider];
    const e = data[provider] && data[provider].enc;
    const secrets = await keychain();
    if (!e || !secrets) return null;
    try { return await secrets.decrypt(e); } catch { return null; }
  }
  async function config(provider) {
    await load();
    const d = data[provider] || {};
    return { key: await key(provider), model: d.model || '', baseURL: d.baseURL || '' };
  }

  async function status(refresh = false) {
    await load();
    if (refresh || !cliCache || Date.now() - cliAt > 60000) {
      cliCache = Object.fromEntries(await Promise.all(Object.keys(P.CLI).map(async (id) => [id, await P.cliStatus(id)])));
      cliAt = Date.now();
    }
    const secrets = await keychain();
    const out = [];
    for (const [id, c] of Object.entries(P.CLI)) out.push({ id, kind: 'cli', label: c.label, account: c.account, loginHint: c.loginHint, ...cliCache[id] });
    for (const [id, a] of Object.entries(P.API)) {
      const d = data[id] || {};
      const has = !!(memory[id] || (d.enc && secrets));
      out.push({
        id, kind: 'api', label: a.label, account: a.account, defaultModel: a.defaultModel, model: d.model || '', baseURL: d.baseURL || '',
        available: has || (id === 'openai' && !!d.baseURL), detail: has ? `key set ••••${d.last4 || ''}${memory[id] && !d.enc ? ' (this session only)' : ''}` : d.baseURL ? `endpoint ${d.baseURL}` : 'no key'
      });
    }
    return { providers: out, keychain: !!secrets };
  }

  async function setKey(provider, apiKey, extra = {}) {
    if (!P.isApi(provider)) throw new Error('Keys are only for API providers');
    await load();
    const d = data[provider] || (data[provider] = {});
    if (typeof extra.model === 'string') d.model = extra.model.trim();
    if (typeof extra.baseURL === 'string') {
      const u = extra.baseURL.trim();
      if (u && !/^https?:\/\//i.test(u)) throw new Error('Base URL must start with http:// or https://');
      d.baseURL = u;
    }
    if (typeof apiKey === 'string' && apiKey.trim()) {
      const k = apiKey.trim();
      d.last4 = k.slice(-4);
      const secrets = await keychain();
      if (secrets) { d.enc = await secrets.encrypt(k); delete memory[provider]; } else { memory[provider] = k; delete d.enc; }
    }
    await save();
    return status();
  }
  async function clearKey(provider) {
    await load();
    delete memory[provider];
    if (data[provider]) { delete data[provider].enc; delete data[provider].last4; }
    await save();
    return status();
  }

  return { key, config, status, setKey, clearKey };
};
