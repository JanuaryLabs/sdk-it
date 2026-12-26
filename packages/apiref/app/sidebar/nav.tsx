import {
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '@zukhruf/shadcn';
import { cn } from 'cn';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { NavLink, useParams } from 'react-router';
import { titlecase } from 'stringcase';

import { isEmpty } from '@sdk-it/core/utils.js';
import type { CategoryItem, NavItem, SidebarData } from '@sdk-it/spec';

import { useRootData } from '../use-root-data.tsx';

// The server renders without the page origin, so a url resolves against a host
// that no real url names (RFC 6761 .invalid), the same on server and client.
const pageHost = 'apiref.invalid';

const isExternalUrl = (url: string): boolean => {
  const resolved = URL.parse(url, `https://${pageHost}/`);
  return (
    (resolved?.protocol === 'http:' || resolved?.protocol === 'https:') &&
    resolved.host !== pageHost
  );
};

export function SidebarItem({ item }: { item: NavItem }) {
  const params = useParams();
  const [activeGroup, setActiveGroup] = useState(params.group ?? '');
  const [activeOperationId, setActiveOperationId] = useState(
    params.operationId ?? '',
  );
  const { operationsMap } = useRootData();
  return (
    <Collapsible
      render={<SidebarMenuItem />}
      defaultOpen={activeGroup === item.id}
      className="group/collapsible"
    >
      {!isEmpty(item.url) &&
        (isExternalUrl(item.url) ? (
          <NavLink
            to={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="no-underline"
          >
            <SidebarMenuButton
              className="text-muted-foreground hover:text-foreground flex items-center justify-between p-2 text-sm font-normal"
              size={'default'}
              tooltip={item.title}
            >
              <span className="truncate">{titlecase(item.title)}</span>
              <ExternalLink />
            </SidebarMenuButton>
          </NavLink>
        ) : (
          <NavLink to={item.url} end={item.url === '/'}>
            <SidebarMenuButton
              className="flex items-center justify-between p-2 text-sm font-normal"
              size={'default'}
              tooltip={item.title}
            >
              <span>{titlecase(item.title)}</span>
            </SidebarMenuButton>
          </NavLink>
        ))}
      {item.items && item.items.length > 0 ? (
        <>
          <CollapsibleTrigger
            render={
              <SidebarMenuButton
                className="flex items-center justify-between p-2 text-sm font-normal"
                size={'default'}
                tooltip={item.title}
              />
            }
          >
            <span>{titlecase(item.title)}</span>
            <ChevronRight className="transition-transform duration-200 group-data-open/collapsible:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub className="mx-2 gap-0">
              {item.items.map((subItem) => {
                const subOperation = operationsMap[subItem.id];
                return (
                  <SidebarMenuSubItem key={subItem.title}>
                    <SidebarMenuSubButton
                      isActive={activeOperationId === subItem.id}
                      size="md"
                      className="h-8 data-active:font-medium"
                      render={
                        <NavLink
                          to={import.meta.env.BASE_URL + subItem.url}
                          onClick={(e) => {
                            setActiveGroup(item.id);
                            setActiveOperationId(subItem.id);
                            e.preventDefault();
                            window.history.replaceState(
                              null,
                              '',
                              `${import.meta.env.BASE_URL}${subItem.url}`,
                            );
                            const element = document.getElementById(subItem.id);
                            if (element) {
                              element.scrollIntoView({
                                behavior: 'instant',
                                block: 'start',
                                inline: 'nearest',
                              });
                            }
                          }}
                        />
                      }
                    >
                      {subOperation && (
                        <Badge
                          variant={'ghost'}
                          className="min-w-8 px-0 hover:bg-transparent"
                        >
                          <code className="uppercase">
                            {subOperation.entry.method === 'delete'
                              ? 'DEL'
                              : subOperation.entry.method}
                          </code>
                        </Badge>
                      )}
                      <span>{subItem.title}</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                );
              })}
            </SidebarMenuSub>
          </CollapsibleContent>
        </>
      ) : null}
    </Collapsible>
  );
}

export function CategoryNav({ category }: { category: CategoryItem }) {
  return (
    <SidebarGroup className={cn('py-0', 'mt-4')}>
      <SidebarGroupLabel
        className={cn(
          'text-foreground text-xs font-semibold uppercase',
          !category.category && 'h-auto',
        )}
      >
        {category.category}
      </SidebarGroupLabel>
      <SidebarMenu className="gap-0">
        {category.items.map((item) => (
          <SidebarItem key={item.title} item={item} />
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}

export function NavMain({ items }: { items: SidebarData }) {
  if (isEmpty(items)) return null;
  return items.map((category) => (
    <CategoryNav key={category.category} category={category} />
  ));
  // return items.length === 1 ? (
  //   <SidebarMenu className="gap-0">
  //     {items[0].items.map((item) => (
  //       <SidebarItem key={item.title} item={item} />
  //     ))}
  //   </SidebarMenu>
  // ) : (
  //   items.map((category) => (
  //     <CategoryNav key={category.category} category={category} />
  //   ))
  // );
}
