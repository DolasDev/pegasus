// Pegasus document helpers shared by platform templates (and available to
// tenant templates): page setup, money formatting, and markers for wording
// that is not final.
//
//   #import "pegasus/doc.typ": setup, money, pending-text, draft-banner

// Letter page, DejaVu Sans, a running header naming the carrier and the
// document, and "Page X of Y" in the footer.
#let setup(carrier: "", title: "", reference: "", body) = {
  set page(
    paper: "us-letter",
    margin: (x: 0.6in, top: 0.85in, bottom: 0.75in),
    header: context text(8pt, fill: luma(80))[
      *#carrier* #h(1fr) #title #if reference != "" [· #reference]
    ],
    footer: context text(8pt, fill: luma(80))[
      #h(1fr) Page #counter(page).display() of #counter(page).final().first()
    ],
  )
  set text(font: "DejaVu Sans", size: 9.5pt)
  set par(justify: false, leading: 0.55em)
  show heading.where(level: 1): set text(14pt)
  show heading.where(level: 2): set text(11pt)
  body
}

// 123456 (cents) -> "$1,234.56". Takes integer cents so no float rounding
// ever reaches a contract.
#let money(cents) = {
  assert(type(cents) == int, message: "money() takes integer cents, got " + repr(cents))
  let neg = cents < 0
  let c = calc.abs(cents)
  let dollars = str(calc.quo(c, 100))
  let rest = calc.rem(c, 100)
  let groups = ()
  let s = dollars
  while s.len() > 3 {
    groups.insert(0, s.slice(s.len() - 3))
    s = s.slice(0, s.len() - 3)
  }
  groups.insert(0, s)
  (if neg { "-" } else { "" }) + "$" + groups.join(",") + "." + (if rest < 10 { "0" } else { "" }) + str(rest)
}

// A boxed placeholder for regulated wording that must come from its source
// (e.g. the STB released-rates order), never from memory.
#let pending-text(what) = block(
  width: 100%,
  inset: 6pt,
  stroke: (paint: rgb("#b45309"), thickness: 0.8pt, dash: "dashed"),
  fill: rgb("#fffbeb"),
  text(8.5pt, fill: rgb("#92400e"))[*TEXT PENDING:* #what],
)

// Shown on platform templates until counsel has reviewed their wording.
#let draft-banner = block(
  width: 100%,
  inset: 5pt,
  fill: rgb("#fee2e2"),
  text(8pt, fill: rgb("#991b1b"))[
    *DRAFT TEMPLATE* — wording pending counsel review. Not for use with customers.
  ],
)
