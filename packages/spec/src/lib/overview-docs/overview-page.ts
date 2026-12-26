import { isBlank } from '../json.ts';
import type { NavItem } from '../sidebar.ts';
import type { IR } from '../types.ts';
import { getTextByCount, presetDocs } from './doc-text-utils.ts';
import { generateSdkSection } from './overview-sdks.ts';
import type { SdkDoc } from './types.ts';

export function generateOverviewPage(spec: IR, sdks: SdkDoc[]): NavItem {
  const info = spec.info;
  const markdown: string[] = info.title ? [`# ${info.title}`] : [];

  if (!isBlank(info.description)) {
    markdown.push(info.description);
  }

  if (info.version) {
    markdown.push(`**Version:** ${info.version}`);
  }

  if (info.license) {
    const license = isBlank(info.license.url)
      ? info.license.name
      : `${info.license.name} ([${info.license.url}](${info.license.url}))`;
    markdown.push(`**License:** ${license}`);
  }

  if (spec.servers.length > 0) {
    const serverCount = spec.servers.length;
    markdown.push(
      `## ${getTextByCount(serverCount, presetDocs.server.section)}`,
    );
    markdown.push(getTextByCount(serverCount, presetDocs.server.description));
    markdown.push(
      spec.servers
        .map((server) =>
          isBlank(server.description)
            ? `- **${server.url}**`
            : `- **${server.url}** - ${server.description}`,
        )
        .join('\n'),
    );
  }

  markdown.push(...generateSdkSection(info.title, sdks));

  const contacts: string[] = [];
  const { email, url } = info.contact ?? {};
  if (!isBlank(email)) {
    contacts.push(
      `For support, reach out to us at [${email}](mailto:${email}).`,
    );
  }
  if (!isBlank(url)) {
    contacts.push(`Visit our support page: [${url}](${url})`);
  }
  const docs = spec.externalDocs;
  if (
    docs &&
    !isBlank(docs.url) &&
    !isBlank(docs.description) &&
    docs.description.toLowerCase().includes('support')
  ) {
    contacts.push(
      `For additional support, visit our [${docs.description}](${docs.url}).`,
    );
  }
  if (contacts.length > 0) {
    markdown.push(`## Need Help?`, ...contacts);
  }

  return {
    id: 'overview',
    url: '/',
    title: 'Overview',
    description: 'API overview and getting started guide',
    content: markdown.join('\n\n'),
  };
}
