import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { EditorTabs } from './sdks-tabs.tsx';

test.each(['TypeScript', 'CURL'] as const)(
  'the %s snippet tab shows its language icon',
  (language) => {
    // Arrange
    const tabs = [{ name: language, value: language, content: 'code' }];

    // Act
    const markup = renderToStaticMarkup(<EditorTabs tabs={tabs} />);

    // Assert
    expect(markup).toMatch(/<button[^>]*>\s*<svg/);
  },
);
