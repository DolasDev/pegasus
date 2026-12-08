// Pegasus e-sign stdlib. Every compile workspace gets this file at
// `pegasus/esign.typ`; templates import it with
//
//   #import "pegasus/esign.typ": field
//
// `field` draws a box AND records where it landed, so the customer portal can
// overlay a signature, initials, date, text or choice input on the PDF without
// guessing. The record is a `metadata` element labelled <esign>; the renderer
// reads every one with `query(<esign>)`.
//
// Coordinate contract (see EsignField in apps/api/src/document-render/contract.ts):
//   unit   = PostScript point (1/72 in)
//   origin = TOP-LEFT corner of the page; y grows DOWN (Typst's own frame).
//            pdf-lib and PDF user space are bottom-left: y_pdf = pageHeight - y - h.
//   page   = 1-based physical page number.
//   x, y   = top-left corner of the drawn box, including its stroke.

#let field-kinds = ("signature", "initials", "date", "text")
// Who completes the field. The customer portal shows only "shipper" fields;
// "carrier" fields are completed by the tenant's representative.
#let field-signers = ("shipper", "carrier")
// When the field is completed. "pre-move" fields are signed remotely in the
// customer portal; "origin" and "destination" fields are signed in person.
#let field-stages = ("pre-move", "origin", "destination")

#let field(
  id,
  kind,
  label: none,
  required: true,
  signer: "shipper",
  stage: "pre-move",
  width: 2.6in,
  height: 0.45in,
) = {
  assert(type(id) == str and id.len() > 0, message: "esign field id must be a non-empty string")
  assert(
    type(kind) == str and (kind in field-kinds or (kind.starts-with("choice:") and kind.len() > 7)),
    message: "esign field kind must be one of " + field-kinds.join(", ") + " or choice:<group>, got " + repr(kind),
  )
  assert(
    signer in field-signers,
    message: "esign field signer must be one of " + field-signers.join(", ") + ", got " + repr(signer),
  )
  assert(
    stage in field-stages,
    message: "esign field stage must be one of " + field-stages.join(", ") + ", got " + repr(stage),
  )
  let shown = if label == none { "" } else { label }
  box(width: width, height: height, stroke: 0.6pt + luma(120), {
    // `place` at the box's top-left pins the metadata to the box origin, so the
    // recorded position is the box corner whatever the surrounding layout
    // (inline, grid cell, table cell, after a page break).
    place(top + left, context {
      let p = here().position()
      [#metadata((
          id: id,
          kind: kind,
          label: shown,
          required: required,
          signer: signer,
          stage: stage,
          page: p.page,
          x: p.x.pt(),
          y: p.y.pt(),
          w: width.pt(),
          h: height.pt(),
          pageWidth: page.width.pt(),
          pageHeight: page.height.pt(),
        )) <esign>]
    })
    // Pinned top-left, not flowed: a box inherits the surrounding alignment
    // (e.g. `grid(align: horizon)`), which would centre the label right where
    // the signed copy stamps the value. The stamp keeps the top 11pt clear.
    place(top + left, pad(3pt, text(7pt, fill: luma(100), shown)))
  })
}
