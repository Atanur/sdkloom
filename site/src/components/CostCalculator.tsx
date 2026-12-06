import { useId, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

interface Field {
  readonly key: string;
  readonly label: string;
  readonly initial: string;
}

const GROUPS: readonly { readonly title: string; readonly fields: readonly Field[] }[] = [
  {
    title: "Your SDK",
    fields: [
      { key: "langs", label: "Languages (1–6)", initial: "6" },
      { key: "ops", label: "Operations", initial: "40" },
      { key: "changes", label: "API changes per month", initial: "4" },
      { key: "rate", label: "Cost per engineer hour ($)", initial: "100" },
    ],
  },
  {
    title: "By hand (assumptions)",
    fields: [
      { key: "handBase", label: "Foundation per language, hours", initial: "80" },
      { key: "handOp", label: "Hours per operation, per language", initial: "3" },
      { key: "handChange", label: "Hours per change, per language", initial: "2" },
    ],
  },
  {
    title: "With sdkloom (assumptions)",
    fields: [
      { key: "loomBase", label: "Setup and migration, hours", initial: "40" },
      { key: "loomOp", label: "Hours per operation", initial: "1" },
      { key: "loomChange", label: "Hours per change", initial: "1.5" },
    ],
  },
];

/** A number typed with either decimal mark; anything else counts as 0. */
function parse(text: string): number {
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

const hours = (value: number): string => `${Math.round(value).toLocaleString("en-US")} h`;

/** First-year engineering time by hand and with sdkloom, from assumptions the reader can change. */
export function CostCalculator() {
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(GROUPS.flatMap((group) => group.fields.map((field) => [field.key, field.initial]))));
  const v = (key: string): number => parse(values[key] ?? "");
  const langs = Math.min(6, Math.max(1, v("langs")));
  const hand = langs * (v("handBase") + v("ops") * v("handOp")) + 12 * v("changes") * langs * v("handChange");
  const loom = v("loomBase") + v("ops") * v("loomOp") + 12 * v("changes") * v("loomChange");
  const saved = hand - loom;
  const later = 12 * v("changes") * (langs * v("handChange") - v("loomChange"));
  const max = Math.max(hand, loom, 1);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardContent className="space-y-6">
          {GROUPS.map((group) => (
            <fieldset key={group.title} className="space-y-2.5">
              <legend className="mb-2 text-sm font-semibold">{group.title}</legend>
              {group.fields.map((field) => (
                <div key={field.key} className="grid grid-cols-[1fr_6.5rem] items-center gap-3">
                  <Label htmlFor={`${id}-${field.key}`} className="font-normal text-muted-foreground">{field.label}</Label>
                  <Input
                    id={`${id}-${field.key}`}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    className="text-right tabular-nums"
                    value={values[field.key]}
                    onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                  />
                </div>
              ))}
            </fieldset>
          ))}
        </CardContent>
      </Card>
      <Card aria-live="polite">
        <CardHeader>
          <CardDescription>First-year engineering time saved</CardDescription>
          <CardTitle className="text-4xl font-bold tracking-tight text-brand tabular-nums sm:text-5xl">{saved >= 0 ? hours(saved) : `−${hours(-saved)}`}</CardTitle>
          <CardDescription>{saved >= 0 ? `about $${Math.round(saved * v("rate")).toLocaleString("en-US")} at your hourly cost` : "sdkloom costs more with these numbers"}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2.5 text-sm">
            {[
              { label: "By hand", value: hand, className: "bg-warn-soft text-warn" },
              { label: "With sdkloom", value: loom, className: "bg-brand text-brand-foreground" },
            ].map((bar) => (
              <div key={bar.label} className="grid grid-cols-[6.5rem_1fr] items-center gap-3">
                <span className="text-muted-foreground">{bar.label}</span>
                <div className={`flex h-8 min-w-fit items-center rounded-md px-3 text-xs font-semibold whitespace-nowrap tabular-nums transition-[width] duration-300 ${bar.className}`} style={{ width: `${(100 * bar.value) / max}%` }}>
                  {hours(bar.value)}
                </div>
              </div>
            ))}
          </div>
          <Separator />
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Each later year</dt>
            <dd className="font-semibold tabular-nums">{later >= 0 ? `${hours(later)} saved` : `${hours(-later)} more`}</dd>
            <dt className="text-muted-foreground">Adding a language</dt>
            <dd className="font-semibold tabular-nums">{hours(v("handBase") + v("ops") * v("handOp"))} by hand · a config line with sdkloom</dd>
          </dl>
          <p className="border-t border-dashed pt-4 text-xs leading-relaxed text-muted-foreground">
            An estimate, not a measurement. By hand: languages × (foundation + operations × hours) + 12 × changes × languages × hours. With sdkloom: setup + operations × hours + 12 × changes × hours, once for all languages. The foundation is HTTP, errors, auth, retries, pagination, tests and a release pipeline. Replace the defaults with your own numbers.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
