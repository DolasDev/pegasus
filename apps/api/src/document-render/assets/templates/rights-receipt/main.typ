// Receipt for the FMCSA consumer publications — 49 CFR 375.213(f).
//
// When the shipper chooses to read the publications through a hyperlink
// instead of a paper copy, the carrier must obtain a signed, dated receipt
// that names the publication(s) received and verifies the shipper's
// agreement to access them on the internet; keep it 1 year from signing.
// Publication titles are verbatim from 375.213(a). The connecting sentences
// are Pegasus drafting — counsel review pending (draft-banner).
//
// Data contract: see sample.json.

#import "pegasus/esign.typ": field
#import "pegasus/doc.typ": setup, draft-banner

#let d = json(bytes(sys.inputs.data))

#show: setup.with(
  carrier: d.carrier.name,
  title: "Receipt for Consumer Protection Publications",
  reference: "Order " + d.order.number,
)

#draft-banner

= Receipt for Federal Consumer Protection Publications

*Carrier:* #d.carrier.name #h(1em) USDOT #d.carrier.usdot \
*Shipper:* #d.shipper.name \
*Order:* #d.order.number

#v(6pt)
I, the individual shipper named above, received the following publications
required by federal law (49 CFR 375.213):

#let pubs = (
  (
    key: "readyToMove",
    title: "Ready to Move?—Tips for a Successful Interstate Move",
  ),
  (
    key: "yourRights",
    title: "Your Rights and Responsibilities When You Move",
  ),
)
#for p in pubs [
  - #if d.publications.at(p.key) [☑] else [☐] _#p.title _ \
    #text(8pt, fill: luma(90))[#d.links.at(p.key)]
]

#v(6pt)
I agree to access the federal consumer protection information listed above
on the internet, at the links shown, instead of receiving paper copies.

#grid(
  columns: (auto, 1fr),
  column-gutter: 8pt,
  align: horizon,
  field("agreement.initials", "initials", label: "Initials", width: 0.9in, height: 0.4in),
  [Shipper's initials confirming the agreement to access the publications online.],
)

#v(14pt)
#grid(
  columns: (auto, auto),
  column-gutter: 12pt,
  field("shipper.signature", "signature", label: "Shipper signature"),
  field("shipper.date", "date", label: "Date", width: 1.3in),
)
#text(8pt, fill: luma(90))[#d.shipper.name]
