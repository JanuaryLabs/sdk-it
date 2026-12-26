import { cn } from 'cn';
import { HTTPSnippet } from 'httpsnippet';
import type { ParameterObject } from 'openapi3-ts/oas31';
import {
  Links,
  type LinksFunction,
  type MetaFunction,
  Outlet,
  Scripts,
  ScrollRestoration,
  type ShouldRevalidateFunctionArgs,
} from 'react-router';
import { spinalcase } from 'stringcase';

import { resolveRef } from '@sdk-it/core/ref.js';
import {
  type TunedOperationObject,
  forEachOperation,
  loadSpec,
  toIR,
  toSidebar,
} from '@sdk-it/spec';
import { isBlank } from '@sdk-it/spec/json.js';

import type { AugmentedOperation } from './api-doc/types.ts';
import { titleClientName } from './client-name.ts';
import { requestSpec } from './spec-source.ts';
import './styles.css';
import { useRootData } from './use-root-data.tsx';

export const meta: MetaFunction = () => {
  return [
    {
      title: 'API Reference',
    },
  ];
};

export const links: LinksFunction = () => [
  { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
  {
    rel: 'preconnect',
    href: 'https://fonts.gstatic.com',
    crossOrigin: 'anonymous',
  },
  // {
  //   rel: 'stylesheet',
  //   href: `https://fonts.googleapis.com/css2?family=Figtree:ital,wght@0,300..700;1,300..900&display=swap`,
  // },
  // {
  //   rel: 'stylesheet',
  //   href: `https://fonts.googleapis.com/css2?family=Geist:wght@300..700&display=swap`,
  // },
  {
    rel: 'stylesheet',
    href: `https://fonts.googleapis.com/css2?family=Geist:wght@100..900&family=Open+Sans:ital,wght@0,300..800;1,300..800&display=swap`,
  },
  {
    rel: 'stylesheet',
    href: `https://fonts.googleapis.com/css2?family=Geist+Mono:wght@400..700&display=swap`,
  },
  {
    rel: 'stylesheet',
    href: `https://fonts.googleapis.com/css2?family=Rubik:ital,wght@0,300..900;1,300..900&display=swap`,
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { isDark } = useRootData();
  return (
    <html
      lang="en"
      className={cn(
        typeof isDark === 'boolean' ? (isDark ? 'dark' : '') : '',
        'overflow-x-hidden',
      )}
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* <Meta /> */}
        <Links />
      </head>
      <body className="invisible">
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export async function loader({
  request,
}: {
  request: Request;
  params: { '*'?: string };
}) {
  const { TypeScriptSnippet, clientName } = await import('@sdk-it/typescript');

  const isIframe = request.headers.get('Sec-Fetch-Dest') === 'iframe';
  const urlObj = new URL(request.url);
  const spec = await toIR({
    spec: (await loadSpec(requestSpec(urlObj, import.meta.env))).spec,
  });

  const operationsMap: Record<
    string,
    {
      entry: AugmentedOperation;
      operation: TunedOperationObject;
    }
  > = {};
  const name = clientName(titleClientName(spec.info.title));
  const generator = new TypeScriptSnippet(spec, {
    name,
    packageName: `@${spinalcase(name.toLowerCase())}/sdk`,
    output: '',
  });

  const getExampleOrPlaceholder = (param: ParameterObject): string => {
    if (!isBlank(param.example)) return String(param.example);
    if (
      param.schema &&
      'example' in param.schema &&
      !isBlank(param.schema.example)
    ) {
      return String(param.schema.example);
    }
    const type =
      param.schema && 'type' in param.schema ? param.schema.type : undefined;

    // Return valid placeholder values instead of <type> format
    switch (type) {
      case 'integer':
      case 'number':
        return '1';
      case 'boolean':
        return 'true';
      case 'array':
        return 'item1,item2';
      default: // string and others
        return 'example';
    }
  };

  forEachOperation(spec, (entry, operation) => {
    const operationId = operation.operationId;

    const generateExampleFromBody = (
      body: TunedOperationObject['requestBody'],
    ): string => {
      const media = body.content['application/json'];
      if (!media) {
        return '{}';
      }

      const schema = resolveRef(spec, media.schema);
      const example: Record<string, unknown> = {};
      schema.properties ??= {};
      for (const [key, schemaProperty] of Object.entries(schema.properties)) {
        const property = resolveRef(spec, schemaProperty);
        example[key] = isBlank(property.type) ? key : property.type;
      }
      return JSON.stringify(example, null, 2);
    };

    let urlPath = entry.path;
    operation.parameters
      .filter((it) => it.in === 'path')
      .forEach((param) => {
        const example = getExampleOrPlaceholder(param);
        urlPath = urlPath.replace(`{${param.name}}`, example);
      });

    const url = spec.servers[0]?.url;
    const snippet = new HTTPSnippet({
      url: (isBlank(url) || url === '/' ? 'https://' : url) + urlPath,
      method: entry.method.toUpperCase(),
      comment: operation.description,
      bodySize: -1,
      cookies: [],
      headers: [
        {
          name: 'Content-Type',
          value: 'application/json',
        },
        ...operation.parameters
          .filter((it) => it.in === 'header')
          .map((it) => ({
            name: it.name,
            value: getExampleOrPlaceholder(it), // Use helper function
          })),
      ],
      headersSize: -1,
      httpVersion: 'HTTP/1.1',
      queryString: operation.parameters
        .filter((it) => it.in === 'query')
        .map((it) => ({
          name: it.name,
          value: getExampleOrPlaceholder(it), // Use helper function
        })),
      postData: {
        mimeType: 'application/json',
        text: generateExampleFromBody(operation.requestBody),
      },
    });

    const curlOutput = snippet.convert('shell', 'curl', {
      indent: '\t',
      short: true,
    });
    if (curlOutput === false) {
      throw new Error(`Failed to convert to curl for ${operationId}`);
    }

    operationsMap[operationId] = {
      entry: {
        ...entry,
        snippets: [
          {
            language: 'TypeScript',
            code: generator.snippet(entry, operation),
          },
          {
            language: 'CURL',
            code: ['```shell frame="none"', curlOutput, '```'].join('\n'),
          },
        ],
      },
      operation,
    };
  });

  return {
    spec,
    sidebar: toSidebar(spec),
    operationsMap,
    isDark: isIframe ? urlObj.searchParams.get('theme') === 'dark' : null,
  };
}
// export function ErrorBoundary(a: any) {
//   return redirect('/');
// }

export function shouldRevalidate(_arg: ShouldRevalidateFunctionArgs) {
  return false;
}
