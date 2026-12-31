---
source: src:gs1-identification-keys
analyzed: 2026-12-17
evidence_grade: A
material: |
  Read (web, 2026-12-17), ratified PDFs, text extracted locally with pdftotext, no summarizer:
    GS1 GLN Allocation Rules Standard, Release 3.0.2 (Aug 2022) — sections 1.1, 1.2, 2.1, 2.1.1,
      2.1.2, 2.1.2.1, 2.2.1, 2.3, 2.3.1, 3.2-3.6
    GS1 General Specifications, Release 26.0 (Jan 2026) — 2.4.2 and 3.2 (AI 254), 4.5.1.3, 4.5.2
    AI registry entry 254 (GLN extension component)
  Notes + short excerpts: captured/gs1-identification-keys-notes.md. PDFs not retained.
  Read for: A5-CW Round 3 (storage locations inside a commercial warehouse).
  NOT read: the EPC Tag Data Standard (the SGLN mapping is stated in GS 1.3.3.2); GS1 Digital
    Link; any national GS1 member-organisation guide.
---

# src:gs1-identification-keys — analysis (scoped: locations inside a warehouse)

**What it is.** GS1's identification standard for parties and physical locations (the GLN), with
the GLN extension component (AI 254) for sub-locations. An identification standard, not an ERP:
it says what a location key identifies and when the key must change, never how stock is held.

**What it settles for the commercial-warehouse note ([A5-CW] Round 3).**

1. **A storage position is a location in its own right.** A sub-location is "a specific space
   located on or within another physical location" (GLNR §2.1.2.1), down to "a specific area on a
   shelf" (GS §2.4.2). It is identified by its own GLN or by the parent's GLN plus an extension.
2. **Nesting means physical containment, and nothing standard beyond it.** An extension has
   meaning only with its parent GLN and is discontinued with it (GLNR §2.3.1); grouping GLNs
   otherwise has "no supply chain standards" (GS §4.5.1.3).
3. **The key is the identity; the name is an attribute.** A rename never needs a new GLN
   (GLNR §3.6); a changed physical place or storage use does (GLNR §3.4, §3.5.1). Keys are never
   reused (GS §4.5.2).
4. **Retiring a location retires its key** (GLNR §1.2), and the key is not reallocated.

**What it leaves open.** Name uniqueness; hierarchy depth; anything about quantities or whether a
location must be known for stock (see `src:gs1-epcis-cbv` for the event view).

**Grade A**: ratified, normative, public, read from the primary text.
