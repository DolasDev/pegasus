# src:gs1-identification-keys — notes and short excerpts (OURS, not a mirror)

Read 2026-12-17 from the ratified PDFs (text extracted locally with pdftotext; no summarizer). The
PDFs are not retained. Page and section numbers are the documents' own.

- **GLNR** = _GS1 GLN Allocation Rules Standard_, Release 3.0.2, Ratified, Aug 2022 —
  https://ref.gs1.org/standards/gln-allocation/3.0.2/
- **GS** = _GS1 General Specifications Standard_, Release 26.0, Ratified, Jan 2026 —
  https://ref.gs1.org/standards/genspecs/
- **AI254** = https://ref.gs1.org/ai/254 (GLN extension component, application identifier registry)

## What a location is

- GLNR §2.1.2 p10: "A physical location is a tangible place that may be represented by an address,
  coordinates, or other means. A physical location within another physical location can be
  allocated its own GLN."
- GLNR §2.1.2.1 p11: "A sub-location is a specific space located on or within another physical
  location." Sub-locations "may be identified by GLN or by GLN with a GLN extension component."
- GS §2.4.2 (AI 254) p145: locations "can even be as granular as a specific area on a shelf."
- GLNR §2.2.1 p12 lists the use case "Identify and barcode storage, delivery, and processing
  locations". GLNR §2.3.1 p15 works an example with "shelf slots" as extension sub-locations.
- Parties (legal entity, function) are a separate axis (GLNR §2.1.1). An extension component
  "SHALL only be associated with the physical location" (GLNR §2.1.2.1).

## Nesting

- GLNR §2.3.1 p15: an extension component only has "meaning when associated to a GLN identifying a
  physical location"; GS §3.2 (AI 254) p219: it is "unchanged for the life of the associated GLN".
- GLNR §2.3.1: "Discontinuation of a GLN automatically discontinues the associated GLN extension
  component(s)."
- GS §4.5.1.3 p289: "While companies may place GLNs in logical groupings for internal purposes,
  there are no supply chain standards to do so."

## Identity, names, change

- GLNR §2.1 p9: "A separate, unique GLN is required … whenever there is a need to distinguish one
  party and/or location from another."
- GLNR §3.6 p22: "Changes to the name of a party or location do not require the allocation of a new
  GLN." Example: a warehouse "previously called Warehouse West was updated to Warehouse Alpha" —
  same GLN.
- GLNR §3.5.1 p20: a new GLN when "the access address of a physical location changes" (e.g. moved to
  a different building); a municipal renumbering keeps the same GLN.
- GLNR §3.4: a change of use that affects the guiding principles needs a new GLN, e.g. "If cold
  storage reception no longer has a cold storage capability, a new GLN must be allocated".
- GLNR §1.1 p8: "At least one of the guiding principles must apply to require a new GLN"; one is a
  "substantial impact to the supply chain (e.g., where … the product is shipped, stored, and/or
  received)".
- GLNR §2.3 p14: a GLN change "SHALL NOT require another GLN to be changed".

## Retirement and reuse

- GLNR §1.2 p9: "When a party or location no longer needs to be actively used, the associated GLN
  will be discontinued (e.g., a distribution centre permanently closes)."
- GS §4.5.2 p289: "An allocated GLN SHALL NOT be reallocated to another party and/or location." Two
  exceptions: never published externally; or a withdrawn location "reintroduced without any
  modifications", which keeps its original GLN. In force since 1 July 2022.

## Not addressed

- Whether **names** must be unique among locations (only the key is unique).
- Depth or shape of any grouping beyond physical containment.
- Anything about stock balances — GS1 identifies places; quantities are not its subject.
