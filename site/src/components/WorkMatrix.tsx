import { useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

const JOBS = ["Models and JSON", "HTTP, errors, timeouts", "Auth and retries", "Pagination and streaming", "Webhook verification", "Business logic", "Tests", "Docs and release"];
const LANGUAGES = ["TypeScript", "Python", "Java", "Go", "Rust", "C#"];

/** The jobs an SDK program repeats per language, by hand and with sdkloom. */
export function WorkMatrix() {
  const [mode, setMode] = useState<"hand" | "loom">("hand");
  return (
    <div className="space-y-4">
      <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(value) => value !== "" && setMode(value as "hand" | "loom")} aria-label="Show the work">
        <ToggleGroupItem value="hand" className="px-4">By hand</ToggleGroupItem>
        <ToggleGroupItem value="loom" className="px-4">With sdkloom</ToggleGroupItem>
      </ToggleGroup>
      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Job</TableHead>
              {LANGUAGES.map((language) => <TableHead key={language} className="text-center">{language}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {JOBS.map((job) => (
              <TableRow key={job}>
                <TableCell className="font-medium">{job}</TableCell>
                {LANGUAGES.map((language, index) => {
                  const label = mode === "hand" ? "by hand" : index === 0 ? "once" : "generated";
                  return (
                    <TableCell key={language} className="text-center">
                      <span className={cn("inline-block min-w-20 rounded-md px-2 py-1 text-xs font-medium transition-colors", label === "by hand" && "bg-warn-soft text-warn", label === "once" && "bg-brand text-brand-foreground", label === "generated" && "bg-good-soft text-good")}>{label}</span>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t px-4 py-3 text-sm">
          <span>Places you write and maintain code: <b className="text-lg tabular-nums">{mode === "hand" ? 48 : 8}</b></span>
          <span className="text-muted-foreground">{mode === "hand" ? "Each one has its own bugs, reviews and release." : "Written once in TypeScript; the other 40 are generated and tested."}</span>
        </div>
      </div>
    </div>
  );
}
