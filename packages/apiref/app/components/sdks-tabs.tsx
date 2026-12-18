import {
  ScrollArea,
  ScrollBar,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@zukhruf/shadcn';
import { cn } from 'cn';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { BiLogoTypescript } from 'react-icons/bi';
import { SiAiohttp } from 'react-icons/si';

import type { SnippetLanguage } from '../api-doc/types.ts';

interface SdkTab {
  name: string;
  value: SnippetLanguage;
  content: ReactNode;
}

function firstTab(tabs: SdkTab[]): SdkTab {
  const [first] = tabs;
  if (!first) {
    throw new Error('A tab list needs at least one tab.');
  }
  return first;
}

const langIconMap: Record<SnippetLanguage, ReactNode> = {
  TypeScript: <BiLogoTypescript size={20} />,
  CURL: <SiAiohttp size={20} />,
};

export function EditorTabs({
  tabs,
  className,
}: {
  className?: string;
  tabs: SdkTab[];
}) {
  const [activeLanguage, setActiveLanguage] = useState(
    () => firstTab(tabs).value,
  );
  return (
    <Tabs value={activeLanguage} onValueChange={setActiveLanguage}>
      <ScrollArea>
        <TabsList
          variant="line"
          className={cn(
            'bg-background h-auto w-full justify-start -space-x-px rounded-none p-0 rtl:space-x-reverse',
            className,
          )}
        >
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.value}
              value={tab.value}
              className="data-active:after:bg-primary relative gap-x-1 overflow-hidden rounded-none py-2 after:pointer-events-none after:absolute after:inset-x-0 after:h-0.5 group-data-horizontal/tabs:after:bottom-0 data-active:bg-inherit data-active:shadow-none dark:text-white dark:data-active:text-[#99FFE4]"
            >
              {langIconMap[tab.value]}
              <code className="text-xs">{tab.name}</code>
            </TabsTrigger>
          ))}
        </TabsList>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
      {tabs.map((tab) => (
        <TabsContent
          className="mt-0 rounded-b border border-t-0 text-sm"
          key={tab.value}
          value={tab.value}
        >
          {tab.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
