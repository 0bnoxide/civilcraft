/* SPDX-License-Identifier: Apache-2.0 */
import { csvCell } from './util.js';

const HEADER = 'record_type,checkpoint_id,easting,northing,observed_z,surface_z,residual_surface_minus_observed,status,source_line,' +
  'surface_id,surface_name,horizontal_crs,xy_unit,z_unit,vertical_datum,source_resolution,source_resolution_unit,' +
  'run_rtk_independence_confirmed,rtk_uncertainty,rtk_uncertainty_unit,input_count,paired_count,bias,rmse,max_abs_error,max_abs_error_id,sample_std_dev,operator_declared';

function cell(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  // Escape the escape marker too. A CSV reader can remove exactly one leading apostrophe from text.
  if (typeof value === 'string' && /^[\s\u0000-\u001f]*['=+\-@\t\r\n＝＋－＠]/.test(value)) return csvCell("'" + value);
  return csvCell(value);
}

// Computed elevations and statistics carry float noise; round to the report's 6 decimals.
const z = v => typeof v === 'number' ? Number(v.toFixed(6)) : v;

/**
 * UTF-8 CSV text without BOM, with CRLF records. Keep each input status and the report's
 * surface-minus-observed values. Computed values (surface_z, residual, bias, rmse, max_abs_error,
 * sample_std_dev) are rounded to 6 decimals like the on-screen report; entered values stay as given.
 * An empty input gets one summary record with blank checkpoint fields.
 * Independence applies to the run. Only the maximum-error row carries max_abs_error_id, so a long ID
 * cannot multiply the file size. Refuse exports above 16 MiB in full instead of dropping rows.
 * operator_declared lists pipe-separated reference paths supplied for this run (e.g. surface.verticalDatum).
 */
export function rtkCheckpointCsv({ surface, reference, rtk, summary, rows, operatorDeclared }) {
  const common = [
    surface.id, surface.name, reference?.horizontalCrs, reference?.xyUnit, reference?.zUnit, reference?.verticalDatum,
    surface.sourceResolution, surface.sourceResolutionUnit, rtk?.independenceConfirmed, rtk?.uncertainty, rtk?.uncertaintyUnit,
    summary.inputCount, summary.pairedCount, z(summary.bias), z(summary.rmse), z(summary.maxAbsError),
  ].map(cell).join(',');
  const tail = [z(summary.sampleStdDev), operatorDeclared?.join('|')].map(cell).join(',');
  const lines = [HEADER], encoder = new TextEncoder();
  let bytes = HEADER.length + 2;
  const type = rows.length ? 'checkpoint' : 'summary';
  for (const r of rows.length ? rows : [{}]) {
    const fields = [type, r.id, r.easting, r.northing, r.observedZ, z(r.surfaceZ), z(r.residual), r.status, r.sourceLine];
    const maxId = r.id === summary.maxAbsErrorId ? cell(r.id) : '';
    const line = [fields.map(cell).join(','), common, maxId, tail].join(',');
    bytes += encoder.encode(line).length + 2;
    if (bytes > 16 * 1024 * 1024) throw new RangeError('RTK CSV exceeds 16 MiB');
    lines.push(line);
  }
  return lines.join('\r\n') + '\r\n';
}
