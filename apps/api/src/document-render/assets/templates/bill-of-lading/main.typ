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
// Data contract: see sample.json. Amounts are integer cents.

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
  [*Agreed pickup:* #d.bol.pickupWindow], [*Agreed delivery:* #d.bol.deliveryWindow],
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

== Origin signatures
#grid(
  columns: (auto, auto),
  column-gutter: 12pt,
  row-gutter: 10pt,
  field("shipper.origin.signature", "signature", label: "Shipper signature (origin)"),
  field("shipper.origin.date", "date", label: "Date", width: 1.3in),
  field("carrier.origin.signature", "signature", label: "Carrier representative (origin)", signer: "carrier"),
  field("carrier.origin.date", "date", label: "Date", width: 1.3in, signer: "carrier"),
)

#pagebreak()
= Household Goods Descriptive Inventory
#table(
  columns: (auto, 1fr, auto, auto),
  stroke: 0.4pt + luma(170),
  table.header(repeat: true, [*No.*], [*Article*], [*Room*], [*Condition at origin*]),
  ..d.inventory.map(i => (str(i.no), i.article, i.room, i.condition)).flatten(),
)
#v(8pt)
#field("inventory.shipper.ack", "signature", label: "Shipper acknowledges inventory at origin")
