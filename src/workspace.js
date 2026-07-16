import { SamGovClient } from './samgov.js';

/**
 * A SAM.gov "workspace" for the agent: the user activates it once with their
 * personal API key, sets the default filters that describe the contracts they
 * care about (NAICS, set-asides, agencies), and saves named searches. The agent
 * then searches *their* workspace on demand.
 *
 * Activation is what "logging in and turning the agent on" maps to for SAM.gov:
 * the API key comes from the user's signed-in account and can be deactivated at
 * any time, which immediately cuts the agent off.
 */
export class SamGovAgent {
  /**
   * @param {Object} [opts]
   * @param {Record<string, any>} [opts.defaults] Default query filters applied to every search.
   * @param {Record<string, any>} [opts.savedSearches] Named search presets.
   * @param {typeof fetch} [opts.fetch] Injectable transport for tests.
   * @param {string} [opts.baseUrl]
   */
  constructor(opts = {}) {
    this._defaults = opts.defaults ?? {};
    this._saved = new Map(Object.entries(opts.savedSearches ?? {}));
    this._fetch = opts.fetch;
    this._baseUrl = opts.baseUrl;
    /** @type {SamGovClient | null} */
    this._client = null;
    this._activatedAt = null;
  }

  /**
   * Activate the agent with the API key from the user's signed-in SAM.gov account.
   * @param {string} apiKey
   */
  activate(apiKey) {
    this._client = new SamGovClient({ apiKey, baseUrl: this._baseUrl, fetch: this._fetch });
    this._activatedAt = Date.now();
    return this;
  }

  /** Turn the agent off; it can no longer touch the account. */
  deactivate() {
    this._client = null;
    this._activatedAt = null;
  }

  isActive() {
    return this._client != null;
  }

  /** Set/replace the default filters applied to every search. */
  setDefaults(defaults) {
    this._defaults = { ...defaults };
    return this;
  }

  /** Save a named search preset. */
  saveSearch(name, query) {
    this._saved.set(name, query);
    return this;
  }

  /** List saved search names. */
  savedSearches() {
    return [...this._saved.keys()];
  }

  /**
   * Search the workspace: workspace defaults merged with the given overrides.
   * @param {Parameters<SamGovClient['searchOpportunities']>[0]} [overrides]
   */
  async search(overrides = {}) {
    return this._client.searchOpportunities({ ...this._defaults, ...overrides });
  }

  /**
   * Run a saved search by name (with optional per-run overrides).
   * @param {string} name
   * @param {Record<string, any>} [overrides]
   */
  async runSavedSearch(name, overrides = {}) {
    if (!this.isActive()) throw new Error('Agent is not activated. Call activate(apiKey) first.');
    const preset = this._saved.get(name);
    if (!preset) throw new Error(`No saved search named "${name}".`);
    return this._client.searchOpportunities({ ...this._defaults, ...preset, ...overrides });
  }

  /** Direct access to the underlying client (throws if not activated). */
  get client() {
    if (!this._client) throw new Error('Agent is not activated. Call activate(apiKey) first.');
    return this._client;
  }
}
