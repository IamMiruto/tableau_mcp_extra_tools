import { Err, Ok } from 'ts-results-es';
import { z } from 'zod';

import { getConfig } from '../../config.js';
import { Server } from '../../server.js';
import { Tool } from '../tool.js';

const paramsSchema = {
  month: z.string().min(1, 'Month is required (e.g., "December").'),
  year: z.number().int().min(2024).max(2100),
  tableName: z.string().optional(),
  filterColumn: z.string().optional(),
  filterValue: z.union([z.string(), z.number()]).optional(),
  metricColumn: z.string().optional(),
};

type QueryResult = { total_metric: number; months: number };

type SimulationRow = {
  month: string;
  projectedSales: number;
};

const isValidIdentifier = (value: string): boolean => /^[a-zA-Z0-9_]+$/.test(value);

export const getSimulateSalesTool = (server: Server): Tool<typeof paramsSchema> => {
  const tool = new Tool({
    server,
    name: 'simulate-sales',
    description:
      'Project future metrics using historical data from the DB proxy. Specify optional table/filter/value to simulate any segment (e.g., region, category). Produces a simple dataframe of projected totals.',
    paramsSchema,
    annotations: {
      title: 'Simulate Sales',
      readOnlyHint: true,
      openWorldHint: true,
    },
    callback: async (
      { month, year, tableName, filterColumn, filterValue, metricColumn },
      { requestId, signal },
    ) => {
      return tool.logAndExecute({
        requestId,
        args: { month, year, tableName, filterColumn, filterValue, metricColumn },
        callback: async () => {
          const config = getConfig();
          if (!config.dbProxyUrl) {
            return Err('DB_PROXY_URL is not configured on the server.');
          }

          const targetTable = tableName?.trim() || 'sales_dashboard';
          const metric = metricColumn?.trim() || 'totalprice';

          if (!isValidIdentifier(targetTable) || !isValidIdentifier(metric)) {
            return Err('Invalid table or metric name.');
          }

          const filterCol = filterColumn?.trim();
          if (filterCol && !isValidIdentifier(filterCol)) {
            return Err('Invalid filter column.');
          }

          const sql = `
            SELECT COALESCE(SUM(${metric}), 0) AS total_metric,
                   GREATEST(COUNT(DISTINCT DATE_TRUNC('month', orderdate)), 1) AS months
            FROM ${targetTable}
            WHERE 1=1
              ${filterCol && filterValue !== undefined ? `AND ${filterCol} = $1` : ''}
              AND orderdate >= (CURRENT_DATE - INTERVAL '12 months')
          `;

          const response = await fetch(config.dbProxyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              query: sql,
              params: filterColumn && filterValue !== undefined ? [filterValue] : [],
            }),
            signal,
          });

          const text = await response.text();
          if (!response.ok) {
            return Err(
              `Failed to fetch historical sales. Status ${response.status}: ${text}`,
            );
          }

          let data: { rows: QueryResult[] };
          try {
            data = JSON.parse(text) as { rows: QueryResult[] };
          } catch {
            return Err('Invalid response from DB proxy.');
          }

          const record = data.rows[0] ?? { total_metric: 0, months: 1 };
          const monthlyAverage = record.total_metric / (record.months || 1);
          const projected = Number((monthlyAverage * 1.05).toFixed(2));

          const resultFrame: SimulationRow[] = [
            {
              month: `${month} ${year}`,
              projectedSales: projected,
            },
          ];

          let storedSimulationId: string | null = null;
          try {
            const detailSql = `
              SELECT *
              FROM ${targetTable}
              WHERE 1=1
                ${filterCol && filterValue !== undefined ? `AND ${filterCol} = $1` : ''}
                AND orderdate >= (CURRENT_DATE - INTERVAL '12 months')
              ORDER BY orderdate DESC
              LIMIT 500
            `;

            const detailResponse = await fetch(config.dbProxyUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                query: detailSql,
                params: filterCol && filterValue !== undefined ? [filterValue] : [],
              }),
              signal,
            });

            const detailText = await detailResponse.text();
            if (detailResponse.ok) {
              const detailData = JSON.parse(detailText) as { rows: Array<Record<string, unknown>> };
              const simulationId = `simulation-${Date.now()}`;
              const saveUrl = new URL('/simulations', config.bunServerBaseUrl);
              const saveResponse = await fetch(saveUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  id: simulationId,
                  filters: {
                    table: targetTable,
                    filterColumn: filterCol,
                    filterValue,
                    metric,
                  },
                  dataframe: detailData.rows ?? [],
                }),
                signal,
              });

              if (saveResponse.ok) {
                storedSimulationId = simulationId;
              }
            }
          } catch (error) {
            console.warn('Failed to store simulation data:', error);
          }

          return Ok({
            table: targetTable,
            filter: filterColumn && filterValue !== undefined ? { column: filterColumn, value: filterValue } : null,
            baseMonths: record.months,
            monthlyAverage: Number(monthlyAverage.toFixed(2)),
            dataframe: resultFrame,
            storedSimulationId,
          });
        },
        getSuccessResult: (result) => ({
          isError: false,
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        }),
        getErrorText: (error) =>
          typeof error === 'string' ? error : 'Failed to simulate sales.',
        constrainSuccessResult: async (result) => ({ type: 'success', result }),
      });
    },
  });

  return tool;
};
