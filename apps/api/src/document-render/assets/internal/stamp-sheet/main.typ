// Stamp sheet (customer portal Phase 2b; plans/completed/esign.md E8).
//
// Not a tenant template: the renderer compiles this with data it builds
// itself (document-render/stamp.ts). The output is
//   1. one page per stamped field, sized EXACTLY to the field's box, holding
//      just the value (signature, initials, date/text or a tick); pdf-lib
//      overlays each onto the original document at that box; then
//   2. the completion certificate pages, appended to the signed document.
// The page count of part 1 is the number of stamps, in order.

#let d = json(bytes(sys.inputs.data))
#let script = "Great Vibes"
#let body-font = "DejaVu Sans"
#set text(font: body-font, fallback: false)

// Scale `content` down (never up) so it fits w x h.
#let fit(w, h, content) = context {
  let m = measure(content)
  let s = calc.min(1.0, if m.width > 0pt { w / m.width } else { 1.0 }, if m.height > 0pt { h / m.height } else { 1.0 })
  box(width: w, height: h, align(left + horizon, scale(s * 100%, origin: left + horizon, reflow: true, content)))
}

// Characters Great Vibes lacks fall back to DejaVu Sans (both are bundled).
#let script-text(w, h, t) = fit(w, h, text(font: (script, body-font), size: h * 0.62, fill: rgb("#0b2a6f"), t))

#let drawn(w, h, a) = {
  // Fit the canvas (aspect = width / height) inside the box, keeping its shape.
  let cw = calc.min(w, h * a.aspect)
  let ch = cw / a.aspect
  box(width: w, height: h, align(left + horizon, box(width: cw, height: ch, {
    for s in a.strokes {
      let first = s.at(0)
      let rest = s.slice(1)
      let pts = if rest.len() == 0 { (first,) } else { rest }
      place(top + left, curve(
        stroke: (paint: rgb("#0b2a6f"), thickness: calc.max(0.9pt, ch * 0.045), cap: "round", join: "round"),
        curve.move((first.at(0) * cw, first.at(1) * ch)),
        ..pts.map(p => curve.line((p.at(0) * cw + 0.01pt, p.at(1) * ch))),
      ))
    }
  })))
}

#let tick(w, h) = {
  let s = calc.min(w, h)
  box(width: w, height: h, align(center + horizon, box(width: s, height: s, place(top + left, curve(
    stroke: (paint: rgb("#0b2a6f"), thickness: s * 0.12, cap: "round", join: "round"),
    curve.move((s * 0.18, s * 0.55)),
    curve.line((s * 0.42, s * 0.78)),
    curve.line((s * 0.84, s * 0.22)),
  )))))
}

#for st in d.stamps {
  let w = st.w * 1pt
  let h = st.h * 1pt
  // A 1.5pt inset keeps the value off the drawn box's stroke; `top` skips the
  // box's printed label.
  let top = st.at("top", default: 0) * 1pt
  let iw = calc.max(1pt, w - 3pt)
  let ih = calc.max(1pt, h - 3pt - top)
  page(width: w, height: h, margin: (x: 1.5pt, bottom: 1.5pt, top: 1.5pt + top), {
    if st.kind == "signature" {
      if d.adoption.method == "typed" { script-text(iw, ih, d.adoption.name) } else { drawn(iw, ih, d.adoption) }
    } else if st.kind == "initials" {
      script-text(iw, ih, st.text)
    } else if st.kind == "text" {
      fit(iw, ih, text(size: calc.min(11pt, ih * 0.6), st.text))
    } else if st.kind == "tick" {
      tick(iw, ih)
    }
  })
}

// ── Completion certificate ─────────────────────────────────────────────────
#let c = d.certificate
#set page(paper: "us-letter", margin: (x: 0.7in, y: 0.7in), header: align(right, text(7pt, fill: luma(110))[Certificate of completion · #c.documentId]))
#set text(size: 9pt)
#set par(justify: false)

#block(fill: rgb("#fff4d6"), inset: 6pt, width: 100%, text(8pt)[*DRAFT TEMPLATE — wording pending counsel review.*])
#v(4pt)
#text(16pt, weight: "bold")[Certificate of completion]
#v(2pt)
#text(10pt)[#c.documentTitle · #c.company]

#let row(k, v) = (text(weight: "bold", k), v)
#table(
  columns: (auto, 1fr),
  stroke: 0.4pt + luma(180),
  inset: 5pt,
  ..row([Document ID], raw(c.documentId)),
  ..row([Signing record ID], raw(c.signingRecordId)),
  ..row([Original document SHA-256], text(7.5pt, raw(c.originalSha256))),
  ..row([Signed by], [#c.signer.name (#c.signers.join(", ") only)]),
  // Only when they differ (the API compares them ignoring case and punctuation).
  ..if c.at("printedName", default: none) != none {
    row([Name printed on the document], [#c.printedName #text(fill: rgb("#8a4b00"))[— differs from the verified signer above]])
  } else { () },
  ..row([Identity verified by], [one-time code sent by #c.signer.verifiedBy to #c.signer.verifiedTo]),
  ..row([Consent to electronic records], [#c.consent.version, accepted #c.consent.acceptedAt \ disclosure SHA-256 #text(7.5pt, raw(c.consent.textSha256))]),
  ..row([Signature], if c.adoptionMethod == "typed" [typed name, shown in a script font] else [drawn by the signer]),
  ..row([Signed at], c.signedAt),
)

#if c.notCompleted.len() > 0 [
  #v(4pt)
  *Not completed by this signing.* These fields are completed by other parties or in person, so this document is not fully executed by this signature alone: #c.notCompleted.join("; ").
]

#v(4pt)
*Signed document integrity.* The SHA-256 of this signed file is recorded with the signing record (it cannot be printed inside the file it describes). Any change to the file changes that hash.

#v(6pt)
#text(11pt, weight: "bold")[Audit trail]
#table(
  columns: (auto, auto, auto, 1fr),
  stroke: 0.4pt + luma(180),
  inset: 4pt,
  table.header([*Time (UTC)*], [*Event*], [*IP*], [*User agent*]),
  ..c.events.map(e => (e.at, e.action, if e.ip == none [—] else { e.ip }, text(7pt, if e.userAgent == none [—] else { e.userAgent }))).flatten(),
)
