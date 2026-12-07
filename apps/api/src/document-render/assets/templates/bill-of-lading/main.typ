// Bill of lading — LAYOUT FIXTURE, not a legal bill of lading.
//
// It exercises everything the real one needs (multi-page, a valuation choice
// group with initials, origin signature, an inventory attachment with a
// repeating header) so the e-sign field contract is proven before the legal
// content is written. Before this can be used with customers:
//   - the full 375.505(b) element list must be implemented and reviewed;
//   - the valuation statement must be the text "provided in the Surface
//     Transportation Board's released rates order" (375.505(b)(12)), sourced
//     from that order — it is a pending-text placeholder here;
//   - 375.505(f): destination signature stays on paper until in-person
//     signing ships (customer-portal plan D3).
//
// Field stages (plans/in-progress/esign.md E4): the customer portal signs only
// the `pre-move` fields (the valuation choice + initials and the 375.505(h)
// signature before loading). The origin signatures and the inventory
// acknowledgement are `stage: "origin"`: signed in person, on paper for now.
//
// Data contract: see sample.json and lib/document-kinds.ts. Amounts are
// integer cents. `bol.loadDate` (YYYY-MM-DD) drives the 3-day rule.

#import "pegasus/esign.typ": field
#import "pegasus/doc.typ": setup, money, pending-text, draft-banner

#let d = json(bytes(sys.inputs.data))

#show: setup.with(
  carrier: d.carrier.name,
  title: "Bill of Lading",
  reference: d.bol.number,
)

#draft-banner
#block(
  width: 100%,
  inset: 5pt,
  fill: rgb("#e0e7ff"),
  text(8pt, fill: rgb("#3730a3"))[*LAYOUT FIXTURE* — not a legal bill of lading.],
)

= Bill of Lading and Freight Bill

#grid(
  columns: (1fr, 1fr),
  column-gutter: 16pt,
  row-gutter: 4pt,
  [*Carrier:* #d.carrier.name \ USDOT #d.carrier.usdot],
  [*Bill of lading:* #d.bol.number \ *Order:* #d.order.number],
  [*Shipper:* #d.shipper.name \ #d.order.origin],
  [*Consignee / destination:* \ #d.order.destination],
  [*Agreed pickup:* #d.bol.loadDate#if d.bol.at("pickupWindow", default: none) != none [ (#d.bol.pickupWindow)]], [*Agreed delivery:* #d.bol.deliveryWindow],
)

== Valuation
#pending-text[the valuation statement provided in the Surface Transportation
Board's released rates order (49 CFR 375.505(b)(12)). Source the exact text
from the current STB order.]

#v(4pt)
Select one option:
#grid(
  columns: (auto, 1fr),
  column-gutter: 8pt,
  row-gutter: 8pt,
  align: horizon,
  field("valuation.fvp", "choice:valuation", width: 0.28in, height: 0.28in),
  [*Full Value Protection* — declared value #money(d.valuation.declaredValueCents).
    Valuation charge #money(d.valuation.fvpChargeCents).],
  field("valuation.released", "choice:valuation", width: 0.28in, height: 0.28in),
  [*Waiver of Full Value Protection* in favor of released value.],
)
#grid(
  columns: (auto, 1fr),
  column-gutter: 8pt,
  align: horizon,
  field("valuation.initials", "initials", label: "Initials", width: 0.9in, height: 0.4in),
  [Shipper's initials confirming the valuation selection.],
)

== Charges
#table(
  columns: (1fr, auto),
  stroke: 0.4pt + luma(170),
  table.header([*Charge*], [*Amount*]),
  ..d.charges.map(c => (c.description, align(right, money(c.amountCents)))).flatten(),
  [*Total*], align(right, [*#money(d.charges.map(c => c.amountCents).sum())*]),
)

== Before loading
#pending-text[the shipper's acknowledgement for signing the bill of lading at
least three days before loading, and the notice of the shipper's right to
cancel within those three days (49 CFR 375.505(h)).]
#v(4pt)
#grid(
  columns: (auto, auto),
  column-gutter: 12pt,
  row-gutter: 10pt,
  field("shipper.premove.signature", "signature", label: "Shipper signature (before loading)"),
  field("shipper.premove.date", "date", label: "Date", width: 1.3in),
)

== Origin signatures
#grid(
  columns: (auto, auto),
  column-gutter: 12pt,
  row-gutter: 10pt,
  field("shipper.origin.signature", "signature", label: "Shipper signature (origin)", stage: "origin"),
  field("shipper.origin.date", "date", label: "Date", width: 1.3in, stage: "origin"),
  field("carrier.origin.signature", "signature", label: "Carrier representative (origin)", signer: "carrier", stage: "origin"),
  field("carrier.origin.date", "date", label: "Date", width: 1.3in, signer: "carrier", stage: "origin"),
)

#pagebreak()
= Household Goods Descriptive Inventory
#let inventory = d.at("inventory", default: ())
#if inventory.len() > 0 {
  table(
    columns: (auto, 1fr, auto, auto),
    stroke: 0.4pt + luma(170),
    table.header(repeat: true, [*No.*], [*Article*], [*Room*], [*Condition at origin*]),
    ..inventory.map(i => (str(i.no), i.article, i.room, i.condition)).flatten(),
  )
} else [
  The descriptive inventory is prepared at origin, when the goods are loaded.
]
#v(8pt)
#field("inventory.shipper.ack", "signature", label: "Shipper acknowledges inventory at origin", stage: "origin")
