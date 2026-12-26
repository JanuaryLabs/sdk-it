import { TemporaryFiles } from '@zukhruf/fs';
import { type JSONSchema7, asSchema } from 'ai';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { rpc, toAgents } from '@sdk-it/rpc';

async function advertisedSchema(inputSchema: Parameters<typeof asSchema>[0]) {
  const schema = await asSchema(inputSchema).jsonSchema;
  const properties: Record<string, JSONSchema7> = {};
  for (const [name, definition] of Object.entries(schema.properties ?? {})) {
    if (typeof definition === 'boolean') {
      throw new TypeError(`${name} is not a schema object`);
    }
    properties[name] = definition;
  }
  return { properties, required: schema.required };
}

async function writeSpec(spec: object) {
  const directory = await new TemporaryFiles().directory('rpc-test-', {
    files: { 'spec.json': JSON.stringify(spec) },
  });
  return { ...directory, specPath: join(directory.path, 'spec.json') };
}

function makeSpec(
  overrides: {
    tags?: object[];
    paths?: object;
    servers?: object[];
  } = {},
) {
  return {
    openapi: '3.1.0',
    info: { title: 'Test API', version: '1.0.0' },
    servers: overrides.servers ?? [{ url: 'http://localhost:3000' }],
    tags: overrides.tags ?? [
      {
        name: 'users',
        'x-name': 'User Agent',
        'x-instructions': 'Handle user queries',
        'x-handoff-description': 'Handles user-related operations',
      },
    ],
    paths: overrides.paths ?? {
      '/users': {
        get: {
          operationId: 'listUsers',
          'x-fn-name': 'listUsers',
          'x-tool': { name: 'getUsers', description: 'List all users' },
          tags: ['users'],
          summary: 'List users',
          description: 'Returns a list of users',
          parameters: [
            {
              name: 'query',
              in: 'query',
              required: false,
              schema: { type: 'string', description: 'Search query' },
            },
          ],
          responses: {
            '200': {
              description: 'Success',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { users: { type: 'array' } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

describe('toAgents', () => {
  test('basic tool generation: returns agent with correct tool name and description', async () => {
    const spec = makeSpec();
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;

    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    assert.ok(agents.users, 'should have a "users" agent group');
    assert.ok(agents.users.tools.getUsers, 'should have a "getUsers" tool');
    assert.equal(
      agents.users.tools.getUsers.description,
      'List all users',
      'tool description from x-tool.description',
    );
  });

  test('parameter descriptions are preserved in tool inputSchema', async () => {
    const spec = makeSpec({
      paths: {
        '/users': {
          get: {
            operationId: 'listUsers',
            'x-fn-name': 'listUsers',
            'x-tool': { name: 'getUsers', description: 'List all users' },
            tags: ['users'],
            parameters: [
              {
                name: 'query',
                in: 'query',
                required: false,
                schema: { type: 'string', description: 'Search query' },
              },
              {
                name: 'activeOn',
                in: 'query',
                required: false,
                schema: {
                  type: 'string',
                  format: 'date-time',
                  'x-zod-type': 'coerce-date',
                  description:
                    'DO NOT include unless user explicitly asks about active date',
                },
              },
              {
                name: 'limit',
                in: 'query',
                required: false,
                schema: {
                  type: 'integer',
                  default: 10,
                  minimum: 1,
                  description: 'Max results to return',
                },
              },
              {
                name: 'noDesc',
                in: 'query',
                required: false,
                schema: { type: 'string' },
              },
            ],
            responses: {
              '200': {
                description: 'Success',
                content: {
                  'application/json': {
                    schema: { type: 'object' },
                  },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    const toolDef = agents.users?.tools.getUsers;

    assert.ok(toolDef);
    const jsonSchema = await advertisedSchema(toolDef.inputSchema);

    assert.equal(
      jsonSchema.properties.query?.description,
      'Search query',
      'string param description preserved',
    );
    assert.equal(
      jsonSchema.properties.activeOn?.description,
      'DO NOT include unless user explicitly asks about active date',
      'coerce-date param description preserved',
    );
    assert.equal(
      jsonSchema.properties.limit?.description,
      'Max results to return',
      'integer param description preserved',
    );
    assert.equal(
      jsonSchema.properties.noDesc?.description,
      undefined,
      'no phantom description on param without one',
    );
  });

  test('parameter types are correctly converted', async () => {
    const spec = makeSpec({
      paths: {
        '/items': {
          get: {
            operationId: 'listItems',
            'x-fn-name': 'listItems',
            'x-tool': { name: 'listItems', description: 'List items' },
            tags: ['users'],
            parameters: [
              {
                name: 'name',
                in: 'query',
                required: true,
                schema: { type: 'string' },
              },
              {
                name: 'count',
                in: 'query',
                required: true,
                schema: { type: 'integer' },
              },
              {
                name: 'active',
                in: 'query',
                required: false,
                schema: { type: 'boolean' },
              },
              {
                name: 'sort',
                in: 'query',
                required: false,
                schema: { type: 'string', enum: ['asc', 'desc'] },
              },
              {
                name: 'limit',
                in: 'query',
                required: false,
                schema: { type: 'integer', default: 10 },
              },
            ],
            responses: {
              '200': {
                description: 'Success',
                content: {
                  'application/json': {
                    schema: { type: 'object' },
                  },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    const toolDef = agents.users?.tools.listItems;

    assert.ok(toolDef);
    const jsonSchema = await advertisedSchema(toolDef.inputSchema);

    assert.equal(jsonSchema.properties.name?.type, 'string');
    assert.equal(jsonSchema.properties.count?.type, 'integer');
    assert.equal(jsonSchema.properties.active?.type, 'boolean');
    assert.deepEqual(jsonSchema.properties.sort?.enum, ['asc', 'desc']);
    assert.equal(jsonSchema.properties.limit?.default, 10);
    // required: name and count are required, others optional
    assert.ok(jsonSchema.required, 'schema lists required properties');
    assert.ok(jsonSchema.required.includes('name'), 'name is required');
    assert.ok(jsonSchema.required.includes('count'), 'count is required');
    assert.ok(!jsonSchema.required.includes('active'), 'active is optional');
    assert.ok(!jsonSchema.required.includes('sort'), 'sort is optional');
  });

  test('operations with different tags produce separate groups', async () => {
    const spec = makeSpec({
      tags: [
        {
          name: 'users',
          'x-name': 'User Agent',
          'x-instructions': 'Handle users',
          'x-handoff-description': 'User ops',
        },
        {
          name: 'posts',
          'x-name': 'Post Agent',
          'x-instructions': 'Handle posts',
          'x-handoff-description': 'Post ops',
        },
      ],
      paths: {
        '/users': {
          get: {
            operationId: 'listUsers',
            'x-fn-name': 'listUsers',
            'x-tool': { name: 'getUsers', description: 'List users' },
            tags: ['users'],
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
        '/posts': {
          get: {
            operationId: 'listPosts',
            'x-fn-name': 'listPosts',
            'x-tool': { name: 'getPosts', description: 'List posts' },
            tags: ['posts'],
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    assert.ok(agents.users, 'users group exists');
    assert.ok(agents.posts, 'posts group exists');
    assert.ok(agents.users.tools.getUsers, 'getUsers in users group');
    assert.ok(agents.posts.tools.getPosts, 'getPosts in posts group');
    assert.equal(
      agents.users.tools.getPosts,
      undefined,
      'getPosts not in users',
    );
    assert.equal(
      agents.posts.tools.getUsers,
      undefined,
      'getUsers not in posts',
    );
  });

  test('multiple operations with same tag are grouped together', async () => {
    const spec = makeSpec({
      paths: {
        '/users': {
          get: {
            operationId: 'listUsers',
            'x-fn-name': 'listUsers',
            'x-tool': { name: 'getUsers', description: 'List users' },
            tags: ['users'],
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
          post: {
            operationId: 'createUser',
            'x-fn-name': 'createUser',
            'x-tool': { name: 'createUser', description: 'Create user' },
            tags: ['users'],
            parameters: [],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                  },
                },
              },
            },
            responses: {
              '201': {
                description: 'Created',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    assert.ok(agents.users?.tools.getUsers, 'getUsers present');
    assert.ok(agents.users.tools.createUser, 'createUser present');
    assert.equal(Object.keys(agents).length, 1, 'only one group');
  });

  test("each agent is ToolLoopAgent settings: the tag's x-name as its id and x-instructions as its instructions", async () => {
    const spec = makeSpec();
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    assert.ok(agents.users);
    assert.deepEqual(Object.keys(agents.users).sort(), [
      'id',
      'instructions',
      'tools',
    ]);
    assert.equal(agents.users.id, 'User Agent');
    assert.equal(agents.users.instructions, 'Handle user queries');
  });

  test("an agent whose tag's x-name and x-instructions are not text takes the tag's summary as its id and its description as its instructions", async () => {
    const spec = makeSpec({
      tags: [
        {
          name: 'users',
          summary: 'Users',
          description: 'Manage users',
          'x-name': 2024,
          'x-instructions': 7,
        },
      ],
    });
    await using workspace = await writeSpec(spec);

    const agents = await toAgents(workspace.specPath, {
      baseUrl: 'http://localhost:3000',
    });

    assert.equal(agents.users?.id, 'Users');
    assert.equal(agents.users.instructions, 'Manage users');
  });

  test('useTools: "defined" only includes operations with x-tool', async () => {
    const spec = makeSpec({
      paths: {
        '/users': {
          get: {
            operationId: 'listUsers',
            'x-fn-name': 'listUsers',
            'x-tool': { name: 'getUsers', description: 'List users' },
            tags: ['users'],
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
          post: {
            operationId: 'createUser',
            'x-fn-name': 'createUser',
            // no x-tool
            tags: ['users'],
            parameters: [],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                  },
                },
              },
            },
            responses: {
              '201': {
                description: 'Created',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;

    const agentsFiltered = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
      useTools: 'defined',
    });
    assert.ok(agentsFiltered.users?.tools.getUsers, 'x-tool op included');
    assert.equal(
      agentsFiltered.users.tools.createUser,
      undefined,
      'non-x-tool op excluded',
    );

    const agentsAll = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });
    assert.ok(agentsAll.users?.tools.getUsers, 'x-tool op included');
    assert.ok(agentsAll.users.tools.createUser, 'non-x-tool op also included');
  });

  test('description falls back from x-tool → operation.description → summary', async () => {
    const spec = makeSpec({
      paths: {
        '/a': {
          get: {
            operationId: 'opA',
            'x-fn-name': 'opA',
            'x-tool': { name: 'toolA', description: 'From x-tool' },
            tags: ['users'],
            summary: 'Summary A',
            description: 'Description A',
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
        '/b': {
          get: {
            operationId: 'opB',
            'x-fn-name': 'opB',
            'x-tool': { name: 'toolB' },
            tags: ['users'],
            summary: 'Summary B',
            description: 'Description B',
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
        '/c': {
          get: {
            operationId: 'opC',
            'x-fn-name': 'opC',
            'x-tool': { name: 'toolC' },
            tags: ['users'],
            summary: 'Summary C',
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    assert.equal(
      agents.users?.tools.toolA?.description,
      'From x-tool',
      'x-tool.description takes priority',
    );
    assert.equal(
      agents.users.tools.toolB?.description,
      'Description B',
      'falls back to operation.description',
    );
    assert.equal(
      agents.users.tools.toolC?.description,
      'Summary C',
      'falls back to operation.summary',
    );
  });

  test('tool name falls back to x-fn-name when x-tool has no name', async () => {
    const spec = makeSpec({
      paths: {
        '/users': {
          get: {
            operationId: 'listUsers',
            'x-fn-name': 'listUsers',
            'x-tool': { description: 'List users but no tool name' },
            tags: ['users'],
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    assert.ok(
      agents.users?.tools.listUsers,
      'tool keyed by x-fn-name when x-tool.name is absent',
    );
    assert.equal(
      agents.users.tools.listUsers.description,
      'List users but no tool name',
    );
  });

  test('empty spec with no paths produces empty agents', async () => {
    const spec = makeSpec({ paths: {}, tags: [] });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });
    assert.deepEqual(agents, {});
  });

  test('an operation whose tag has no definition still gets an agent with its tool', async () => {
    const spec = makeSpec({
      tags: [], // no tag definitions
      paths: {
        '/orphan': {
          get: {
            operationId: 'orphanOp',
            'x-fn-name': 'orphanOp',
            'x-tool': { name: 'orphan', description: 'Orphan' },
            tags: ['nonexistent'],
            parameters: [],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });
    assert.ok(agents.nonexistent);
    assert.deepEqual(Object.keys(agents.nonexistent.tools), ['orphan']);
  });

  test('path parameters are included in the input schema', async () => {
    const spec = makeSpec({
      paths: {
        '/users/{userId}': {
          get: {
            operationId: 'getUser',
            'x-fn-name': 'getUser',
            'x-tool': { name: 'getUser', description: 'Get one user' },
            tags: ['users'],
            parameters: [
              {
                name: 'userId',
                in: 'path',
                required: true,
                schema: { type: 'string', description: 'The user ID' },
              },
            ],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
    });

    const toolDef = agents.users?.tools.getUser;

    assert.ok(toolDef);
    const jsonSchema = await advertisedSchema(toolDef.inputSchema);
    assert.ok(jsonSchema.properties.userId, 'path param in schema');
    assert.equal(
      jsonSchema.properties.userId.description,
      'The user ID',
      'path param description preserved',
    );
  });

  test('tool execute calls the correct endpoint and returns JSON string', async () => {
    const mockResponse = { users: [{ id: 1, name: 'Alice' }] };
    let capturedRequest: Request | undefined;
    const mockFetch = async (request: Request) => {
      capturedRequest = request;
      return new Response(JSON.stringify(mockResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const spec = makeSpec();
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: 'http://localhost:3000',
      fetch: mockFetch,
    });

    const toolDef = agents.users?.tools.getUsers;

    assert.ok(toolDef);
    assert.ok(toolDef.execute, 'the tool runs');
    const result: unknown = await toolDef.execute(
      { query: 'test' },
      {
        toolCallId: 'test-call',
        messages: [],
        context: {},
      },
    );

    assert.ok(capturedRequest, 'fetch was called');
    assert.ok(
      capturedRequest.url.includes('/users'),
      'request URL includes /users',
    );
    assert.equal(capturedRequest.method, 'GET', 'request method is GET');

    if (typeof result !== 'string') {
      throw new TypeError('the tool result is not a JSON string');
    }
    assert.deepEqual(
      JSON.parse(result),
      {
        status: 200,
        headers: {},
        data: { users: [{ id: 1, name: 'Alice' }] },
      },
      'the tool result is the response as JSON',
    );
  });

  test('tool execute resolves baseUrl functions for each request', async () => {
    const capturedUrls: string[] = [];
    let currentBaseUrl = 'http://localhost:3000';

    const mockFetch = async (request: Request) => {
      capturedUrls.push(request.url);
      return new Response(JSON.stringify({ users: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const spec = makeSpec();
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, {
      baseUrl: () => currentBaseUrl,
      fetch: mockFetch,
    });

    const getUsers = agents.users?.tools.getUsers?.execute;
    assert.ok(getUsers, 'the tool runs');
    await getUsers(
      {},
      {
        toolCallId: 'test-call-1',
        messages: [],
        context: {},
      },
    );

    currentBaseUrl = 'http://localhost:4000';

    await getUsers(
      {},
      {
        toolCallId: 'test-call-2',
        messages: [],
        context: {},
      },
    );

    assert.ok(
      capturedUrls[0]?.startsWith('http://localhost:3000/users'),
      'first request uses initial baseUrl',
    );
    assert.ok(
      capturedUrls[1]?.startsWith('http://localhost:4000/users'),
      'second request uses updated baseUrl',
    );
  });
});

describe('rpc', () => {
  test('refuses an endpoint that the spec does not have, by its key', async () => {
    await using workspace = await writeSpec(makeSpec());
    const client = await rpc(workspace.specPath);

    await assert.rejects(client.request('GET /user', {}), {
      name: 'TypeError',
      message: "The spec has no endpoint 'GET /user'",
    });
  });

  test('passes AbortSignal from client.request to the transport request', async () => {
    const spec = makeSpec();
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    let receivedRequest: Request | undefined;

    const client = await rpc(path, {
      fetch: async (request: Request) => {
        receivedRequest = request;
        return new Response(JSON.stringify({ users: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const controller = new AbortController();
    const response = await client.request(
      'GET /users',
      {},
      {
        signal: controller.signal,
      },
    );

    assert.ok(receivedRequest);
    assert.equal(receivedRequest.signal.aborted, false);
    controller.abort();
    assert.equal(receivedRequest.signal.aborted, true);
    assert.equal(response.status, 200);
  });
});

describe('toAgents — ai SDK schema serialization', () => {
  test('tool inputSchema with a date param serializes the way the ai SDK does, without throwing', async () => {
    const spec = makeSpec({
      paths: {
        '/ledger': {
          get: {
            operationId: 'getLedger',
            'x-fn-name': 'getLedger',
            'x-tool': { name: 'getLedger', description: 'Ledger lookup' },
            tags: ['users'],
            parameters: [
              {
                name: 'accountId',
                in: 'query',
                required: true,
                schema: { type: 'integer', format: 'int64' },
              },
              {
                name: 'since',
                in: 'query',
                required: false,
                schema: {
                  type: 'string',
                  format: 'date-time',
                  'x-zod-type': 'coerce-date',
                },
              },
            ],
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object' } },
                },
              },
            },
          },
        },
      },
    });
    await using workspace = await writeSpec(spec);
    const path = workspace.specPath;
    const agents = await toAgents(path, { baseUrl: 'http://localhost:3000' });
    const toolDef = agents.users?.tools.getLedger;
    assert.ok(toolDef);

    // asSchema(...).jsonSchema is exactly what generateText/streamText do
    // when preparing the provider request.
    const serialized = await advertisedSchema(toolDef.inputSchema);
    // int64 is a plain integer now; the date (unrepresentable to JSON
    // schema) is what toToolSchema must keep from throwing.
    assert.equal(serialized.properties.accountId?.type, 'integer');
    assert.equal(serialized.properties.since?.type, 'string');
    assert.equal(serialized.properties.since.format, 'date-time');
    assert.equal(
      'x-sdkit-tool-coerce' in serialized.properties.since,
      false,
      'internal coerce marker must not leak into the advertised schema',
    );
  });

  test('tool inputSchema still validates arguments after serialization-safe wrapping', async () => {
    await using workspace = await writeSpec(makeSpec());
    const path = workspace.specPath;
    const agents = await toAgents(path, { baseUrl: 'http://localhost:3000' });
    const toolDef = agents.users?.tools.getUsers;
    assert.ok(toolDef);

    const schema = asSchema(toolDef.inputSchema);
    assert.ok(schema.validate, 'validator preserved');
    const good = await schema.validate({ query: 'hello' });
    assert.equal(good.success, true);
    const bad = await schema.validate({ query: 42 });
    assert.equal(bad.success, false, 'non-string query must fail validation');
  });
});
