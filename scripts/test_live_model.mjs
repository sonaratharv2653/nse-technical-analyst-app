// Live end-to-end test against the local dev proxy: node scripts/test_live_model.mjs [SYMBOL]
import fs from 'fs';
import { gatherData } from '../app/lib/engine.js';
import { buildModel } from '../app/lib/analysis.js';
import { buildReport } from '../app/lib/report.js';
import { SYMBOLS } from '../app/data/symbols.js';

const symbol = (process.argv[2] || 'DIACABS').toUpperCase();
const a = SYMBOLS[symbol];
const meta = a ? { name: a[0], series: a[1], industry: a[2], sector: a[3], sectorSource: a[4], size: a[5], query: symbol }
  : { name: symbol, series: 'EQ', industry: '', sector: '', sectorSource: '', size: '', query: symbol };
const t0 = Date.now();
const ctx = await gatherData(symbol, meta, ({ detail }) => console.log('  ·', detail));
console.log('fetched in', ((Date.now() - t0) / 1000).toFixed(1), 's; failures:', JSON.stringify(ctx.failures));
const M = buildModel(ctx);
const R = buildReport(M);
fs.writeFileSync(`/tmp/${symbol}_live.html`, R.html);
console.log('decision:', M.decision, '| rating:', M.rating.total, M.rating.label, '| trend:', M.daily.label, '| sessions:', M.n, '| bytes:', R.bytes);
console.log('quickRR:', M.quickRR?.toFixed(2), M.quickTarget, M.quickStop, '| plan:', M.plan ? `${M.plan.entryRef} stop ${M.plan.stop}` : 'none');
console.log('verdict:', M.verdict.a, '|', M.verdict.n);
console.log('summary:', M.summary.answerHtml.replace(/<[^>]+>/g, ''));
for (const b of M.summary.bullets) console.log(' -', b.replace(/<[^>]+>/g, ''));
console.log('context rows:', M.contextInfo.indexRows.map(r => `${r.label}: ${r.close} 1D ${r.returns['1D']} 1Y ${r.returns['1Y']}`).join(' | '));
console.log('data rows:', M.dataRows.map(r => `${r.dataset}:${r.status}`).join(' | '));
