import type { ServerObject } from 'openapi3-ts/oas31';

export function expandServerUrls(servers: ServerObject[]): string[] {
  return servers.flatMap((server) => {
    const variables = server.variables;
    if (!variables || Object.keys(variables).length === 0) {
      return [server.url];
    }

    return Object.entries(variables).reduce<string[]>(
      (urls, [name, variable]) => {
        const enumValues = variable.enum?.map(String);
        const values = enumValues?.length
          ? enumValues
          : [String(variable.default)];
        return urls.flatMap((url) =>
          values.map((value) => url.replaceAll(`{${name}}`, value)),
        );
      },
      [server.url],
    );
  });
}
