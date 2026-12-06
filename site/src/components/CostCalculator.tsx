import { useId, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import type { Messages } from "@/i18n/en";

/** The field keys, in the order of the labels in the messages: three groups. */
const GROUPS: readonly { readonly keys: readonly string[]; readonly initial: readonly string[] }[] = [
  { keys: ["langs", "ops", "changes", "rate"], initial: ["6", "40", "4", "100"] },
  { keys: ["handBase", "handOp", "handChange"], initial: ["80", "3", "2"] },
  { keys: ["loomBase", "loomOp", "loomChange"], initial: ["40", "1", "1.5"] },
];

/** A number typed with either decimal mark; anything else counts as 0. */
function parse(text: string): number {
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}


/** First-year engineering time by hand and with sdkloom, from assumptions the reader can change. */
export function CostCalculator({ t, numbers }: { readonly t: Messages["home"]["calc"]; readonly numbers: string }) {
  const id = useId();
  const hours = (value: number): string => t.hoursUnit.replace("{n}", Math.round(value).toLocaleString(numbers));
  const money = (value: number): string => `$${Math.round(value).toLocaleString(numbers)}`;
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(GROUPS.flatMap((group) => group.keys.map((key, index) => [key, group.initial[index] ?? ""]))));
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
          {GROUPS.map((group, groupIndex) => (
            <fieldset key={t.groups[groupIndex]?.title} className="space-y-2.5">
              <legend className="mb-2 text-sm font-semibold">{t.groups[groupIndex]?.title}</legend>
              {group.keys.map((key, fieldIndex) => (
                <div key={key} className="grid grid-cols-[1fr_6.5rem] items-center gap-3">
                  <Label htmlFor={`${id}-${key}`} className="font-normal text-muted-foreground">{t.groups[groupIndex]?.fields[fieldIndex]}</Label>
                  <Input
                    id={`${id}-${key}`}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    className="text-right tabular-nums"
                    value={values[key]}
                    onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
                  />
                </div>
              ))}
            </fieldset>
          ))}
        </CardContent>
      </Card>
      <Card aria-live="polite">
        <CardHeader>
          <CardDescription>{t.saved}</CardDescription>
          <CardTitle className="text-4xl font-bold tracking-tight text-brand tabular-nums sm:text-5xl">{saved >= 0 ? hours(saved) : `−${hours(-saved)}`}</CardTitle>
          <CardDescription>{saved >= 0 ? t.about.replace("{amount}", money(saved * v("rate"))) : t.worse}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2.5 text-sm">
            {[
              { label: t.byHand, value: hand, className: "bg-warn-soft text-warn" },
              { label: t.withLoom, value: loom, className: "bg-brand text-brand-foreground" },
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
            <dt className="text-muted-foreground">{t.later}</dt>
            <dd className="font-semibold tabular-nums">{later >= 0 ? t.laterSaved.replace("{hours}", hours(later)) : t.laterMore.replace("{hours}", hours(-later))}</dd>
            <dt className="text-muted-foreground">{t.adding}</dt>
            <dd className="font-semibold tabular-nums">{t.addingValue.replace("{hours}", hours(v("handBase") + v("ops") * v("handOp")))}</dd>
          </dl>
          <p className="border-t border-dashed pt-4 text-xs leading-relaxed text-muted-foreground">
            {t.note}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
