/**
 * Client for the official SAM.gov "Get Opportunities" public API (v2).
 *
 * This is the supported way to let an agent search federal contract opportunities
 * on a user's behalf: the user gets a personal API key from their signed-in
 * SAM.gov account (Account Details -> API Key) and hands it to the agent. The key
 * *is* the account authorization — no browser session scraping, no stored password.
 *
 * Docs: https://open.gsa.gov/api/get-opportunities-public-api/
 */

const DEFAULT_BASE = 'https://api.sam.gov/opportunities/v2/search';

/**
 * Notice ("procurement") types, passed as `ptype` (comma-separated codes).
 * @type {Record<string, string>}
 */
export const NOTICE_TYPES = {
  solicitation: 'o',
  presolicitation: 'p',
  combined: 'k', // Combined Synopsis/Solicitation
  sourcesSought: 'r',
  specialNotice: 's',
  award: 'a',
  justification: 'u', // Justification & Approval (J&A)
  intentToBundle: 'i',
  saleOfSurplus: 'g',
};

/**
 * Common set-aside codes, passed as `typeOfSetAside`.
 * @type {Record<string, string>}
 */
export const SET_ASIDES = {
  totalSmallBusiness: 'SBA',
  partialSmallBusiness: 'SBP',
  eightA: '8A',
  eightASole: '8AN',
  hubzone: 'HZC',
  hubzoneSole: 'HZS',
  sdvosb: 'SDVOSBC',
  sdvosbSole: 'SDVOSBS',
  wosb: 'WOSB',
  wosbSole: 'WOSBSS',
  edwosb: 'EDWOSB',
  edwosbSole: 'EDWOSBSS',
};

export class SamGovError extends Error {
  /** @param {string} message @param {number} [status] @param {any} [body] */
  constructor(message, status, body) {
    super(message);
    this.name = 'SamGovError';
    this.status = status;
    this.body = body;
  }
}

export class SamGovClient {
  /**
   * @param {Object} opts
   * @param {string} opts.apiKey        Personal SAM.gov API key.
   * @param {string} [opts.baseUrl]     Override endpoint (e.g. the alpha env).
   * @param {typeof fetch} [opts.fetch] Injectable transport for tests.
   */
  constructor({ apiKey, baseUrl, fetch: fetchImpl } = {}) {
    if (!apiKey) throw new SamGovError('A SAM.gov API key is required to activate the agent.');
    this._apiKey = apiKey;
    this._baseUrl = baseUrl ?? DEFAULT_BASE;
    this._fetch = fetchImpl ?? globalThis.fetch;
    if (typeof this._fetch !== 'function') {
      throw new SamGovError('global fetch is unavailable; pass opts.fetch (Node >= 18 has fetch)');
    }
  }

  /**
   * Search contract opportunities.
   *
   * @param {Object} [q]
   * @param {string} [q.title]        Keyword(s) matched against the title.
   * @param {string} [q.postedFrom]   MM/dd/yyyy. Defaults to 30 days ago.
   * @param {string} [q.postedTo]     MM/dd/yyyy. Defaults to today. Range <= 1 year.
   * @param {string|string[]} [q.noticeType]  Friendly key(s) from NOTICE_TYPES, or raw ptype code(s).
   * @param {string|string[]} [q.naics]       NAICS code(s) -> ncode.
   * @param {string|string[]} [q.classificationCode] PSC code(s) -> ccode.
   * @param {string} [q.setAside]     Friendly key from SET_ASIDES, or raw code -> typeOfSetAside.
   * @param {string} [q.state]        Place-of-performance state, e.g. "VA".
   * @param {string} [q.zip]          Place-of-performance ZIP.
   * @param {string} [q.department]   deptname (department / independent agency).
   * @param {string} [q.subtier]      subtier organization.
   * @param {string} [q.organizationCode]
   * @param {string} [q.solicitationNumber] -> solnum.
   * @param {string} [q.noticeId]     -> noticeid.
   * @param {'active'|'inactive'|'archived'|'cancelled'|'deleted'} [q.status]
   * @param {number} [q.limit]        Page size (1-1000). Default 25.
   * @param {number} [q.offset]       Page offset. Default 0.
   * @param {Record<string,string|number>} [q.extra] Any additional raw params.
   * @returns {Promise<{ totalRecords: number, limit: number, offset: number, opportunities: NormalizedOpportunity[], raw: any }>}
   */
  async searchOpportunities(q = {}) {
    const { postedFrom, postedTo } = resolveDateRange(q.postedFrom, q.postedTo);

    const params = new URLSearchParams();
    params.set('api_key', this._apiKey);
    params.set('postedFrom', postedFrom);
    params.set('postedTo', postedTo);
    params.set('limit', String(clampLimit(q.limit)));
    params.set('offset', String(q.offset ?? 0));

    if (q.title) params.set('title', q.title);
    const ptype = mapNoticeTypes(q.noticeType);
    if (ptype) params.set('ptype', ptype);
    if (q.naics) params.set('ncode', joinCsv(q.naics));
    if (q.classificationCode) params.set('ccode', joinCsv(q.classificationCode));
    if (q.setAside) params.set('typeOfSetAside', SET_ASIDES[q.setAside] ?? q.setAside);
    if (q.state) params.set('state', q.state);
    if (q.zip) params.set('zip', q.zip);
    if (q.department) params.set('deptname', q.department);
    if (q.subtier) params.set('subtier', q.subtier);
    if (q.organizationCode) params.set('organizationCode', q.organizationCode);
    if (q.solicitationNumber) params.set('solnum', q.solicitationNumber);
    if (q.noticeId) params.set('noticeid', q.noticeId);
    if (q.status) params.set('status', q.status);
    for (const [k, v] of Object.entries(q.extra ?? {})) params.set(k, String(v));

    const url = `${this._baseUrl}?${params.toString()}`;
    const res = await this._fetch(url, { headers: { accept: 'application/json' } });

    if (res.status === 429) {
      throw new SamGovError('SAM.gov rate limit reached for this API key. Try again later.', 429);
    }
    if (!res.ok) {
      const body = await safeBody(res);
      const hint =
        res.status === 401 || res.status === 403
          ? ' (check the API key is valid and activated on your SAM.gov account)'
          : '';
      throw new SamGovError(`SAM.gov search failed: ${res.status} ${res.statusText}${hint}`, res.status, body);
    }

    const data = await res.json();
    return {
      totalRecords: data.totalRecords ?? 0,
      limit: data.limit ?? clampLimit(q.limit),
      offset: data.offset ?? (q.offset ?? 0),
      opportunities: (data.opportunitiesData ?? []).map(normalizeOpportunity),
      raw: data,
    };
  }

  /**
   * Iterate every opportunity matching a query, paging until exhausted.
   * @param {Parameters<SamGovClient['searchOpportunities']>[0]} [q]
   * @param {number} [maxRecords] safety cap (default 500).
   * @returns {AsyncGenerator<NormalizedOpportunity>}
   */
  async *iterateOpportunities(q = {}, maxRecords = 500) {
    const pageSize = clampLimit(q.limit ?? 100);
    let offset = q.offset ?? 0;
    let yielded = 0;
    for (;;) {
      const page = await this.searchOpportunities({ ...q, limit: pageSize, offset });
      for (const opp of page.opportunities) {
        yield opp;
        if (++yielded >= maxRecords) return;
      }
      offset += pageSize;
      if (offset >= page.totalRecords || page.opportunities.length === 0) return;
    }
  }

  /**
   * Fetch the full text description for an opportunity (the `descriptionLink`).
   * The description URL also requires the api_key.
   * @param {string} descriptionUrl
   * @returns {Promise<string>}
   */
  async fetchDescription(descriptionUrl) {
    if (!descriptionUrl) return '';
    const u = new URL(descriptionUrl);
    if (!u.searchParams.has('api_key')) u.searchParams.set('api_key', this._apiKey);
    const res = await this._fetch(u.toString(), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new SamGovError(`Failed to fetch description: ${res.status}`, res.status);
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      const j = await res.json();
      return j.description ?? JSON.stringify(j);
    }
    return res.text();
  }
}

/**
 * @typedef {Object} NormalizedOpportunity
 * @property {string} noticeId
 * @property {string} title
 * @property {string} solicitationNumber
 * @property {string} type
 * @property {string} postedDate
 * @property {string} responseDeadline
 * @property {string} naicsCode
 * @property {string} classificationCode
 * @property {string} setAside
 * @property {string} agency
 * @property {boolean} active
 * @property {Array<{name?:string,email?:string,phone?:string,type?:string}>} pointOfContact
 * @property {string} descriptionLink
 * @property {string} uiLink
 */

/** @param {any} o @returns {NormalizedOpportunity} */
function normalizeOpportunity(o) {
  return {
    noticeId: o.noticeId ?? '',
    title: o.title ?? '',
    solicitationNumber: o.solicitationNumber ?? '',
    type: o.type ?? o.baseType ?? '',
    postedDate: o.postedDate ?? '',
    responseDeadline: o.responseDeadLine ?? '',
    naicsCode: o.naicsCode ?? (Array.isArray(o.naicsCodes) ? o.naicsCodes.join(',') : ''),
    classificationCode: o.classificationCode ?? '',
    setAside: o.typeOfSetAsideDescription ?? o.typeOfSetAside ?? '',
    agency: o.fullParentPathName ?? o.organizationName ?? '',
    active: String(o.active).toLowerCase() === 'yes' || o.active === true,
    pointOfContact: Array.isArray(o.pointOfContact) ? o.pointOfContact : [],
    descriptionLink: typeof o.description === 'string' ? o.description : '',
    uiLink: o.uiLink ?? '',
  };
}

/**
 * @param {string} [from] @param {string} [to]
 * @returns {{ postedFrom: string, postedTo: string }}
 */
function resolveDateRange(from, to) {
  const today = new Date();
  const postedTo = to ?? formatDate(today);
  const postedFrom = from ?? formatDate(new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000));
  assertRangeWithinAYear(postedFrom, postedTo);
  return { postedFrom, postedTo };
}

/** @param {Date} d -> MM/dd/yyyy */
function formatDate(d) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}/${dd}/${d.getFullYear()}`;
}

/** @param {string} from @param {string} to */
function assertRangeWithinAYear(from, to) {
  const f = parseMdY(from);
  const t = parseMdY(to);
  if (!f || !t) throw new SamGovError(`Dates must be MM/dd/yyyy; got "${from}".."${to}"`);
  if (t < f) throw new SamGovError('postedTo is earlier than postedFrom');
  const oneYear = 366 * 24 * 60 * 60 * 1000;
  if (t - f > oneYear) throw new SamGovError('SAM.gov requires the date range to be 1 year or less.');
}

/** @param {string} s MM/dd/yyyy @returns {number|null} epoch ms */
function parseMdY(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s ?? '');
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** @param {number} [n] */
function clampLimit(n) {
  const v = Number(n ?? 25);
  if (!Number.isFinite(v)) return 25;
  return Math.min(1000, Math.max(1, Math.trunc(v)));
}

/** @param {string|string[]} v */
function joinCsv(v) {
  return Array.isArray(v) ? v.join(',') : String(v);
}

/** @param {string|string[]} [types] */
function mapNoticeTypes(types) {
  if (!types) return '';
  const arr = Array.isArray(types) ? types : [types];
  return arr.map((t) => NOTICE_TYPES[t] ?? t).join(',');
}

/** @param {Response} res */
async function safeBody(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
