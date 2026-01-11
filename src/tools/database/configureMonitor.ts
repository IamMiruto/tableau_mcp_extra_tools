import { Err, Ok } from 'ts-results-es';
import { z } from 'zod';

import { getConfig } from '../../config.js';
import { Server } from '../../server.js';
import { Tool } from '../tool.js';

const paramsSchema = {
  threshold: z.number().or(z.string()).optional(),
  dashboardId: z.string().optional(),
  tableName: z.string().optional(),
  operator: z.enum(['gt', 'gte']).optional(),
};

type MonitorConfigResponse = {
  dashboardId: string;
  tableName: string;
  threshold: number;
  operator: 'gt' | 'gte';
};

export const getConfigureMonitorTool = (server: Server): Tool<typeof paramsSchema> => {
  const tool = new Tool({
    server,
    name: 'configure-dashboard-monitor',
    description:
      'Configure the Bun background monitor via POST /dashboard/monitor. Use this when the user requests a new refresh threshold or table.',
    paramsSchema,
    annotations: {
      title: 'Configure Dashboard Monitor',
      readOnlyHint: false,
      openWorldHint: true,
    },
    callback: async ({ threshold, dashboardId, tableName, operator }, { requestId, signal }) => {
      return tool.logAndExecute({
        requestId,
        args: { threshold, dashboardId, tableName, operator },
        callback: async () => {
          const config = getConfig();
          const url = new URL('/dashboard/monitor', config.bunServerBaseUrl);

          const payload: Record<string, unknown> = {};
          if (threshold !== undefined) {
            payload.threshold = threshold;
          }
          if (dashboardId) {
            payload.dashboardId = dashboardId;
          }
          if (tableName) {
            payload.tableName = tableName;
          }
          if (operator) {
            payload.operator = operator;
          }

          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal,
          });

          const text = await response.text();
          if (!response.ok) {
            return Err(
              `Monitor config update failed with status ${response.status}${
                text ? `: ${text}` : ''
              }`,
            );
          }

          let data: MonitorConfigResponse;
          try {
            data = JSON.parse(text) as MonitorConfigResponse;
          } catch {
            return Err('Failed to parse monitor configuration response.');
          }

          return Ok(data);
        },
        getSuccessResult: (result) => ({
          isError: false,
          content: [
            {
              type: 'text',
              text: `Monitor configured: dashboard=${result.dashboardId}, table=${result.tableName}, threshold=${result.threshold}, operator=${result.operator}`,
            },
          ],
        }),
        getErrorText: (error) =>
          typeof error === 'string' ? error : 'Failed to configure dashboard monitor.',
        constrainSuccessResult: async (result) => ({ type: 'success', result }),
      });
    },
  });

  return tool;
};
