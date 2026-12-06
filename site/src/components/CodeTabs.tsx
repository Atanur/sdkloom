import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface CodeTab {
  readonly value: string;
  readonly label: string;
  readonly color: string;
  /** Highlighted at build time from code in this repository. */
  readonly html: string;
}

/** Generated code per language, one tab each. */
export function CodeTabs({ tabs, caption }: { readonly tabs: readonly CodeTab[]; readonly caption: string }) {
  return (
    <Tabs defaultValue={tabs[0]?.value} className="w-full min-w-0">
      <TabsList className="h-auto flex-wrap">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="gap-2">
            <span className="size-2 rounded-full" style={{ background: tab.color }} aria-hidden="true" />
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} forceMount className="data-[state=inactive]:hidden">
          <div className="code-block overflow-hidden rounded-xl border bg-muted/40" dangerouslySetInnerHTML={{ __html: tab.html }} />
        </TabsContent>
      ))}
      <p className="mt-2 text-xs text-muted-foreground">{caption}</p>
    </Tabs>
  );
}
