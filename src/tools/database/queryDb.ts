import { Err, Ok } from 'ts-results-es';
import { z } from 'zod';

import { getConfig } from '../../config.js';
import { Server } from '../../server.js';
import { ConstrainedResult, Tool } from '../tool.js';

const queryParamValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const paramsSchema = {
  query: z.string().min(1, 'Query cannot be empty.'),
  params: z.array(queryParamValueSchema).optional(),
};

type DbProxySuccess = {
  rowCount: number;
  rows: Array<Record<string, unknown>>;
};

const formatResult = (result: DbProxySuccess): string => {
  const preview = result.rows.slice(0, 20);
  return JSON.stringify(
    {
      rowCount: result.rowCount,
      rowsPreview: preview,
      truncated: result.rows.length > preview.length,
    },
    null,
    2,
  );
};

const constrainResult = (result: DbProxySuccess): ConstrainedResult<DbProxySuccess> => {
  if (result.rowCount === 0 || result.rows.length === 0) {
    return {
      type: 'empty',
      message: 'The database query returned no rows.',
    };
  }

  return {
    type: 'success',
    result,
  };
};

export const getQueryDbTool = (server: Server): Tool<typeof paramsSchema> => {
  const tool = new Tool({
    server,
    name: 'query-db',
    description: `Execute read-only SQL (SELECT statements only) via the configured DB proxy (set DB_PROXY_URL, e.g. http://127.0.0.1:8787/db/query). The assistant may translate natural language into SQL before calling this tool.`,
    paramsSchema,
    annotations: {
      title: 'Query Database',
      readOnlyHint: true,
      openWorldHint: true,
    },
    callback: async ({ query, params }, { requestId, signal }) => {
      return tool.logAndExecute({
        requestId,
        args: { query, params },
        callback: async () => {
          const config = getConfig();
          if (!config.dbProxyUrl) {
            return Err('DB_PROXY_URL is not configured on the server.');
          }

          const normalized = query.trim().toLowerCase();
          if (!normalized.startsWith('select')) {
            return Err('Only SELECT statements are allowed through the database tool.');
          }

          const response = await fetch(config.dbProxyUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ query, params }),
            signal,
          });

          const text = await response.text();
          let data: DbProxySuccess | { error?: string; details?: string };
          try {
            data = JSON.parse(text) as DbProxySuccess & { error?: string; details?: string };
          } catch {
            return Err('Database proxy returned invalid JSON.');
          }

          if (!response.ok || 'error' in data) {
            const errorMessage =
              'error' in data && data.error
                ? `${data.error}${data.details ? `: ${data.details}` : ''}`
                : `Database proxy request failed with status ${response.status}`;
            return Err(errorMessage);
          }

          return Ok({
            rowCount: data.rowCount,
            rows: data.rows ?? [],
          });
        },
        getSuccessResult: (result) => ({
          isError: false,
          content: [{ type: 'text', text: formatResult(result) }],
        }),
        getErrorText: (error) => (typeof error === 'string' ? error : 'Database query failed.'),
        constrainSuccessResult: constrainResult,
      });
    },
  });

  return tool;
};
