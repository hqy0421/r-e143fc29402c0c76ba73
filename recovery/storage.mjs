const prefix = 'tlp:';
const collectionLimit = 24;
const holderWindow = 90_000;

function decode(storage, key, fallback) {
  try {
    const value = storage.getItem(prefix + key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function encode(storage, key, value) {
  try {
    storage.setItem(prefix + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export class ReaderStore {
  #session;
  #local;
  constructor(session = sessionStorage, local = localStorage) {
    this.#session = session;
    this.#local = local;
  }

  readSession(key, fallback = null) {
    return decode(this.#session, key, fallback);
  }

  saveSession(key, value) {
    return encode(this.#session, key, value);
  }

  readLocal(key, fallback = null) {
    return decode(this.#local, key, fallback);
  }

  saveLocal(key, value) {
    return encode(this.#local, key, value);
  }

  readerId() {
    const existing = this.readSession('reader', null);
    if (typeof existing === 'string' && existing) return existing;
    return this.newReaderId();
  }

  newReaderId() {
    const id = crypto.randomUUID();
    this.saveSession('reader', id);
    return id;
  }

  // A reader page keeps one identity for its tab session. A duplicated tab
  // copies that sessionStorage; if a live holder already owns the same identity,
  // the copy is issued a fresh one so each reader shelf stays apart. Reloads and
  // history restores re-enter the same reader and keep the identity.
  claimReader(instance, navigation = 'navigate') {
    const assigned = this.readerId();
    const reentry = navigation === 'reload' || navigation === 'back_forward';
    const holders = this.#liveHolders();
    const busy = Object.entries(holders).some(([key, held]) => key !== instance
      && held.reader === assigned);
    const id = busy && !reentry ? this.newReaderId() : assigned;
    this.#saveHolders({ ...holders, [instance]: { reader: id, at: Date.now() } });
    return id;
  }

  holdReader(reader, instance) {
    this.#saveHolders({ ...this.#liveHolders(), [instance]: { reader, at: Date.now() } });
  }

  releaseReader(instance) {
    const holders = this.readLocal('holders', {});
    if (!holders || !holders[instance]) return;
    const next = { ...holders };
    delete next[instance];
    this.saveLocal('holders', next);
  }

  #liveHolders(now = Date.now()) {
    const holders = this.readLocal('holders', {});
    const table = {};
    for (const [key, value] of Object.entries(holders ?? {})) {
      if (value && typeof value.reader === 'string' && now - value.at < holderWindow) table[key] = value;
    }
    return table;
  }

  #saveHolders(holders) {
    this.saveLocal('holders', holders);
  }

  commit(record) {
    const prior = this.records().filter(item => item.id !== record.id);
    return this.saveLocal('records', [...prior, record].slice(-collectionLimit));
  }

  records() {
    const items = this.readLocal('records', []);
    return Array.isArray(items)
      ? items.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string')
      : [];
  }

  shelf(reader) {
    if (!reader) return this.records();
    return this.records().filter(item => item.source?.reader === reader);
  }

  latest(reader = null) {
    return this.shelf(reader).at(-1) ?? null;
  }

  get(id) {
    return this.records().find(item => item.id === id) ?? null;
  }
}
