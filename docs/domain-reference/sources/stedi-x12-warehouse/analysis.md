---
source: src:stedi-x12-warehouse
analyzed: 2026-12-15
evidence_grade: B
material: |
  Read (web, 2026-12-15), all under https://www.stedi.com/edi/x12-004010/ — release 004010
  throughout; no 005010 page was read:
    /940 /943 /944 /945 /947 /846 — full loop/segment tables + purpose sentences
    /segment/W05 W06 W17 W15 BIA  — the five beginning segments, all elements
    /segment/W07 W13 W14 G08 W08  — 944 receipt line, exception, totals, pallets, carrier/seal
    /segment/W04 W03              — 943 shipped line and totals
    /segment/W01 W12              — 940 ordered line, 945 shipped line
    /segment/W19                  — 947 adjustment line
    /segment/W20 MAN PAL QTY      — pack, marks, pallet, quantity
    /element/473 514 353 893      — purpose / reporting / reversal vocabularies, all codes
    /element/412 853              — receiving condition, damage reason, all codes
    /element/181 529              — adjustment reason, inventory transaction type, all codes
    /element/368 892 891          — shipment/order status (searched), line change reason,
                                    shipping date change reason
    /element/88                   — marks and numbers qualifier, all 20 codes
    /element/673 755              — 846 quantity qualifier and report type (searched, not whole)
    /element/98                   — searched for warehouse-relevant party codes only
  Notes + short excerpts: captured/stedi-x12-warehouse-notes.md. Raw pages: local/ (gitignored).
  Method: raw HTML fetched and tag-stripped locally; no summarizer (lesson recorded in
    src:stedi-x12-reference captured/).
  NOT read: element 306 Action Code (296 codes) and 640 Transaction Type Code (446 codes), which
    sit on W05/W06/W15 and may carry part of the correction semantics; element 128 (what N9 can
    reference); element 355 Unit of Measure (794 codes); segments G62 (skimmed only), W18,
    W27/W28, W66, W76, SDQ, N9, LX; any 005010 page; any partner implementation guide; any X12
    normative text.
---

# X12 004010 warehouse transaction sets (940 / 943 / 944 / 945 / 947, with 846) — analysis

## What it is

Stedi's free, non-normative rendering of the **ANSI ASC X12 004010** dictionary, read for the six
transaction sets in which a **depositor** (the goods' owner) and a **public or third-party
warehouse** exchange orders, advices and adjustments. Same publisher and rendering as
src:stedi-x12-reference and src:x12-212-trailer-manifest; a separate id because it covers a
different conversation (warehouse ↔ depositor), not the motor-carrier one.

**S1 kind:** `message-standard` (as rendered). **S2 adoption: 3** for the 940/943/944/945 core
(inference from the sets' scope statements and the 940 page's marketing gloss; no adoption figure
was read). **S3 openness:** `public` rendering — footer: *"provided for marketing purposes and is
free of charge"*, licence unstated; the standard itself is licensed. **S4 evidence grade: B** — a
complete reading of a dictionary rendering, not the normative text, not any partner guide.

**Scope of the scoring.** The rubric has no commercial-warehouse area. A5 covers storage-in-transit
and stops at the **permanent-storage edge** ([A5 §2.7]; A5's ruling that conversion to permanent
storage ends the stay and leaves the model). **The A5 row below is scored for a scoped
commercial-warehouse enrichment beyond that edge** — depositor-owned goods received into, held in,
adjusted in and shipped out of a warehouse — **not** for SIT. On SIT proper this source is silent
and scores `C4 = 0`. A6, A8, A9 (and A7, thinly) are scored because the sets bear on them directly.

## Model summary

Three flows and one report — each flow a **pair of an instruction/expectation and a confirmation of
what happened** — plus a free-standing adjustment:

```
 depositor                                                     warehouse
    │── 940 Warehouse Shipping Order (W05 + W01 Quantity Ordered) ──>│   outbound: request
    │<── 945 Warehouse Shipping Advice (W06 + W12 ordered/shipped/diff)│   outbound: what shipped
    │── 943 Stock Transfer Shipment Advice (W06 + W04 Units Shipped) ─>│   inbound: what is coming
    │<── 944 Stock Transfer Receipt Advice (W17 + W07 Qty Received     │   inbound: what arrived
    │                         + W13 exceptions + W14 totals + G08)     │
    │<── 947 Warehouse Inventory Adjustment Advice (W15 + W19 ±qty) ──>│   neither: internal change
    │<── 846 Inventory Inquiry/Advice (BIA + LIN/QTY balances) ────────│   balance snapshot
```

The 947 is bidirectional by its own purpose sentence (*"inform a warehouse/depositor"*), and W15
carries one adjustment number from each side.

**1. Request and confirmation are different transaction sets, not statuses of one record.** 940
*"advise a warehouse to make a shipment"* vs 945 *"advise the depositor that shipment was made. It
is used to reconcile order quantities with shipment quantities"*; 943 *"advise the recipient that a
transfer shipment has been made"* vs 944 *"advise ... that a transfer shipment has been received"*
(`/940`, `/945`, `/943`, `/944`). The outbound confirmation carries both sides on the line (W12-02
Quantity Ordered, W12-03 Number of Units Shipped, W12-04 Quantity Difference); the inbound one does
**not**: W07 carries only Quantity Received; the expected quantity is the 943's W04-01, and only
W14-02 *Number of Units Shipped* (totals) and G08-03 *Quantity Contested* bring it into the 944.

**2. A receipt is header + good lines + exception sub-lines + totals.** 944: W17 (receipt number,
receipt date) → loop W07 (quantity received, product, warehouse lot) → optional nested loop W13
(quantity, **mandatory receiving condition**, lot, damage reason) → W14 (received, shipped,
damaged/on hold, pieces received). Over/short/damaged are **quantity-bearing exception records
under a line**, not columns on it (`/944`, `/segment/W13`).

**3. Non-movement changes are one signed-quantity line with a mandatory reason.** W19-01 reason
(181, M) + W19-02 *"Credit/Debit Quantity"* (M) + optional W19-16 inventory transaction type (529)
(`/segment/W19`). Status changes (hold/unhold, condition, ownership) have the same shape as
quantity changes.

**4. Balances are a separate report.** No 940–947 set carries an on-hand quantity; 846 carries typed
balances per item — `17 Quantity on Hand`, `33 Quantity Available for Sale`, `QH Quantity on Hold`,
`74 Damaged Goods` (`/element/673`). *Inference:* movements are exchanged as facts and balance as an
asserted snapshot; the source states no reconciliation rule.

**5. Correction is spread across three vocabularies, chosen per set.** 940: 473 Order Status Code;
943/944/945: 514 Reporting Code; 947/846: 353 Transaction Set Purpose Code. Separately, a 944/945
**line** may be flagged 893 `2 Adjustment Having Reversal Effect on Inventory` (W07-09, W12-20), and
the 947 reason list carries corrections to *previously reported* receipts/shipments (181 `03`,
`04`, `53`, `54`, `AY`).

## Vocabulary

| Term (as the source spells it) | Definition / meaning | Area | Cite |
| --- | --- | --- | --- |
| Depositor | party for whom goods are held; sends 940/943, receives 944/945 | A8 | `/940`, `/944` purpose; `/element/98` `DE` |
| Warehouse | holding party | A8 | `/element/98` `WH` |
| Warehouse Receipt Number | *"Identification number assigned to a stock replenishment receipt by the warehouse"*; mandatory on 944 | A9 | W17-03 |
| Depositor Order Number | *"Identifying number for warehouse shipping order assigned by the depositor"*; M on 940, O on 943/944/945 | A9 | W05-02, W06-02, W17-04 |
| Shipment Identification Number | assigned *"by the shipper"*, *"uniquely identifies the shipment from origin to ultimate destination and is not subject to modification"* | A9 | W06-04, W17-05 |
| Warehouse Lot Number | *"Reference number assigned by the warehouse"* | A5/A9 | W07-08, W13-04, W12-09, W19-09 |
| Adjustment Number (×2) | one by the warehouse (W15-02), one by the depositor (W15-03) | A9 | `/segment/W15` |
| Master Reference (Link) Number / Link Sequence Number | groups related transaction sets | A9 | W17-08/09, W06-07/08, W05-04/05 |
| Quantity Received | *"Number of shipping units received"* | A5 | W07-01, W14-01 |
| Number of Units Shipped | *"units shipped in manufacturer's shipping units"* | A5 | W04-01, W12-03, W14-02 |
| Quantity Damaged/On Hold | *"Quantity of product received which cannot be shipped in its present form"* | A5 | W14-03 |
| Lading Quantity (Received) | *"Number of units (pieces) of the lading commodity"* | A5 | W14-04/05, W03-06 |
| Quantity Contested | *"difference between quantity shipped and quantity received"* | A5/A6 | G08-03 |
| Receiving Condition Code | `01` damaged, `02` short, `03` over, `07` good, `08` rejected, `09` hold, `13`/`14` no matching ship notice | A5/A6 | 412 |
| Damage Reason Code | required when condition = `01` | A6 | W13-05, 853 |
| Quantity Difference | *"variance between ordered and shipped quantities"* | A5 | W12-04 |
| Shipment/Order Status Code | status **or** *"disposition of any difference between the quantity ordered and the quantity shipped"* | A5 | W12-01, 368 |
| Line Item Change Reason Code | reason for ordered-vs-shipped difference | A5 | W12-19, 892 |
| Shipping Date Change Reason Code | *"why shipment of an order was delayed"* | A5 | W06-10, 891 |
| Credit/Debit Quantity | *"Number of supplier units credited or debited"* | A5 | W19-02 |
| Quantity or Status Adjustment Reason Code | *"reason for change in level or status of inventory"* | A5/A6 | W19-01, 181 |
| Inventory Transaction Type Code | *"Code defining inventory activity"*; mixes activities with stock-status buckets | A5 | W19-16, 529 |
| Warehouse Detail Adjustment Identifier | `1` normal / `2` reversal effect on inventory | A6 (C7) | W07-09, W12-20, 893 |
| Reporting Code | mixes scope (`F`/`X`/`N`), kind (`C`,`P`,`B`,`O`,`S`) and version (`J`,`R`) | A6 (C7) | W06-01, W17-01, 514 |
| Order Status Code | 940 purpose: N, R, F, D, L, C, T, B/E, S, G, X | A5/A6 | W05-01, 473 |
| Pack | *"number of inner containers, or number of eaches if there are no inner containers, per outer container"* | A5 | W20-01 |
| Marks and Numbers Qualifier | `AA SSCC-18`, `GM`, `W Pallet Number`, `MC Master Carton Number`, `SS Skid` | A9 | MAN-01, 88 |
| Pallet Information | type, tiers, blocks, pieces on pallet, tare, dims, gross (945); received/returned/contested (944) | A5 | PAL, G08 |
| Quantity on Hand / Available for Sale / on Hold / Damaged Goods | typed balances | A5 | 846 QTY-01, 673 `17`/`33`/`QH`/`74` |

## Lifecycles & events

**No state machine.** The source offers message pairs and purpose codes:

- **Outbound** — 940 (W05-01: `N` original, `R` change, `F` cancel, `D` delete, `L` line replace,
  `C` confirmation, `B`/`E` backorder, `S` future dated) → 945 (W06-03 *"the actual date on which
  shipment was made"*); per-line outcome via 368 (`CL`, `PR`, `BP`, `CP`, `SS`, `IC`, `CS`) and
  reason via 892.
- **Inbound** — 943 → 944. 412 `13`/`14` anticipate receipts **without** a matching ship notice.
- **Adjustment** — 947, free-standing, reasoned (181), signed.
- **Picked / staged / allocated — not present.** Nearest: 368 `PS In Process, Scheduled to Ship On
  (Date)`; 529 `CM Commitment`.
- **Holds are status changes, not locations:** 181 `05`/`55`; 412 `09`; 529 `QU`; 846 `QH`.

Who may cause what is stated only by the sets' sender/receiver sentences.

## Time, identity, evidence

**Time.** Date-only headers with optional time: W17-02 receipt date, W06-03 actual ship date, W15-01
adjustment date. Planned vs actual is **by message** (940 vs 945), not by qualifier on one record.
G62 loops exist on most sets (qualifier list not read). No time-zone element on W17/W06.

**Identity.** Each party's number is carried side by side, each labelled with its assigner
(warehouse receipt no., depositor order no., immutable shipper shipment id, agent shipment id, PO,
warehouse lot, two adjustment numbers); link numbers group messages; handling units via typed `MAN`.
**No element names the original message being corrected**; replacement presumably works by re-sending
the same business keys with a replacement purpose code — *inference*, not stated.

**Evidence and corrections.** Coded receipt exceptions with quantity (412 + 853), seal status on
arrival (W08-08), pallets returned/exchanged (G08-02). Correction at three grains: message
(473/514/353), line (893), and after-the-fact adjustment (947 with 181 `03`/`04`/`53`/`54`/`AY`).
Which grain a partner uses is not in the dictionary.

## Scores

| Area | C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | Cite / notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A5 Storage-in-transit — **scored for commercial-warehouse enrichment beyond the permanent-storage edge, not SIT** | 3 | 2 | 1 | 0 | 1 | 3 | 2 | 2 | **C1=3 for the warehouse-custody scope**: receipt (944), expected receipt (943), shipping order (940), shipping advice (945), adjustment (947), balance (846). **C2=2**: one-line definitions drawing the distinctions that matter — shipping units vs pieces (W07-01 vs W14-04), received vs shipped vs damaged/on hold (W14), ordered vs shipped vs difference (W12) — but code names undefined beyond their labels. **C3=1**: request/confirmation pairing and purpose codes; no states, transitions or invariants; picked/staged absent. **C4=0**: nothing HHG; silent on SIT. **C5=1**: date-only actuals; planned vs actual only by message pairing. **C6=3**: assigner-labelled identifiers (W17, W06, W15, W07-08), link numbers. **C7=2**: reasoned adjustments (181), coded condition + damage reason (412/853), line reversal (893), message replace/cancel (473/514/353); held from 3 because nothing references the corrected message. **C8=2**: `ZZ Mutually Defined` (892, 891), LM/LQ industry-code loops on every set, versioned releases; codes closed per release. |
| A6 Documents & evidence | 2 | 2 | n/a | 0 | 1 | 2 | 2 | 2 | Warehouse receipt as a document with mandatory warehouse-assigned number (W17-03) and receipt date (W17-02); exceptions with coded condition + damage reason (W13); seal condition (W08-08); pallets received/returned/contested (G08). C7 as A5. |
| A8 Parties & roles | 2 | 2 | n/a | 1 | n/a | 2 | 1 | 2 | Depositor/warehouse **defined by the sets' purpose sentences** (who sends what to whom), more than element 98 alone gives (`DE`, `WH`); "agent of the depositor" named (943/944). C4=1: the depositor/warehouse bailment pair is the one A5 assigns to permanent storage, though not HHG-specific. C2 not 3: per-set N1 usage not stated. |
| A9 Identity & cross-references | 3 | 3 | n/a | 1 | n/a | 3 | 2 | 3 | Every identifier labelled by assigner (W17-03 warehouse, W05-02 depositor, W06-04 shipper and *"not subject to modification"*, W15-02/03 one per party, lot by warehouse); link numbers; `MAN` with 20 typed qualifiers incl. `AA SSCC-18`, `W Pallet Number` (`/element/88`). C7=2: no reference to corrected original. |
| A7 Charges & billing hooks | 1 | 1 | n/a | 0 | n/a | 1 | 0 | 1 | Only `G72 Allowance or Charge` (945), `AMT` (940/945/947), FA1/FA2 accounting loops (945/947); not read in detail. Recorded so the row is not mistaken for absent. |

## Strengths worth adopting

1. **Request and confirmation as separate records**, the confirmation carrying its own actual date
   and quantities (940/945, 943/944). An expected receipt is not a receipt.
2. **Receipt exceptions as quantity-bearing sub-records with a mandatory coded condition** (W13 under
   W07); damage reason required only for damage (W13-05 note).
3. **Shipping units vs pieces as two quantities** (W07-01 / W14-04, W03-06); `Pack` as inner-per-outer.
4. **Adjustments as signed quantities with a mandatory reason**, one shape for quantity and status
   changes (W19-01/02), with corrections to earlier-reported receipts/shipments as their own reasons.
5. **Balances as a typed snapshot** (846 QTY qualifiers), separate from movements.
6. **Every identifier labelled by its assigner**; shipment id declared immutable (W06-04).
7. **Line-level reversal** (893 `2`) as a flag on an otherwise normal movement line.

## Weaknesses / traps

1. **Three purpose vocabularies** (473, 514, 353) for one idea; 514 conflates scope, kind and
   version in one character. Copying any imports a set-specific accident.
2. **No reference to the corrected message.** Do not infer an original-of link from this source.
3. **529 mixes activity with stock status** (`RC Receipts` beside `SA Saleable`, `QU Hold`). Keep
   "what happened" and "which bucket" apart.
4. **181 is multi-industry** (petroleum `BN`, `BD`; government `AL`) — a menu, not a domain vocabulary.
5. **Product-centric identity**: lines require a U.P.C. or product id (W07 R0304). Unique, non-SKU
   articles (household goods, project cargo) fit only by convention (*inference*).
6. **No picking/staging/allocation lifecycle.**
7. Every page is a *"Draft Standard for Trial Use"*; the dictionary says nothing about partner usage.

## Out-of-v1 material

- A10: 412 `05 Incorrect Product`, 853 damage reasons — condition vocabulary to compare against later.
- A11: 181 `AU Damaged in Facility` vs `AV Damaged in Transit` — where damage occurred; W14-03.
- A12/A7: 945 `G72`; storage/handling charges are not in these sets (the warehouse invoice set was
  not read).

## Open questions

1. Elements **306 Action Code** and **640 Transaction Type Code** (W05/W06/W15) unread — may carry
   change/cancel semantics. Read before deciding correction semantics.
2. **005010 differences** not checked.
3. **Which N1 qualifiers each set uses** — partner-guide material (src:x12-partner-guides or a 3PL's
   published 944/945 guide).
4. **Does a corrected 944 replace a prior 944 for the same Warehouse Receipt Number, or does correction
   go through 947?** The dictionary allows both (514 `R`; 181 `04`/`54`).
5. **Element 355** unread — pallet/carton/each units assumed, not verified.
