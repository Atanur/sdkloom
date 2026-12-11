// Starter: paginated — a read-heavy API whose lists come in pages: a cursor-paginated list and an offset-paginated one.
// SDKs get each page and an iterator over every item. Authentication is an API key in a header.
// Written by `sdkloom init --template paginated`. This file is yours: match the page fields to what your API returns.
// @recipes apiKeyHeader, retry

import { get, model, page, sdk, t } from "@sdkloom/core";
import { apiKeyHeader } from "./recipes/apiKeyHeader.ts";
import { retry } from "./recipes/retry.ts";

const Order = model("Order", { id: t.string({ doc: "Order id." }), totalCents: t.int({ doc: "Total in cents." }), status: t.enum(["open", "paid", "cancelled"]) }, { doc: "One order." });

const OrderPage = model(
  "OrderPage",
  {
    items: t.list(Order),
    nextCursor: t.optional(t.nullable(t.string({ doc: "Pass to listOrders to get the next page; null on the last page." }))),
  },
  { doc: "A page of orders." },
);

const Event = model("Event", { id: t.string(), type: t.string({ doc: "What happened, such as order.paid." }) }, { doc: "One account event." });
const EventPage = model("EventPage", { events: t.list(Event) }, { doc: "A page of events." });

export default sdk("Orders", {
  doc: "Read orders and account events, one page at a time.",
  servers: { production: "https://api.example.com/v1" },
  use: [apiKeyHeader, retry],
  operations: {
    listOrders: get("/orders", {
      query: { limit: t.optional(t.int({ doc: "At most this many orders per page." })), cursor: t.optional(t.string()) },
      returns: OrderPage,
      paginate: page.cursor({ items: "items", next: "nextCursor", param: "cursor" }),
      doc: "Lists orders, newest first.",
    }),
    listEvents: get("/events", {
      query: { limit: t.optional(t.int({ doc: "At most this many events per page." })), offset: t.optional(t.int({ doc: "Events to skip." })) },
      returns: EventPage,
      paginate: page.offset({ items: "events", param: "offset", limit: "limit" }),
      doc: "Lists account events, oldest first.",
    }),
  },
});
