import { cn } from 'cn';

import { isBlank } from '@sdk-it/spec/json.js';

import { MD } from '../api-doc/markdown.tsx';

export function Description(props: {
  description: string | undefined;
  varient?: 'sm' | 'default';
  className?: string;
}) {
  if (isBlank(props.description)) return null;
  return (
    <MD
      content={props.description}
      className={cn(
        'text-muted-foreground text-sm',
        props.varient === 'sm' ? 'text-xs' : 'text-sm',
        props.className,
      )}
    />
  );
}
