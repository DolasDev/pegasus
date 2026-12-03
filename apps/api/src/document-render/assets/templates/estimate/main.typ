// Written estimate — 49 CFR 375.401 (all), 375.403 (binding), 375.405 (non-binding).
//
// What the regulation requires on the face (read on LII 2026-12-03, amended
// through 88 FR 80180; re-check eCFR):
//   - binding or non-binding label (401(b))
//   - forms of payment accepted at delivery (401(c))
//   - volume-based estimates: the volume-to-weight conversion formula and that
//     final charges follow actual weight and services, subject to the 110%
//     rule at delivery (401(e))
//   - the STB liability election notice from the released-rates order (401(g))
//     -> TEXT PENDING: not reproduced from memory
//   - signed by BOTH carrier and shipper; dated copy to the shipper (401(h))
//   - binding: binds both parties; charges apply only to the services listed
//     (403(a)(4)); describes the shipment and every service (403(a)(5))
//   - non-binding: not binding on the carrier, charges are approximate, the
//     shipper will not be required to pay more than 110% at delivery
//     (405(b)(5)); final charges follow the tariff and may exceed the
//     estimate (405(b)(2)); describes the whole shipment and every service
//     (405(b)(6))
// The regulation prescribes none of these statements word-for-word; the
// sentences below are Pegasus drafting — counsel review pending.
//
// Data contract: see sample.json. Amounts are integer cents.

#import "pegasus/esign.typ": field
#import "pegasus/doc.typ": setup, money, pending-text, draft-banner

#let d = json(bytes(sys.inputs.data))
#let e = d.estimate
#assert(e.type in ("binding", "non-binding"), message: "estimate.type must be binding or non-binding")
#assert(e.basis in ("weight", "volume"), message: "estimate.basis must be weight or volume")
#let binding = e.type == "binding"

#show: setup.with(
  carrier: d.carrier.name,
  title: if binding { "Binding Estimate" } else { "Non-Binding Estimate" },
  reference: "Estimate " + e.number,
)

#draft-banner

= #if binding [BINDING ESTIMATE] else [NON-BINDING ESTIMATE]

#grid(
  columns: (1fr, 1fr),
  column-gutter: 16pt,
  row-gutter: 4pt,
  [*Carrier:* #d.carrier.name \ USDOT #d.carrier.usdot #if "mc" in d.carrier [· MC #d.carrier.mc]],
  [*Estimate:* #e.number \ *Date:* #e.date],
  [*Shipper:* #d.shipper.name \ #d.shipper.phone],
  [*Order:* #d.order.number \ *Requested pickup:* #d.order.pickupDate],
  [*Origin:* #d.order.origin], [*Destination:* #d.order.destination],
)

#v(4pt)
#if binding [
  This is a *binding estimate*. It binds both the carrier and the shipper.
  The charges below apply only to the services specifically listed in this
  estimate.
] else [
  This is a *non-binding estimate*. It is not binding on the carrier. The
  charges below are approximate charges for the services listed. Your final
  charges will be those in the carrier's applicable tariff and may be more
  than this estimate, but *you will not be required to pay more than 110
  percent of this estimate at delivery*.
]

#if e.surveyWaived [
  _The physical survey of the household goods was waived by the shipper in
  writing; the signed waiver is an addendum to the bill of lading._
] else [
  This estimate is based on a physical survey of the household goods on
  #e.surveyDate.
]

== Shipment
#if e.basis == "weight" [
  Estimated weight: *#e.estimatedWeightLbs lbs*
] else [
  Estimated volume: *#e.estimatedCubicFeet cu ft*, converted to weight at
  *#e.conversion.lbsPerCubicFoot lbs per cubic foot* (#e.estimatedWeightLbs lbs).
  Final charges will be based on the actual weight of the shipment and the
  services performed, subject to the 110 percent rule at delivery.
]

#if "articles" in e and e.articles.len() > 0 [
  #text(8.5pt)[Articles: #e.articles.join(", ")]
]

== Services and charges
#table(
  columns: (1fr, auto),
  stroke: 0.4pt + luma(170),
  table.header([*Service*], [*Charge*]),
  ..e.lines.map(l => (l.description, align(right, money(l.amountCents)))).flatten(),
  [*Total estimated charges*], align(right, [*#money(e.totalCents)*]),
)
#if not binding [
  // 110% caps collection at delivery for the services estimated here; extra
  // services requested after the bill of lading may be due in full
  // (375.405(b)(10)), so this is not labelled a maximum.
  #text(8.5pt)[110% of this estimate: *#money(calc.quo(e.totalCents * 11, 10))*]
]

== Payment at delivery
Forms of payment accepted at delivery: #e.paymentForms.join(", ").

== Liability
#pending-text[the liability election notice from the Surface Transportation
Board's released-rates order (49 CFR 375.401(g)). Source the exact text from
the current STB order.]

== Signatures
Both the carrier and the shipper must sign this estimate. The shipper receives
a dated copy when it is signed.

#v(6pt)
#grid(
  columns: (auto, auto),
  column-gutter: 12pt,
  row-gutter: 10pt,
  field("shipper.signature", "signature", label: "Shipper signature"),
  field("shipper.date", "date", label: "Date", width: 1.3in),
  field("carrier.signature", "signature", label: "Carrier representative", signer: "carrier"),
  field("carrier.date", "date", label: "Date", width: 1.3in, signer: "carrier"),
)
