import { useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import type { Messages } from "@/i18n/en";

const LANGUAGES = ["TypeScript", "Python", "Java", "Go", "Rust", "C#"];

/** The jobs an SDK program repeats per language, by hand and with sdkloom. */
export function WorkMatrix({ t, numbers }: { readonly t: Messages["home"]["work"]; readonly numbers: string }) {
  const jobs = t.jobs;
  const handPlaces = jobs.length * LANGUAGES.length;
  const loomPlaces = jobs.length;
  const [mode, setMode] = useState<"hand" | "loom">("hand");
  return (
    <div className="space-y-4">
      <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(value) => value !== "" && setMode(value as "hand" | "loom")} aria-label={t.toggle}>
        <ToggleGroupItem value="hand" className="px-4">{t.hand}</ToggleGroupItem>
        <ToggleGroupItem value="loom" className="px-4">{t.loom}</ToggleGroupItem>
      </ToggleGroup>
      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t.job}</TableHead>
              {LANGUAGES.map((language) => <TableHead key={language} className="text-center">{language}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.map((job) => (
              <TableRow key={job}>
                <TableCell className="font-medium">{job}</TableCell>
                {LANGUAGES.map((language, index) => {
                  const kind = mode === "hand" ? "hand" : index === 0 ? "once" : "generated";
                  const label = kind === "hand" ? t.byHand : kind === "once" ? t.once : t.generated;
                  return (
                    <TableCell key={language} className="text-center">
                      <span className={cn("inline-block min-w-20 rounded-md px-2 py-1 text-xs font-medium transition-colors", kind === "hand" && "bg-warn-soft text-warn", kind === "once" && "bg-brand text-brand-foreground", kind === "generated" && "bg-good-soft text-good")}>{label}</span>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t px-4 py-3 text-sm">
          <span>{t.places} <b className="text-lg tabular-nums">{(mode === "hand" ? handPlaces : loomPlaces).toLocaleString(numbers)}</b></span>
          <span className="text-muted-foreground">{mode === "hand" ? t.handNote : t.loomNote.replace("{n}", (handPlaces - loomPlaces).toLocaleString(numbers))}</span>
        </div>
      </div>
    </div>
  );
}
