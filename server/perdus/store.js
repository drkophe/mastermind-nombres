'use strict';

const fs = require('fs');
const path = require('path');

const HISTORY_MAX = 4000;

/** Mois de facturation Google (minuit, heure du Pacifique). */
function billingMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}`;
}

/** Historique des lieux et compteur mensuel, dans un petit fichier JSON (file = null : mémoire seule). */
class Store {
  constructor({ file = null, monthlyLimit = 4500, now = () => new Date() } = {}) {
    Object.assign(this, { file, monthlyLimit, now });
    this.data = { history: [], month: billingMonth(now()), used: 0 };
    this.saving = false;
    this.dirty = false;
    if (!file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(saved.history)) this.data.history = saved.history;
      if (typeof saved.month === 'string' && Number.isFinite(saved.used)) Object.assign(this.data, { month: saved.month, used: saved.used });
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('[perdus] Sauvegarde illisible, on repart de zéro :', err.message);
    }
  }

  list() { return this.data.history; }

  add(entry) {
    this.data.history.push(entry);
    if (this.data.history.length > HISTORY_MAX) this.data.history.shift();
    this.save();
  }

  remaining() {
    const month = billingMonth(this.now());
    if (month !== this.data.month) Object.assign(this.data, { month, used: 0 });
    return Math.max(0, this.monthlyLimit - this.data.used);
  }

  /** Réserve n chargements ; false (et rien de compté) s'il n'en reste pas assez. */
  spend(n) {
    if (this.remaining() < n) return false;
    this.data.used += n;
    this.save();
    return true;
  }

  async save() {
    if (!this.file) return;
    this.dirty = true;
    if (this.saving) return;
    this.saving = true;
    try {
      while (this.dirty) {
        this.dirty = false;
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
        await fs.promises.writeFile(`${this.file}.tmp`, JSON.stringify(this.data));
        await fs.promises.rename(`${this.file}.tmp`, this.file);
      }
    } catch (err) {
      console.error('[perdus] Sauvegarde impossible :', err.message);
    } finally {
      this.saving = false;
    }
  }
}

module.exports = { Store, billingMonth };
