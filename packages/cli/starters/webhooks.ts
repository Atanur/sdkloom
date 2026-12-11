// Starter: webhooks — an API that calls you back: one operation to subscribe and the signed event it then sends. SDKs
// get a verifier that checks the signature (Standard Webhooks: HMAC-SHA256 over id, timestamp and body) and decodes the
// event. Written by `sdkloom init --template webhooks`. This file is yours: change the signature to how your API signs.
// @recipes bearer

import { hmacSignature, model, post, sdk, t, webhook } from "@sdkloom/core";
import { bearer } from "./recipes/bearer.ts";

const Subscription = model("Subscription", { id: t.string(), url: t.string({ doc: "Where events are sent." }), events: t.list(t.string()) }, { doc: "A webhook subscription." });
const NewSubscription = model("NewSubscription", { url: t.string(), events: t.list(t.string({ doc: "Event types, such as order.paid." })) });

const Event = model(
  "Event",
  {
    id: t.string({ doc: "Event id; the same event can arrive more than once." }),
    type: t.string({ doc: "What happened, such as order.paid." }),
    data: t.map(t.string(), { doc: "The event's details." }),
  },
  { doc: "An event the API sends to your endpoint." },
);

export default sdk("Notifications", {
  doc: "Subscribe to events and verify the webhooks that deliver them.",
  servers: { production: "https://api.example.com/v1" },
  use: [bearer],
  webhooks: {
    events: webhook({
      payload: Event,
      doc: "Sent for every event a subscription names. Signed as Standard Webhooks describes.",
      signature: hmacSignature({
        header: "webhook-signature",
        encoding: "base64",
        prefix: "v1,",
        separator: " ",
        signed: "{webhook-id}.{webhook-timestamp}.{body}",
        timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
        secret: "base64",
        secretPrefix: "whsec_",
      }),
    }),
  },
  operations: {
    createSubscription: post("/subscriptions", { body: NewSubscription, returns: Subscription, doc: "Starts sending events to a URL." }),
  },
});
