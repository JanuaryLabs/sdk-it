import type { OAuthFlowsObject } from 'openapi3-ts/oas31';

import {
  type OpenAPISecuritySchemeObject,
  isEmpty,
  resolveRef,
} from '@sdk-it/core';

import { isBlank, isJsonObject } from '../json.ts';
import type { NavItem } from '../sidebar.ts';
import type { IR } from '../types.ts';
import {
  getAuthIntroText,
  getTextByCount,
  presetDocs,
} from './doc-text-utils.ts';

function getSecuritySchemeDescription(
  scheme: OpenAPISecuritySchemeObject,
): string {
  switch (scheme.type) {
    case 'apiKey': {
      const location =
        scheme.in === 'header'
          ? 'HTTP header'
          : scheme.in === 'query'
            ? 'query parameter'
            : 'cookie';
      return `API Key authentication requires you to provide an API key in the ${location} named \`${String(scheme.name)}\`.`;
    }
    case 'http':
      if (scheme.scheme === 'bearer') {
        const format = isBlank(scheme.bearerFormat)
          ? ''
          : ` The expected token format is \`${scheme.bearerFormat}\`.`;
        return `Bearer token authentication requires you to include a bearer token in the \`Authorization\` header of your requests.${format}`;
      }
      if (scheme.scheme === 'basic') {
        return `Basic authentication requires you to provide a username and password, encoded in base64 format in the \`Authorization\` header.`;
      }
      return `HTTP ${String(scheme.scheme)} authentication is required for accessing this API.`;
    case 'oauth2': {
      const flows = Object.keys(scheme.flows ?? {});
      const flowDescriptions = flows.map((flow) => {
        switch (flow) {
          case 'authorizationCode':
            return 'Authorization Code (for server-side applications)';
          case 'implicit':
            return 'Implicit (for browser-based applications)';
          case 'password':
            return 'Resource Owner Password Credentials';
          case 'clientCredentials':
            return 'Client Credentials (for machine-to-machine authentication)';
          default:
            return flow;
        }
      });
      return `OAuth 2.0 authentication is supported with the following grant type(s): ${flowDescriptions.join(', ')}.`;
    }
    case 'openIdConnect':
      return `OpenID Connect authentication is used for this API. You will need to authenticate through the OpenID provider to obtain access tokens.`;
    default:
      return 'This API uses a custom authentication scheme. Please refer to the API documentation for specific details.';
  }
}

const flowUrls = {
  authorizationUrl: 'Authorization URL',
  tokenUrl: 'Token URL',
  refreshUrl: 'Refresh URL',
};

function formatOAuth2Flows(flows: OAuthFlowsObject): string {
  let result = '';

  for (const [flowType, declared] of Object.entries(flows)) {
    const flow: unknown = declared;
    result += `#### ${getFlowDisplayName(flowType)}\n\n`;

    if (isJsonObject(flow)) {
      for (const [key, label] of Object.entries(flowUrls)) {
        const url = flow[key];
        if (typeof url === 'string' && url !== '') {
          result += `- **${label}:** \`${url}\`\n`;
        }
      }
      if (isJsonObject(flow.scopes) && !isEmpty(flow.scopes)) {
        result += `- **Available Scopes:**\n`;
        for (const [scope, description] of Object.entries(flow.scopes)) {
          result += `  - \`${scope}\`: ${String(description)}\n`;
        }
      }
    }
    result += '\n';
  }

  return result;
}

function getFlowDisplayName(flowType: string): string {
  const flowNames: Record<string, string> = {
    authorizationCode: 'Authorization Code Flow',
    implicit: 'Implicit Flow',
    password: 'Resource Owner Password Flow',
    clientCredentials: 'Client Credentials Flow',
  };
  return flowNames[flowType] ?? flowType;
}

export function generateAuthOverview(spec: IR): NavItem {
  let markdown = `# Authentication\n\n`;

  const securitySchemes = spec.components.securitySchemes;
  const globalSecurity = spec.security ?? [];

  const authMethodCount = Object.keys(securitySchemes).length;
  if (!authMethodCount && !globalSecurity.length) {
    markdown += `This API does not require authentication.\n\n`;
  } else {
    if (authMethodCount > 1) {
      markdown += `${getAuthIntroText(authMethodCount)}\n\n`;
      markdown += `## ${getTextByCount(authMethodCount, presetDocs.auth.section)}\n\n`;
    }

    for (const [name, scheme] of Object.entries(securitySchemes)) {
      const schemeObj = resolveRef<OpenAPISecuritySchemeObject>(spec, scheme);
      if (authMethodCount > 1) {
        markdown += `### ${name}\n\n`;
      }

      const description = isBlank(schemeObj.description)
        ? getSecuritySchemeDescription(schemeObj)
        : schemeObj.description;
      markdown += `${description}\n\n`;

      if (schemeObj.type === 'apiKey') {
        markdown += `**Details:**\n`;
        markdown += `- Parameter Name: \`${String(schemeObj.name)}\`\n`;
        markdown += `- Location: ${schemeObj.in === 'header' ? 'HTTP Header' : schemeObj.in === 'query' ? 'Query Parameter' : 'Cookie'}\n\n`;
      } else if (schemeObj.type === 'http') {
        if (!isBlank(schemeObj.bearerFormat)) {
          markdown += `- Token Format: \`${schemeObj.bearerFormat}\`\n`;
        }
        markdown += '\n';
      } else if (schemeObj.type === 'oauth2' && schemeObj.flows) {
        markdown += `**OAuth 2.0 Flows:**\n\n`;
        markdown += formatOAuth2Flows(schemeObj.flows);
      } else if (schemeObj.type === 'openIdConnect') {
        markdown += `**Details:**\n`;
        markdown += `- Discovery URL: \`${String(schemeObj.openIdConnectUrl)}\`\n\n`;
      }
    }
  }

  return {
    id: 'authorization',
    url: '/authorization',
    title: 'Authorization',
    description: 'Authentication methods and security schemes',
    content: markdown,
  };
}
