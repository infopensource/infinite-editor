// Host-only persistent secret storage. No method or object is exposed to guests.
export function createSecretStore({ native = () => null, indexedDB = globalThis.indexedDB, crypto = globalThis.crypto } = {}) {
  let opening;
  const database = () => opening ??= new Promise((resolve, reject) => {
    if (!indexedDB || !crypto?.subtle) return reject(new Error('无法保存连接密钥：浏览器安全存储不可用'));
    const request = indexedDB.open('infinite-editor.secrets', 1);
    request.onupgradeneeded = () => { const db = request.result; db.createObjectStore('keys'); db.createObjectStore('secrets'); };
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new Error('无法打开浏览器凭据存储')); request.onblocked = () => reject(new Error('凭据存储正在被其他窗口占用'));
  });
  const run = async (store, mode, action) => {
    const db = await database(); return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode), request = action(tx.objectStore(store)); let value;
      request.onsuccess = () => { value = request.result; };
      tx.oncomplete = () => resolve(value); tx.onerror = tx.onabort = () => reject(new Error('无法保存或读取连接密钥'));
    });
  };
  const encryptionKey = async () => {
    const existing = await run('keys', 'readonly', store => store.get('device')); if (existing) return existing;
    const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    // IndexedDB add is atomic: concurrent windows use the winner's key.
    try { await run('keys', 'readwrite', store => store.add(generated, 'device')); return generated; }
    catch { const winner = await run('keys', 'readonly', store => store.get('device')); if (!winner) throw new Error('无法创建浏览器凭据密钥'); return winner; }
  };
  const account = (plugin, connection) => `${plugin}:${connection}`;
  const bound = async (connection, base) => {
    if (!base) return connection;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(base));
    return `${connection}-${[...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('').slice(0, 24)}`;
  };
  return {
    async get(plugin, connection, base) {
      connection = await bound(connection, base);
      const bridge = native()?.credentials; if (bridge) return bridge.get(plugin, connection);
      const record = await run('secrets', 'readonly', store => store.get(account(plugin, connection))); if (!record) return null;
      try { const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: new TextEncoder().encode(account(plugin, connection)) }, await encryptionKey(), record.ciphertext); return new TextDecoder().decode(plain); }
      catch { throw new Error('已保存的连接密钥无法解密，请重新配置'); }
    },
    async set(plugin, connection, value, base) {
      connection = await bound(connection, base);
      const bridge = native()?.credentials; if (bridge) return bridge.set(plugin, connection, value);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(account(plugin, connection)) }, await encryptionKey(), new TextEncoder().encode(value));
      await run('secrets', 'readwrite', store => store.put({ iv, ciphertext }, account(plugin, connection)));
    },
    async delete(plugin, connection, base) {
      connection = await bound(connection, base);
      const bridge = native()?.credentials; if (bridge) return bridge.delete(plugin, connection);
      await run('secrets', 'readwrite', store => store.delete(account(plugin, connection)));
    },
    async deletePlugin(plugin) {
      const bridge = native()?.credentials;
      if (bridge?.deletePlugin) return bridge.deletePlugin(plugin);
      if (bridge) return; // Older bridges remove known connections individually.
      const db = await database();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('secrets', 'readwrite'), request = tx.objectStore('secrets').openCursor();
        request.onsuccess = () => { const cursor = request.result; if (!cursor) return; if (String(cursor.key).startsWith(`${plugin}:`)) cursor.delete(); cursor.continue(); };
        tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(new Error('无法删除插件凭据'));
      });
    },
    async dispose() { if (opening) (await opening.catch(() => null))?.close(); },
  };
}
