import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SamGovClient, SamGovError, NOTICE_TYPES } from '../src/samgov.js';
import { SamGovAgent } from '../src/workspace.js';

/** Build a fake fetch that records the URL and returns a canned opportunities page. */
function fakeApi(page = {}) {
  const calls = [];
  const body = {
    totalRecords: page.totalRecords ?? 1,
    limit: page.limit ?? 25,
    offset: page.offset ?? 0,
    opportunitiesData: page.opportunitiesData ?? [
      {
        noticeId: 'abc123',
        title: 'Cloud Migration Services',
        solicitationNumber: 'SOL-001',
        type: 'Solicitation',
        postedDate: '2026-06-10',
        responseDeadLine: '2026-07-10T17:00:00-04:00',
        naicsCode: '541519',
        classificationCode: 'D307',
        typeOfSetAsideDescription: 'Total Small Business Set-Aside',
        fullParentPathName: 'GENERAL SERVICES ADMINISTRATION',
        active: 'Yes',
        pointOfContact: [{ email: 'co@gsa.gov', type: 'primary' }],
        description: 'https://api.sam.gov/opportunities/v1/noticedesc?noticeid=abc123',
        uiLink: 'https://sam.gov/opp/abc123/view',
      },
    ],
  };
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
}

test('requires an API key to activate', () => {
  assert.throws(() => new SamGovClient({}), SamGovError);
});

test('builds a correct opportunities query and normalizes results', async () => {
  const { fetchImpl, calls } = fakeApi();
  const client = new SamGovClient({ apiKey: 'KEY123', fetch: fetchImpl });

  const res = await client.searchOpportunities({
    title: 'cloud',
    naics: '541519',
    noticeType: 'solicitation',
    setAside: 'totalSmallBusiness',
    state: 'VA',
    postedFrom: '06/01/2026',
    postedTo: '06/30/2026',
    limit: 10,
  });

  const url = new URL(calls[0]);
  assert.equal(url.origin + url.pathname, 'https://api.sam.gov/opportunities/v2/search');
  assert.equal(url.searchParams.get('api_key'), 'KEY123');
  assert.equal(url.searchParams.get('title'), 'cloud');
  assert.equal(url.searchParams.get('ncode'), '541519');
  assert.equal(url.searchParams.get('ptype'), NOTICE_TYPES.solicitation); // 'o'
  assert.equal(url.searchParams.get('typeOfSetAside'), 'SBA');
  assert.equal(url.searchParams.get('state'), 'VA');
  assert.equal(url.searchParams.get('postedFrom'), '06/01/2026');
  assert.equal(url.searchParams.get('limit'), '10');

  assert.equal(res.totalRecords, 1);
  const [opp] = res.opportunities;
  assert.equal(opp.title, 'Cloud Migration Services');
  assert.equal(opp.naicsCode, '541519');
  assert.equal(opp.setAside, 'Total Small Business Set-Aside');
  assert.equal(opp.agency, 'GENERAL SERVICES ADMINISTRATION');
  assert.equal(opp.active, true);
  assert.equal(opp.uiLink, 'https://sam.gov/opp/abc123/view');
});

test('defaults the date range to the last 30 days when omitted', async () => {
  const { fetchImpl, calls } = fakeApi();
  const client = new SamGovClient({ apiKey: 'K', fetch: fetchImpl });
  await client.searchOpportunities({ title: 'x' });
  const url = new URL(calls[0]);
  assert.match(url.searchParams.get('postedFrom'), /^\d{2}\/\d{2}\/\d{4}$/);
  assert.match(url.searchParams.get('postedTo'), /^\d{2}\/\d{2}\/\d{4}$/);
});

test('rejects a date range longer than a year', async () => {
  const client = new SamGovClient({ apiKey: 'K', fetch: fakeApi().fetchImpl });
  await assert.rejects(
    () => client.searchOpportunities({ postedFrom: '01/01/2024', postedTo: '06/01/2026' }),
    /1 year or less/,
  );
});

test('maps rate limiting to a clear error', async () => {
  const client = new SamGovClient({
    apiKey: 'K',
    fetch: async () => new Response('rate limited', { status: 429 }),
  });
  await assert.rejects(() => client.searchOpportunities({ title: 'x' }), /rate limit/i);
});

test('surfaces auth failures with a hint about the key', async () => {
  const client = new SamGovClient({
    apiKey: 'BAD',
    fetch: async () => new Response('forbidden', { status: 403 }),
  });
  await assert.rejects(() => client.searchOpportunities({ title: 'x' }), /check the API key/);
});

test('iterateOpportunities pages until exhausted', async () => {
  let call = 0;
  const client = new SamGovClient({
    apiKey: 'K',
    fetch: async () => {
      call++;
      const data =
        call === 1
          ? { totalRecords: 3, opportunitiesData: [{ noticeId: '1' }, { noticeId: '2' }] }
          : { totalRecords: 3, opportunitiesData: [{ noticeId: '3' }] };
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const ids = [];
  for await (const o of client.iterateOpportunities({ title: 'x', limit: 2 })) ids.push(o.noticeId);
  assert.deepEqual(ids, ['1', '2', '3']);
});

test('agent: activate, search workspace defaults, and deactivate', async () => {
  const { fetchImpl, calls } = fakeApi();
  const agent = new SamGovAgent({
    fetch: fetchImpl,
    defaults: { naics: '541512', setAside: 'totalSmallBusiness' },
    savedSearches: { cloud: { title: 'cloud', noticeType: 'solicitation' } },
  });

  assert.equal(agent.isActive(), false);
  agent.activate('MYKEY');
  assert.equal(agent.isActive(), true);

  await agent.runSavedSearch('cloud');
  const url = new URL(calls[0]);
  assert.equal(url.searchParams.get('ncode'), '541512'); // from defaults
  assert.equal(url.searchParams.get('title'), 'cloud'); // from saved search
  assert.equal(url.searchParams.get('typeOfSetAside'), 'SBA');

  agent.deactivate();
  assert.equal(agent.isActive(), false);
  await assert.rejects(() => agent.runSavedSearch('cloud'), /not activated/);
});

test('agent: unknown saved search errors clearly', async () => {
  const agent = new SamGovAgent({ fetch: fakeApi().fetchImpl });
  agent.activate('K');
  await assert.rejects(() => agent.runSavedSearch('nope'), /No saved search/);
});
