#!/usr/bin/env node
import { SamGovClient, NOTICE_TYPES, SET_ASIDES } from './samgov.js';

/**
 * Search SAM.gov contract opportunities from the terminal.
 *
 *   SAM_GOV_API_KEY=xxxx node src/samgov-cli.js --title "cloud" --naics 541519 \
 *     --notice solicitation --set-aside totalSmallBusiness --from 06/01/2026 --to 06/30/2026 --limit 10
 *
 * Get your API key from your signed-in SAM.gov account: Account Details -> API Key.
 */
const args = parseArgs(process.argv.slice(2));

if (args.help || args.h) {
  printHelp();
  process.exit(0);
}

const apiKey = process.env.SAM_GOV_API_KEY || args['api-key'];
if (!apiKey) {
  console.error('Missing API key. Set SAM_GOV_API_KEY or pass --api-key. (SAM.gov Account Details -> API Key)');
  process.exit(2);
}

const client = new SamGovClient({ apiKey });

try {
  const result = await client.searchOpportunities({
    title: args.title,
    postedFrom: args.from,
    postedTo: args.to,
    noticeType: args.notice ? String(args.notice).split(',') : undefined,
    naics: args.naics,
    classificationCode: args.psc,
    setAside: args['set-aside'],
    state: args.state,
    zip: args.zip,
    department: args.department,
    solicitationNumber: args.solnum,
    status: args.status,
    limit: args.limit ? Number(args.limit) : 25,
    offset: args.offset ? Number(args.offset) : 0,
  });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\n${result.totalRecords} total match(es). Showing ${result.opportunities.length}:\n`);
    for (const o of result.opportunities) {
      console.log(`• ${o.title}`);
      console.log(`  ${o.type}  |  sol# ${o.solicitationNumber || '—'}  |  NAICS ${o.naicsCode || '—'}`);
      console.log(`  Agency: ${o.agency || '—'}`);
      console.log(`  Posted: ${o.postedDate || '—'}   Response due: ${o.responseDeadline || '—'}`);
      if (o.setAside) console.log(`  Set-aside: ${o.setAside}`);
      if (o.uiLink) console.log(`  ${o.uiLink}`);
      console.log('');
    }
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  if (err.status) console.error(`HTTP ${err.status}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        out[key] = true;
      } else {
        out[key] = next;
        i++;
      }
    } else if (a.startsWith('-')) {
      out[a.slice(1)] = true;
    }
  }
  return out;
}

function printHelp() {
  console.log(`Search SAM.gov contract opportunities.

Usage:
  SAM_GOV_API_KEY=xxxx node src/samgov-cli.js [options]

Options:
  --title <kw>        Keyword(s) in the title
  --from <MM/dd/yyyy> Posted-from date (default: 30 days ago)
  --to <MM/dd/yyyy>   Posted-to date (default: today; range <= 1 year)
  --notice <types>    Comma-separated notice types (${Object.keys(NOTICE_TYPES).join(', ')})
  --naics <code>      NAICS code(s), comma-separated
  --psc <code>        Product/Service (classification) code(s)
  --set-aside <key>   Set-aside (${Object.keys(SET_ASIDES).join(', ')})
  --state <XX>        Place-of-performance state
  --zip <zip>         Place-of-performance ZIP
  --department <name> Department / independent agency
  --solnum <num>      Solicitation number
  --status <status>   active | inactive | archived | cancelled
  --limit <n>         Page size (default 25, max 1000)
  --offset <n>        Page offset
  --json              Print raw JSON
  --api-key <key>     API key (else uses SAM_GOV_API_KEY)
  -h, --help          This help
`);
}
