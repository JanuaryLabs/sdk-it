import { useRouteLoaderData } from 'react-router';

type RootLoaderData = Awaited<ReturnType<typeof import('./root.tsx').loader>>;

export function useRootData() {
  const data = useRouteLoaderData<RootLoaderData>('root');
  if (data === undefined) {
    throw new Error('The root route has no loader data: its loader failed.');
  }
  return data;
}
