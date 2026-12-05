// Business rules every Payments SDK exports, written once and transpiled. They live in their own module: the
// definition and its middleware import them like any other TypeScript.

import { logic, t } from "@sdkloom/core";

/** The processing fee for an amount, the same in every language: 2.9% (3.9% outside the EU) plus 30, at least 50. */
export const feeCents = logic(
  "feeCents",
  { input: { amountCents: t.int(), country: t.string(), express: t.bool() }, returns: t.int(), doc: "The fee in cents for charging amountCents to a card from country." },
  (input) => {
    if (input.amountCents < 0) throw new Error("amountCents must not be negative");
    let rate = 0.029;
    if (input.country !== "DE" && input.country !== "FR" && input.country !== "NL") rate = 0.039;
    let fee = Math.ceil(input.amountCents * rate) + 30;
    if (input.express) fee += 100;
    return Math.max(fee, 50);
  },
);

/** A display label for an amount in cents, e.g. "EUR 12.05". */
export const formatAmount = logic("formatAmount", { input: { cents: t.int(), currency: t.string() }, returns: t.string() }, (input) => {
  const whole = Math.floor(input.cents / 100);
  const rest = input.cents % 100;
  return `${input.currency} ${whole}.${rest < 10 ? "0" : ""}${rest}`;
});

/** One logic function calling others: the fee for a standard charge, ready to show. */
export const feeLabel = logic(
  "feeLabel",
  { input: { amountCents: t.int(), country: t.string() }, returns: t.string(), doc: "The fee for a standard charge, e.g. \"fee: EUR 0.50\"." },
  (input) => "fee: " + formatAmount({ cents: feeCents({ amountCents: input.amountCents, country: input.country, express: false }), currency: "EUR" }),
);

/** The retry middleware waits this long before attempt n: 100 ms, then doubling. */
export const backoffMs = logic("backoffMs", { input: { attempt: t.int() }, returns: t.int() }, (input) => 100 * Math.floor(2 ** (input.attempt - 1)));
