/* SPDX-License-Identifier: Apache-2.0 */
import { csvCell } from './util.js';

const HEADER = 'record_type,checkpoint_id,easting,northing,observed_z,surface_z,residual_surface_minus_observed,status,source_line,' +
  'surface_id,surface_name,horizontal_crs,xy_unit,z_unit,vertical_datum,source_resolution,source_resolution_unit,' +
  'rtk_independence_confirmed,rtk_uncertainty,rtk_uncertainty_unit,input_count,paired_count,bias,rmse,max_abs_error,max_abs_error_id,sample_std_dev,operator_declared';

function cell(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  // Extend csvCell to prefixes hidden by whitespace or written with fullwidth characters.
  if (typeof value === 'string' && /^[\s\u0000-\u001f]*[=+\-@\t\r\n＝＋－＠]/.test(value)) return csvCell("'" + value);
  return csvCell(value);
}

/**
 * UTF-8 CSV text without BOM, with CRLF records. Keep each input status and the report's
 * surface-minus-observed values. An empty input gets one summary record with blank checkpoint fields.
 * operator_declared lists pipe-separated reference paths supplied for this run (e.g. surface.verticalDatum).
 */
export function rtkCheckpointCsv({ surface, reference, rtk, summary, rows, operatorDeclared }) {
  const common = [
    surface.id, surface.name, reference?.horizontalCrs, reference?.xyUnit, reference?.zUnit, reference?.verticalDatum,
    surface.sourceResolution, surface.sourceResolutionUnit, rtk?.independenceConfirmed, rtk?.uncertainty, rtk?.uncertaintyUnit,
    summary.inputCount, summary.pairedCount, summary.bias, summary.rmse, summary.maxAbsError, summary.maxAbsErrorId, summary.sampleStdDev,
    operatorDeclared?.join('|'),
  ].map(cell).join(',');
  const lines = [HEADER];
  const type = rows.length ? 'checkpoint' : 'summary';
  for (const r of rows.length ? rows : [{}]) {
    const fields = [type, r.id, r.easting, r.northing, r.observedZ, r.surfaceZ, r.residual, r.status, r.sourceLine];
    lines.push(fields.map(cell).join(',') + ',' + common);
  }
  return lines.join('\r\n') + '\r\n';
}
