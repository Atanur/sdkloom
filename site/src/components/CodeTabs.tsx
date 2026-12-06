import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface CodeTab {
  readonly value: string;
  readonly label: string;
  readonly color?: string;
  /** Highlighted at build time from code in this repository. */
  readonly html: string;
}

/** Generated code per language, one tab each. */
export function CodeTabs({ tabs, caption }: { readonly tabs: readonly CodeTab[]; readonly caption: string }) {
  return (
    <Tabs defaultValue={tabs[0]?.value} className="w-full min-w-0">
      <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="flex-none gap-2 px-2.5">
            {tab.color !== undefined && <span className="size-2 rounded-full" style={{ background: tab.color }} aria-hidden="true" />}
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} forceMount className="mt-2 min-w-0 data-[state=inactive]:hidden">
          <div className="code-block overflow-hidden rounded-xl border bg-muted/40" dangerouslySetInnerHTML={{ __html: tab.html }} />
        </TabsContent>
      ))}
      {caption !== "" && <p className="mt-2 text-xs text-muted-foreground">{caption}</p>}
    </Tabs>
  );
}
