// Persistance minimale dans /data (seul volume inscriptible du conteneur) :
// consigne de chaque zone et réglages de chaque vanne, pour survivre à un redémarrage.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export class Store {
  constructor(path = null, data = {}) {
    this.path = path;
    this.data = { zones: {}, valves: {}, ...data };
    this.timer = null;
  }

  static async load(path, log = console) {
    try {
      const raw = await readFile(path, 'utf8');
      return new Store(path, JSON.parse(raw));
    } catch (err) {
      if (err.code !== 'ENOENT') log.warn?.(`État illisible (${err.message}), on repart de zéro.`);
      return new Store(path);
    }
  }

  getZone(id) {
    return this.data.zones[id];
  }

  setZone(id, patch) {
    this.data.zones[id] = { ...this.data.zones[id], ...patch };
    this.scheduleSave();
  }

  getValve(name) {
    return this.data.valves[name];
  }

  setValve(name, patch) {
    this.data.valves[name] = { ...this.data.valves[name], ...patch };
    this.scheduleSave();
  }

  scheduleSave() {
    if (!this.path) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush().catch(() => {}), 2000);
    this.timer.unref?.();
  }

  async flush() {
    if (!this.path) return;
    clearTimeout(this.timer);
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2));
    await rename(tmp, this.path);
  }
}
