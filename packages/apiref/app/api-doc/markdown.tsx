import { createCodePlugin } from '@streamdown/code';
import { type PluginConfig, Streamdown } from 'streamdown';

import { isBlank } from '@sdk-it/spec/json.js';

const staticPlugins: PluginConfig = {
  code: createCodePlugin({ themes: ['min-light', 'vesper'] }),
};

const streamingPlugins: PluginConfig = {
  code: createCodePlugin({ themes: ['min-light', 'min-dark'] }),
};

export function MD({
  content,
  className,
}: {
  content?: string;
  className?: string;
}) {
  if (isBlank(content)) return null;
  return (
    <Streamdown
      mode="static"
      plugins={staticPlugins}
      {...(className === undefined ? {} : { className })}
    >
      {content}
    </Streamdown>
  );
}

export function StillMarkdown({
  content,
  className,
  isAnimating,
}: {
  content?: string;
  className?: string;
  isAnimating?: boolean;
}) {
  if (isBlank(content)) return null;
  return (
    <Streamdown
      plugins={streamingPlugins}
      {...(className === undefined ? {} : { className })}
      {...(isAnimating === undefined ? {} : { isAnimating })}
      {...(isAnimating ? { caret: 'block' } : {})}
    >
      {content}
    </Streamdown>
  );
}
