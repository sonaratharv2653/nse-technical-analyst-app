// Assembles all written and tabular sections of the report model.
import { buildContext } from './context.js';
import { buildDataInfo } from './datainfo.js';
import { buildIndicatorRows, buildMTF } from './dashboard.js';
import { buildCommentary } from './commentary.js';

export function buildNarrative(M, ctx) {
  M.contextInfo = buildContext(M, ctx);
  const dash = { rows: buildIndicatorRows(M), mtf: buildMTF(M) };
  M.indicatorRows = dash.rows;
  M.mtf = dash.mtf;
  buildCommentary(M);
  Object.assign(M, buildDataInfo(M, ctx));
  M.contextInfo.moversNote = M.contextInfo.moversNote || '';
  M.setupStatusText = M.setupStatus;
}
