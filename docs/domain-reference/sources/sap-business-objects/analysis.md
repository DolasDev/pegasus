---
source: src:sap-business-objects
analyzed: 2026-12-15
evidence_grade: B
material: >
  sources/sap-business-objects/captured/sap-inventory-notes.md (notes + short quotes; raw bytes of
  the static pages in local/pages/, gitignored, checksums in local/SHA256SUMS). Read: 22 legacy
  static SAP Library pages (R/3 4.6C, 4.70; EWM 2007/7.0/9.3/9.4; WMS 3.6) on material documents,
  reversal, movement types, stock types/categories, special stocks, handling units, batches,
  deliveries, goods receipt/issue posting, quants, physical-inventory differences; three SAP
  Learning (S/4HANA) lessons; two KBA previews. NOT READ: any current help.sap.com/docs page or
  api.sap.com page (JS-only, no body), API_MATERIAL_DOCUMENT_SRV metadata, SAP Note 2206980 and the
  SAP Community post on the S/4 MATDOC data model (403/404). Finance, procurement and order objects
  of this registry entry were out of scope for this reading.
---

# SAP business objects (inventory & warehouse slice): analysis

> **Scope of this reading.** This is a **scoped enrichment for commercial-warehouse inventory**:
> generic patterns for receiving, holding, moving, correcting and releasing goods held in a
> warehouse. The rubric has no commercial-warehouse area. The rows below score the areas the
> material bears on, **A5** first, and the scores measure *generic-pattern* evidence. Every C4
> (HHG fidelity) is 0 because SAP is not an HHG source. Per the README's "Enriching the reference"
> rules, this source may supply a **concept or pattern with a justification**. It may not supply
> its schema, its entity boundaries or its movement-type state machine.

## What it is

SAP's ERP logistics documentation covers Inventory Management (MM-IM), Shipping (LE-SHP),
Handling Unit Management (LO-HU), Warehouse Management (WM) and Extended Warehouse Management
(EWM). Rubric attributes: **S1** `vendor-api` / reference documentation. **S2** = 3: SAP is the de
facto ERP inventory model across manufacturing and distribution, and its vocabulary (material
document, movement type, HU, SSCC) is industry lingua franca. **S3** `licensed`: docs are publicly
browsable but carry no reuse license. **S4** grade **B**: the reading covers partial docs from old
releases, and every quoted string was checked against the raw bytes where those bytes were
readable. Some claims are **grade C** and are flagged inline: S/4HANA `MATDOC` as the single source
of stock, and the KBA immutability sentence. We could not see the current S/4HANA help, the OData
API contracts, or any normative data dictionary.

## Model summary

- A **goods movement** is any physical or logical stock change. Each one is posted as a
  **material document**, identified by **number + material document year** and made of items.
  Each item names a **movement type** (`MVT`: "you must always enter the movement type"), a
  material, a quantity, a plant/storage location and a **stock type**.
- Posted documents are **not edited**. A correction is a **reversal document**, which is a new
  material document. It is posted either *with reference* to the original's number/year (whole
  document or selected items) or *without reference* by using the reversal movement type
  (`+1`, e.g. 101 → 102), which allows partial quantities. A **return** (122) is a different
  business fact from a **cancellation** (102), and the return needs a reason.
- **Stock** is qualified by **stock type** (unrestricted / quality inspection / blocked) and by
  **special stock** (consignment K, sales-order E, project Q, RTP M, customer consignment W…), which
  is kept separate "for reasons of ownership". EWM puts **owner** and **party entitled to dispose**
  as two distinct business-partner roles in the **stock key** of a **quant**.
- **Deliveries** (inbound and outbound) are *planned* documents with header + items, quantities
  and tolerances. **Warehouse tasks** / transfer orders are *instructions* to move goods. **Goods
  receipt / goods issue posting** is the *fact*, and it changes stock. Partial GR is allowed. With
  HUs, GR is only for complete HUs.
- **Handling unit** = packaging material + contents, with a header and items, a unique scannable
  number (SSCC-capable), nestable. A partial pick goes into a new **pick HU**, and an HU with
  remaining contents stays usable. A **batch** is a homogeneous production quantity: a property of
  the goods, not a container.
- **Inventory differences** (701/702…) are generated movements that replace book stock with the
  counted quantity. EWM's difference analyzer links each difference to its causing document and
  posts a material document. **Scrapping** (551/553/555) is a movement out of a stock type.

## Vocabulary

| Term (as the source spells it) | Definition / meaning | Area | Cite |
| --- | --- | --- | --- |
| material document | the posted record of a goods movement; number + year; items | A5, A6, A9 | REVREF, ARCH |
| goods movement | stock change: receipt, issue, transfer posting | A5 | MVT |
| movement type | the key on every goods movement that selects its effect; configurable | A5 | MVT |
| reversal document | a new material document that cancels all or some of an original | A5, A6 | REV, REVREF, REVMVT |
| return delivery (122) | return to supplier; differs from a cancellation (102); requires a reason | A5 | MVT |
| unrestricted-use / quality inspection / blocked stock | availability qualifiers on stock | A5 | STY, SCAT |
| blocked stock returns | received returns, not valuated, not unrestricted | A5 | SCAT |
| special stock | stock kept separate for ownership or location reasons, with an indicator | A5, A8 | SPST |
| consignment stock (K) | the vendor's goods on our premises; still the vendor's until withdrawn | A5, A8 | SPST |
| customer consignment (W) | our goods held at the customer | A8 | MVT 631/633 |
| owner / party entitled to dispose | who owns the stock vs who may dispose of it | A8 | LOWN, QUANT |
| quant | stock with identical characteristics in one bin / resource / TU / HU | A5 | QUANT |
| inbound / outbound delivery | planned movement document, header + items, tolerances | A5, A2 | ODLV, GREWM |
| warehouse task / transfer order | instruction to move goods in the warehouse | A5 | LGR, GIWMS |
| goods receipt / goods issue posting | the stock-changing fact, posted against a delivery | A5 | GREWM, GISHP |
| handling unit (HU) | packaging + contents; unique number (SSCC); nestable | A2, A9 | HU, HUEWM |
| pick HU | new HU receiving a partial pick | A2 | HUPICK |
| batch | homogeneous, non-reproducible production quantity | A9 | BATCH |
| inventory difference (701/702…) | counted minus book quantity, auto-posted as a movement | A5, A6 | MVT, PIDIFF, LPI |
| difference analyzer | EWM review/post of differences, linked to the causing document | A5, A6 | DIFF |
| scrapping (551/553/555) | movement out of a stock type | A5 | MVT |
| reason for movement | why an adjustment was made (counting error, damage, theft) | A5, A6 | LPI, MVT 122 |

(Keys refer to the page index in `captured/sap-inventory-notes.md`.)

## Lifecycles & events

- **Document lifecycle: append-only.** Post → (optionally) reverse by a new document. There is no
  edit. The constraints read: a reversal document cannot itself be reversed, and with HUs only the
  most recent document can be reversed. HUs that took part in a posting may not be repacked
  afterwards (HUREV). The goods-issue document is copied from the delivery and "cannot be changed
  manually" (GISHP).
- **Planned → executed.** Delivery (planned quantities, tolerances) → warehouse task(s) created and
  confirmed → GR/GI posting. EWM allows GR posting explicitly on the delivery or implicitly on
  confirming the putaway task (LGR). Partial GR is allowed, shown in document flow (GREWM).
- **Stock status changes are movements, not field edits.** Release from GR-blocked (105),
  blocked ↔ QI (349/350, per search snippet only), own ↔ special stock (411), scrapping (55x).
- Movement types are a **closed-but-configurable** code list (customers copy and change them in
  Customizing). They work as a *posting rule table*, not a state machine with named states.

## Time, identity, evidence

- **Time.** Material document year is part of identity. A posting date vs document date
  distinction exists in secondary material only [C]. The quant carries a goods receipt date
  (QUANT). The delivery carries a planned goods-issue date and picking date (ODLV). There is no
  planned/estimated/actual triad and no time zone.
- **Identity.** Material document number + year (number ranges by transaction type and year,
  ARCH). HU number (unique, scannable, SSCC/EAN 128, HU). Delivery number. Special stock number =
  vendor number for K, sales order + item for E (SPST). Batch number.
- **Evidence / corrections.** Strong. Corrections are new documents that reference the original
  (REVREF). A difference is linked to "the document that has caused the difference" (DIFF). A
  reason is mandatory on returns (MVT 122). Reason for movement is configurable (LPI). There are
  value tolerances per user group for difference posting (PIDIFF). The *actor* of each fact was
  not visible in what we read.

## Scores

**Scoring basis:** scoped commercial-warehouse inventory enrichment, generic patterns only.
Grade-B reading. Claims flagged [C] did not raise any score. Weighting is phase 3's.

| Area | C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | Cite / notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A5** Storage-in-transit | 1 | 2 | 2 | 0 | 1 | 2 | 2 | 1 | C1: receiving, holding, moving, issuing and correcting warehouse stock are all present, but **no SIT concept, no stay, no duration, no delivery-out leg, no permanent-storage boundary**. That is generic warehouse stock. C2: stock types (STY, SCAT), special stock "for reasons of ownership" (SPST), quant (QUANT), and return vs cancellation (MVT 122) are defined distinctions. C3: append-only posting, reversal-by-new-document (REV, REVREF, REVMVT), "reversal documents cannot be reversed" and the most-recent-only rule for HUs (HUREV), GR only for complete HUs (GREWM). These are real invariants, but movement types are a rule table, not states, and no actor permissions were read. C5: GR date on the quant (QUANT), planned GI/picking dates on the delivery (ODLV). C6: material document number+year (REVREF, ARCH), HU number, delivery, special stock number (SPST), all correlated through reference postings. C7: corrections reference the original, the difference links to its causing document (DIFF), the reason is mandatory on 122. Actor not seen. C8: movement types are copyable/changeable in Customizing (MVT), but that is configuration, not a versioned vocabulary. |
| **A2** Shipment structure | 1 | 2 | 1 | 0 | n/a | 2 | 1 | 1 | Containment only. C1: no shipment entity was read. The HU is packaging + contents, nested (HU, HUEWM), and the delivery is header+items (ODLV). C2: HU vs batch vs quant are distinct, defined concepts (HU, BATCH, QUANT). C3: pick-HU on a partial pick (HUPICK), HU stays usable with remaining contents (HUPGI), HUs frozen after posting (HUREV). C6: HU number SSCC-capable. |
| **A6** Documents & evidence | 1 | 2 | 2 | 0 | n/a | 2 | 2 | 0 | The material document as **evidence of a stock fact**. C2/C3: not editable after posting, correction by reversal document (REV; GISHP "cannot be changed manually"). The S/4 "immutable" sentence is [C] and not counted. C7: count difference documents (PIDIFF), difference→causing-document link (DIFF). No document content/version model. |
| **A8** Parties & roles | 1 | 2 | n/a | 0 | n/a | 1 | 0 | 1 | C1/C2: **owner vs party entitled to dispose** as two roles on stock (LOWN, QUANT), and vendor-owned consignment K "remains in the ownership of the vendor" (SPST). These are the only party concepts read. C6: special stock number = vendor number (SPST). C8: the party-entitled-to-dispose mapping is remappable by BAdI (QUANT, summarizer read). Customer-owned stock held for that customer (3PL) was **not** found in a primary page. |
| **A9** Identity & cross-references | 2 | 2 | n/a | 0 | n/a | 2 | 1 | 1 | C1: material document (number+year), HU number, delivery number, batch, special stock number, quant stock key. C2: number ranges by transaction type and year (ARCH), HU number per SSCC/EAN 128 (HU). C6: references between reversal↔original, difference↔cause, delivery↔GR/GI. C7: no issuer/authority metadata on ids. |

Not scored: **A1** (orders/procurement not read), **A3**, **A4** (no execution-event model beyond
postings), **A7** (an accounting document beside the material document is mentioned only in [C]
snippets), **A10–A13** (context-map only).

## Strengths worth adopting

Each item is a **pattern**, with its justification. None is a schema.

1. **Append-only stock records; correction = new compensating record referencing the original.**
   This is SAP's best-evidenced rule (REV, REVREF, REVMVT, HUREV, GISHP). It gives a warehouse
   inventory an audit trail without an edit history.
2. **Return ≠ cancellation.** A cancellation says the receipt *did not happen as recorded*. A
   return says it *happened* and goods went back. SAP makes them different movements, and only the
   return requires a reason (MVT 122). Compare did-not-occur vs incorrect-data in
   `src:gs1-epcis-cbv`.
3. **Plan vs fact.** A delivery or task is not stock. Only the posting changes stock (GREWM, GISHP,
   GIWMS). Partial posting against one plan is normal.
4. **Availability is a qualifier on stock, not a separate location** (unrestricted / QI / blocked,
   STY, SCAT), and status changes are themselves postings.
5. **Ownership is separated from custody/disposition** (SPST, LOWN). Take the *distinction*, not
   SAP's role names, and see the trap below.
6. **Container identity is separate from goods identity.** The HU (packaging + contents, nested,
   SSCC) and the batch (goods property) are different things. A partial removal produces a *new*
   container record (HUPICK).
7. **Differences are first-class, reasoned, and linked to their cause** (DIFF, LPI). A count does
   not silently overwrite stock. It posts a difference with a reason.

## Weaknesses / traps

**SAP application choices, which are not domain facts and must not be imported:**

- **Movement-type codes and the "+1 = reversal" numbering.** These are an SAP encoding. Adopt the
  *concept* (a movement has a kind, and a kind has a compensating kind). Never adopt the codes,
  and do not treat the configurable code table as a state machine.
- **Number + year identity and number ranges per transaction type** (ARCH). The domain fact is
  only that a stock record has a stable identity that a reversal can reference.
- **Stock-type / special-stock indicator letters (K, W, E, Q, M), plant/storage-location keys, and
  the quant's stock-key composition.** These are SAP's entity boundaries. "Plant" has no analogue
  in this model.
- **The "most recent document only" reversal rule for HUs** (HUREV) and **"GR only for complete
  HUs"** (GREWM) are SAP implementation constraints.
- **The S/4 `MATDOC` / aggregate-table story.** Even if verified, it is a *persistence* decision
  (derive balances vs store them), not domain semantics, and it is grade C here.
- **EWM "owner" and "party entitled to dispose" are defined from the ERP plant's point of view**
  (LOWN: "Usually this is a plant"). In a commercial warehouse holding customer goods, the
  warehouse is neither owner nor disposer. It is the bailee. The pages read never model that case
  (W is the reverse). Cross-check `src:ucc-article-7` before naming anything.

**Domain facts SAP genuinely evidences (generic):**

- Posted stock records are corrected by compensation, not edited.
- A receipt can be partial against its plan, and a container can be split.
- Damage is recorded as a restriction on stock (blocked), and loss/scrap as a movement out.

**Reading traps:**

- Most pages are R/3 4.6C/4.70 and EWM 7.0–9.4, not S/4HANA text. Treat S/4 claims as [C] until a
  current page is read.
- Quotes circulating in search results (e.g. KBA 3535266's "immutable") could not be opened. They
  are recorded as [C], not [V].

## Out-of-v1 material

- **A10:** batch, serial numbers, and goods-receipt/shelf-life attributes on the quant (QUANT,
  BATCH).
- **A11:** EWM difference sources include "Claims from sales orders [and] stock transfers" (DIFF).
  122 return reasons and "blocked because damaged" (SCAT) are the stock side of a damage claim.
- **A7/A12:** valuation ("blocked stock returns … neither valuated") and the accounting document
  beside the material document [C] were not pursued.

## Open questions

1. **Bailment / third-party-owned stock in custody.** Does any SAP primary (EWM 3PL / LSP
   scenarios) model goods held *for* a customer who owns them? If not, the split must come from
   `src:ucc-article-7` or a 3PL source.
2. **S/4 balances-from-documents** needs a readable primary (Note 2206980 or current help) before
   it is cited even as a pattern. Otherwise use `src:odoo` / `src:erpnext` as the comparator, per
   README step 3.
3. **Material document header/item fields** (posting vs document date, reference document) need
   the `API_MATERIAL_DOCUMENT_SRV` EDMX, which is obtainable via the SAP Cloud SDK docs or as a
   user-supplied file in `inbox/`.
4. **Receiving over/short/damage at the dock.** SAP has no receiving-exception vocabulary. Look at
   GS1 EPCIS dispositions or X12 944/947.
