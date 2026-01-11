import { Err, Ok } from 'ts-results-es';
import { z } from 'zod';

import { getConfig } from '../../config.js';
import { Server } from '../../server.js';
import { Tool } from '../tool.js';

const paramsSchema = {
  id: z.string().min(1, 'Expectation id is required.'),
  query: z.string().min(1, 'Query cannot be empty.'),
  expectedValue: z.string().min(1, 'expectedValue must be a JSON string.'),
};

type ExpectationResponse = {
  id: string;
  query: string;
  expectedValue: unknown;
  createdAt: string;
  updatedAt: string;
};

export const getStoreQueryExpectationTool = (server: Server): Tool<typeof paramsSchema> => {
  const tool = new Tool({
    server,
    name: 'store-query-expectation',
    description:
      'Store or update a saved query expectation via the Bun API (POST /db/expectations). Use this when a user wants to remember a query + expected result for later checks.',
    paramsSchema,
    annotations: {
      title: 'Store Query Expectation',
      readOnlyHint: false,
      openWorldHint: true,
    },
    callback: async ({ id, query, expectedValue }, { requestId, signal }) => {
      return tool.logAndExecute({
        requestId,
        args: { id, query, expectedValue },
        callback: async () => {
          const config = getConfig();
          const url = new URL('/db/expectations', config.bunServerBaseUrl);

          let parsedValue: unknown;
          try {
            parsedValue = JSON.parse(expectedValue);
          } catch {
            return Err('expectedValue must be a valid JSON string.');
          }

          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, query, expectedValue: parsedValue }),
            signal,
          });

          const text = await response.text();
          if (!response.ok) {
            return Err(
              `Request failed with status ${response.status}${
                text ? `: ${text}` : ''
              }`,
            );
          }

          let data: ExpectationResponse;
          try {
            data = JSON.parse(text) as ExpectationResponse;
          } catch {
            return Err('Failed to parse response from Bun expectation API.');
          }

          return Ok(data);
        },
        getSuccessResult: (result) => ({
          isError: false,
          content: [
            {
              type: 'text',
              text: `Expectation "${result.id}" stored. Last updated: ${result.updatedAt}`,
            },
          ],
        }),
        getErrorText: (error) => (typeof error === 'string' ? error : 'Failed to store expectation.'),
        constrainSuccessResult: async (result) => ({ type: 'success', result }),
      });
    },
  });

  return tool;
};
