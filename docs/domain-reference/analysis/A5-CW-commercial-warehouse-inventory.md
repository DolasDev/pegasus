# A5-CW — Commercial warehouse inventory: receipt, movement, balance and correction (scoped enrichment)

Cited elsewhere as **[A5-CW §x]**.

> **Status.** A **scoped enrichment**, not an area decision document. It does not change A5, the
> executable specification, the glossary, the catalog or the context map. It exists because a
> downstream implementation — the legacy pegII commercial-warehouse module, which is replacing its
> per-transaction handling-unit link tables with an inventory movement ledger — needs a domain
> reading of receiving, holding, releasing and correcting goods held for a third party, and the
> alternative is to reverse-engineer one from a WinForms form, which [SD §0] and the
> [README](../README.md#what-this-model-is--and-is-not) forbid. The
> [symptom index](../symptom-index.md) recorded `_WarehouseCommercial/` as having **no reference
> concept**; this note is what it now points at. Where it would conflict with
> [`00-shared-decisions.md`](00-shared-decisions.md) (**[SD]**) or
> [`A5-storage-in-transit.md`](A5-storage-in-transit.md) (**[A5]**), those win.

> **Where it sits.** [A5 §3.4(c)] rules that conversion to permanent storage _ends the SIT stay_:
> what follows "is a different bailment under a different contract, and v1 does not carry it."
> **Commercial (public / third-party) warehousing is that other bailment**, entered directly rather
> than by conversion: goods deposited by a business for storage for hire, with no carriage and no
> tariff. It is therefore **past A5's edge**, and nothing here is a SIT reading. The rubric has no
> row for it. (The [README § Scope](../README.md#scope) lists "warehouse operations" among the
> context-map-only areas, but [`rubric.md`](../rubric.md)'s table has no such row and the thirteen
> areas do not name it — recorded as a discrepancy in §5, not repaired here.)

> **Why generic sources are primary here, which they usually are not.** README § "Enriching the
> reference" puts the domain-specific corpus first and general business models after it. For this
> note the domain-specific corpus is **regulation and message standards for warehousing itself**
> (`src:ucc-article-7`, `src:stedi-x12-warehouse`, `src:gs1-epcis-cbv`), and those are read first.
> But commercial warehousing carries **no household-goods semantics** — no agent roles, no SIT, no
> reweigh — so the README's rule that "a general model may not supply an HHG semantic" is not
> engaged: there is none to supply. The ERP comparators (`src:erpnext`, `src:odoo`,
> `src:sap-business-objects`) are read, **both of the README's step-3 pair together**, for
> operational _patterns_, and only where the warehousing sources are silent.

---

## 0. Rules this document is written under

[SD §0]'s three, unchanged:

1. **External sources only.** pegII is `role: mapping-only` and is never cited for what the domain
   _is_. §4 is written for the pegII consumer and names its code; §1–§3 do not.
2. **Every claim cites a source that says that thing, or is marked [SYNTHESIS] / [ORIGINAL].**
3. **No guessing to make a type tidy.** Where the corpus settles a shape but not a predicate, §3
   says so.

Sources (all analyzed 2026-12-15 for this note, except GS1 which was analyzed earlier):

| Source                     | Kind                                           | Grade | Read for                                                     |
| -------------------------- | ---------------------------------------------- | ----- | ------------------------------------------------------------ |
| `src:ucc-article-7`        | regulation (model statute)                     | A     | the bailment, the warehouse receipt, delivery, correction    |
| `src:stedi-x12-warehouse`  | message standard (X12 940/943/944/945/947/846) | B     | the depositor ↔ warehouse conversation                       |
| `src:gs1-epcis-cbv`        | message standard / ontology                    | A     | `receiving`, `shipping`, containment, append-only correction |
| `src:erpnext`              | reference model (ERP, stock module)            | B     | ledger vs balance, posting, cancel vs return                 |
| `src:odoo`                 | reference model (ERP, inventory)               | B     | plan vs done, packages, owner as a stock dimension           |
| `src:sap-business-objects` | vendor documentation (MM-IM, HU, EWM)          | B     | append-only documents, reversal, HU vs batch                 |

---

## 1. What the corpus settles

**1.1 Storage for hire is a bailment, and the depositor is not the warehouse.** A warehouse is "a
person engaged in the business of storing goods for hire" (`src:ucc-article-7` §7-102(a)(13)); it
holds goods it does not own, and must say so on its receipt if it does own them (§7-202(b)(8)).
Entitlement to the goods follows the document, not ownership (§7-102(a)(9), §7-403(a)). The X12
warehouse sets name the two parties by who sends what: the **depositor** sends the shipping order
(940) and transfer advice (943) and receives the receipt advice (944) and shipping advice (945)
(`src:stedi-x12-warehouse`, set purpose sentences; element 98 `DE` / `WH`). Both ERP comparators
that model it put **owner** on the stock itself, distinct from the holder: Odoo's `owner_id` on the
quant, excluded from the holder's valuation (`src:odoo` [notes C1, D7, F1]); SAP's owner vs party
entitled to dispose (`src:sap-business-objects` LOWN, QUANT). GS1 separates `owning_party` from
`possessing_party` (`src:gs1-epcis-cbv`, CBV.ttl L827-840).

**1.2 A receipt records what was received, and what it records is fixed when it is issued.** The
warehouse receipt must describe "the goods or the packages containing them" (§7-202(b)(6)); the
issuer is bound by that description against a relying party unless it qualified it, truthfully and
conspicuously, at issue — "said to contain" (§7-203). An unauthorised alteration leaves the receipt
enforceable "according to its original tenor" (§7-208), and the text has **no mechanism to amend a
receipt in place**; every mechanism it does have replaces the document and names the replacement
(§7-105, §7-402, §7-601). The receipt advice carries **quantity received** per line, warehouse-lot
numbered (944 W07-01, W07-08), separately from the expected quantity, which lives in the prior
advice (943 W04-01) and reappears only in totals (W14-02) and contest counts (G08-03). In the ERP
comparators the received quantity on a posted receipt line cannot change (`src:erpnext`
`purchase_receipt_item.json` — not `allow_on_submit`; `src:sap-business-objects` REV: "you cannot
make these changes in the material document. You must reverse the goods movement and post it
again").

**1.3 Stock changes only when a movement is completed; instructions, plans, picks and reservations
do not change it.** Five sources say it five ways:

- X12 makes the request and the confirmation **different transaction sets**: 940 "advise a warehouse
  to make a shipment" vs 945 "advise the depositor that shipment was made"; 943 vs 944
  (`src:stedi-x12-warehouse`). An expected receipt is not a receipt.
- GS1 `receiving`: "an object is being received at a location and is **added to the receiver's
  inventory**" (`src:gs1-epcis-cbv`, CBV.ttl L159-160); `shipping` is the overall process of
  staging, loading and departing (L151).
- ERPNext writes stock ledger entries **only on submit**; Pick List and Packing Slip post nothing
  (`src:erpnext` `purchase_receipt.py:398`, `delivery_note.py:579`; zero ledger references in
  `pick_list.py`, `packing_slip.py`).
- Odoo changes on-hand only when a move line is done; reservation writes a separate
  `reserved_quantity` (`src:odoo` [notes B2]); "Picked … doesn't validate or generate any product
  moves" [notes A3].
- SAP: deliveries and warehouse tasks are plans; "you must post a goods receipt for the inbound
  delivery" (`src:sap-business-objects` GREWM); goods issue reduces stock on posting (GISHP).

**1.4 A posted movement is never edited; it is corrected by a new record that points at it.**
SAP: reversal is a new material document, posted with reference to the original's number, and
"reversal documents cannot be reversed" (`src:sap-business-objects` REV, REVREF, HUREV). ERPNext:
cancelling a voucher keeps its ledger rows and appends reversing rows; an amendment is a new
document with `amended_from` (`src:erpnext` `stock_ledger.py:250-300, 419-427`; `naming.py:584-598`).
GS1: corrections are append-only `errorDeclaration`s with `correctiveEventIDs` (`src:gs1-epcis-cbv`
EPCIS.ttl L451-456, L329-334). Odoo states the rule in its guard — a done move cannot be cancelled:
"Create a return in order to reverse the moves which took place" (`src:odoo` [notes A7]) — and
then breaks it with an unlock-and-edit convenience its own analysis classes as an application
choice, not domain evidence ([notes B3]). UCC §7-208 is the legal form of the same rule for the
receipt. X12 carries replacement and reversal codes but **no reference to the corrected message**
(`src:stedi-x12-warehouse` 514, 353, 893 — weakness 2), so it supports the rule without supplying
the link.

**1.5 "It did not happen" and "it happened and the goods came back" are different facts.** SAP
separates cancellation of a goods receipt (102) from a return delivery (122), and only the return
requires a reason (`src:sap-business-objects` MVT). ERPNext separates cancel (the voucher is undone)
from a return voucher (`is_return`, `return_against`), which is a new movement
(`src:erpnext` `sales_and_purchase_return.py:845`). GS1 separates `did_not_occur` (retraction, no
successor) from `incorrect_data` (replacement, with a successor) (`src:gs1-epcis-cbv` CBV.ttl
L796-809).

**1.6 The movement history is authoritative; a stored balance is a projection of it.** ERPNext's
Bin `actual_qty` is written _from_ the ledger's `qty_after_transaction` and can be rebuilt from the
ledger (`src:erpnext` `stock_ledger.py:2729-2741`, `stock_balance.py:13-87`). X12 exchanges
movements (944/945/947) and balances (846) as separate messages, the balance typed as a snapshot
(`src:stedi-x12-warehouse` 673 `17`/`33`/`QH`/`74`). Odoo keeps both and **never says which wins**
(`src:odoo` open question 1); SAP's S/4 balances-from-documents claim is grade C and not relied on.
So the corpus settles the **direction** — balance derives from movements, never the reverse — on
one grade-B reading of code, corroborated in shape by X12 and contradicted by no one.

**1.7 A container is not a lot, and taking part of a container is a movement, not a new
container — usually.** A handling unit is packaging plus contents, with its own scannable identity
(SSCC) (`src:sap-business-objects` HU, HUEWM; `src:odoo` [notes C7] SSCC validity on the package
name; X12 MAN-01 `AA SSCC-18`, `W Pallet Number`, `MC Master Carton`). A lot is a property of the
goods: X12's **Warehouse Lot Number** is "assigned by the warehouse" (W07-08); SAP's batch is a
homogeneous quantity of goods, not a container (BATCH). Partial removal: Odoo moves the quantity
out and the package persists (`src:odoo` [notes B2]); SAP puts the picked part into a new "pick
HU", and "an HU with contents remaining can be used again" (HUPICK, HUPGI); GS1 records the change
of containment as a disaggregation (`src:gs1-epcis-cbv` AggregationEvent). UCC records a partial
delivery as a notation on the same document, not a new one (§7-403(c)(2), negotiable documents).

**1.8 Over, short and damaged at receipt are quantity-bearing, typed exceptions.** X12 944 nests
W13 exception records under a receipt line, each with a quantity and a **mandatory receiving
condition** (412: `01` damaged, `02` short, `03` over, `08` rejected, `09` hold), with a damage
reason required for damage (`src:stedi-x12-warehouse` W13, 853). ERPNext enforces received =
accepted + rejected and posts the rejected part as stock to a rejected location
(`src:erpnext` `buying_controller.py:1367-1378, 1758-1769`). SAP has blocked stock "because it has
been damaged" (SCAT). Odoo has none at receipt (scrap afterwards) and its analysis classes that as
thin.

**1.9 Stock-level changes that are not receipts or shipments are signed movements with a mandatory
reason.** X12 947: reason (181, mandatory) + "Credit/Debit Quantity" (W19-01/02); physical count,
condition change, damaged in facility vs in transit are distinct reasons
(`src:stedi-x12-warehouse`). SAP: inventory differences post as movements with a reason
(`src:sap-business-objects` MVT 701/702, LPI, DIFF). Odoo: adjustments are moves to/from an
inventory-loss location ([notes C4]). ERPNext: a count is an **assertion** of the balance, not a
delta (`stock_ledger.py:1671-1684`).

**1.10 Business time and record time are both kept.** ERPNext orders by `posting_datetime` (business)
then `creation` (system), and allows back-dated postings (`src:erpnext` `stock_balance.py:78-87`).
GS1 carries `eventTime` and `recordTime` separately (`src:gs1-epcis-cbv` EPCIS.ttl L471-486). X12
carries the receipt date (W17-02) and the actual ship date (W06-03) as business dates.

**1.11 Weight follows the goods: the weight on hand falls as goods leave.** _(Added 2026-12-16, re-reading
the same six sources for weight.)_ No ledger in the corpus carries weight as a balance of its own.
ERPNext's stock ledger entry moves `actual_qty` and keeps `qty_after_transaction`, and nothing else;
a document's weight is the item's `weight_per_unit` times the quantity on it (`src:erpnext`
`stock_ledger_entry.py`, `packing_slip.py:216-219`). Odoo computes a package's weight from what is
**in it now**: "the weight of the empty package plus the weight of the item(s)" (`src:odoo`
`docs-17.0/package.txt:117-118`), coded as the package type's `base_weight` plus each quant's
`quantity × product.weight` (`stock-18.0/stock_quant.py:1699-1722`). So the figure falls as
quantity leaves the package. A location's net weight is derived the same way
(`stock-17.0/stock_location.py:425-446`). Beside the computed figure Odoo keeps a measured one:
"Shipping Weight: used to input the weight of the package after measuring it on a scale"
(`package.txt:151`). X12 puts weight on the **outbound and adjustment movements** and not on the
receipt line. The 945 shipment line carries two weights with qualifier and unit (W12-10..15), the 947
adjustment line the same (W19-10..15), and the 945 total carries the shipped weight (W03-02). The
944 receipt line W07 has no weight element (`src:stedi-x12-warehouse` segment pages). The
household-goods analogue goes further: on a partial withdrawal from storage "the TSP must obtain the
actual weight of the portion withdrawn" ([A5 §2.1], `src:dp3-400ng` Item 17.13). An analogy only,
per the Status note. So the corpus settles that **on-hand weight is a consequence of on-hand
quantity**, never a figure that stays at the received weight after part of the goods has shipped.
It does **not** settle how the weight that left is known; see §3.

## 2. The synthesis

> **Commercial warehouse inventory** is the record of goods a warehouse holds **for a depositor**
> under a bailment [1.1]. It is made of three things:
>
> 1. **Transactions** — a **receipt** (goods came in) or a **shipment** (goods went out) — each a
>    document that is _open_ while it is being prepared and _posted_ when it is completed. Only
>    posting changes stock [1.3]. A posted transaction's quantities are fixed [1.2].
> 2. **Movements** — one per handling unit a posted transaction touched, carrying a **signed
>    quantity**, the transaction it came from, a business date and a record time [1.3, 1.6, 1.10].
>    Movements are only ever **appended**. A posted transaction found to be wrong is corrected by a
>    **reversal**: a new transaction, linked to the original, whose movements negate the original's
>    [1.4]. A reversal (it did not happen) is not a **return** (it happened and the goods came back),
>    which is a new receipt [1.5]. Changes that are neither receipt nor shipment are **adjustments**:
>    signed, reasoned movements [1.9].
> 3. **Balances** — on-hand per handling unit — which are a **projection of the movements** and must
>    always equal their sum; a stored balance is a cache of that projection [1.6].
>
> Goods are held in **handling units** (physical containers with their own identity) grouped into
> **lots** (the warehouse's own number for a consignment of like goods) [1.7]. A shipment may take
> part of a unit; the unit persists with the remainder [1.7], and its weight on hand falls with
> what left [1.11].

This is **[SYNTHESIS]** across all six sources: the bailment and the fixed receipt from
`src:ucc-article-7`; plan vs confirmation, the warehouse lot and receiving exceptions from
`src:stedi-x12-warehouse`; receiving-as-adding-to-inventory and append-only correction from
`src:gs1-epcis-cbv`; ledger-over-balance and cancel-vs-return from `src:erpnext`; plan vs done and
owner-on-stock from `src:odoo`; reversal-by-referencing-document and container vs lot from
`src:sap-business-objects`. No single source states it whole.

**Vocabulary this note recommends, for a consumer that needs names** (spellings for a mapping, not
spec members): _depositor_, _receipt_, _shipment_, _posted_, _movement_, _reversal_, _return_,
_adjustment_, _on-hand balance_, _handling unit_, _lot_. "Ledger" is acceptable for the collection
of movements (`src:erpnext` "Stock Ledger"); "inventory" alone is avoided because [A10] uses it for
the HHG item inventory, a different thing.

## 3. What the corpus does NOT settle — and must not be guessed

- **Whether stock not yet posted may be shipped.** Every source makes posting the point at which
  stock exists [1.3], and Odoo says goods in input/quality "are not available for further
  processing" until moved into stock (`src:odoo` [notes F3]). But no source states, as a rule,
  that a shipment _must be refused_ for units on an unposted receipt; it follows from [1.3] +
  [1.6] (a balance cannot go negative from a shipment of goods never received), so it is
  **[SYNTHESIS]**, and an implementation that allows it must say what it posts instead.
- **Which descriptive fields of a posted transaction may be corrected in place.** [1.2] and [1.4]
  are about **quantities and goods** — what was received, what moved. Carrier, comments, received-by
  are not addressed by any source except as part of the document UCC §7-208 freezes, and that rule
  is about a _document of title_ relied on by third parties. Whether an internal receipt record's
  descriptive header may be corrected is **not settled**.
- **Whether a partial removal mints a new container.** SAP does (pick HU); Odoo and GS1 do not
  necessarily [1.7]. Either is faithful to the domain; the choice is the implementation's.
- **How the weight of a partial removal is known.** [1.11] settles that on-hand weight falls as
  goods leave, but the corpus shows two faithful ways to know by how much. The first **derives** it
  from a per-unit-of-quantity weight times the quantity moved (ERPNext `weight_per_unit`, Odoo
  `product.weight`). Neither ledger stores a weight. The second **records** it on the outbound
  movement as a fact of that movement: X12 W12/W19 carry their own weight, Odoo's scale-measured
  Shipping Weight, and DP3's "actual weight of the portion withdrawn" in the HHG analogy. The ERP
  derivations rest on a **product master** weight per each. A container that knows only its own
  total weight and piece count has no such master, and dividing the one by the other assumes its
  pieces weigh the same. That assumption is **[SYNTHESIS]**, not something any source states.
- **The unit of quantity.** X12 carries both shipping units and pieces (W07-01 vs W14-04) and `Pack`
  as inner-per-outer (W20-01). The corpus does not say which a ledger must count; it only says the
  two must not be conflated.
- **"Project."** No source has it. The nearest concepts are the depositor's **storage agreement**
  (§7-209(a), undefined) and the **depositor order number** (X12 W05-02), neither of which is a
  storage-scoped grouping of many receipts and shipments. A project grouping is **[ORIGINAL]**.
- **Receipt quantity when the depositor sent no advance notice.** X12 anticipates it (412 `13`/`14`:
  received without a matching ship notice) but says nothing about what "expected" means then.

## 4. For the mapping / implementation consumer (pegII commercial warehouse)

This section is **guidance for mapping, not part of the model** (it names our systems, which §0.1
bars from §1–§3). It is written for the movemanager change that prompted the enrichment: replacing
`comm_receipt_handling_units` / `comm_shipment_handling_units` with an inventory movement ledger
whose receipts post on close. Each row compares the pegII design (as of 2026-12-15) with [§1–§3].
**Every divergence is a developer decision**; the decisions, once taken, are recorded in the
"Decision" column so the next reader does not have to rediscover them.

| #   | Topic                       | Corpus                                                               | pegII design                                                                                                                                                                                     | Divergence                                                                                                                                                | Decision                                    |
| --- | --------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| M1  | Posting point               | Stock changes only on completion [1.3]                               | Receipt posts on **close**; shipment posts on **release** (release closes it)                                                                                                                    | none                                                                                                                                                      | —                                           |
| M2  | Ledger vs balance           | Movements authoritative, balance derived [1.6]                       | Ledger rows authoritative; `HandlingUnit.PieceCount` kept as a cached balance, written in the same transaction, invariant-tested                                                                 | none                                                                                                                                                      | —                                           |
| M3  | Shipping unposted stock     | Unposted stock is not on hand [1.3]; refusal is [SYNTHESIS] [§3]     | A unit on an **open** receipt (status `Received`) may be staged and released today                                                                                                               | **yes**                                                                                                                                                   | Adopt — see §4.1                            |
| M4  | Editing posted transactions | Never edited; reverse and re-enter [1.2, 1.4]                        | Wizard may remove units from / edit the header of a **closed** receipt (domain permissive, UI-gated); a Wizard "reopen a closed shipment" workflow is anticipated in code comments but not built | **yes** (quantities/units); unsettled for descriptive fields [§3]                                                                                         | Adopt for goods; header narrowed — see §4.1 |
| M5  | Reversal shape              | New linked record negating the original [1.4]                        | Original flips to `Reversed`; paired reversal transaction with `ReversesId` + reason; ledger gets negating rows                                                                                  | none (the status flip is document lifecycle, as ERPNext's cancelled `docstatus`; ledger rows stay immutable)                                              | —                                           |
| M6  | Reversal vs return          | Distinct facts [1.5]                                                 | Only reversal ("entered in error") exists                                                                                                                                                        | **yes** — no return                                                                                                                                       | Keep ours — see §4.1                        |
| M7  | Partial removal             | Unit persists with remainder; new container optional [1.7, §3]       | `ShipPieces` decrements the unit in place; no pick unit minted                                                                                                                                   | none                                                                                                                                                      | —                                           |
| M8  | Container vs lot            | HU = physical container; lot = warehouse number for like goods [1.7] | `HandlingUnit` (piece count, weight, cube, location) under `Lot` (eticket)                                                                                                                       | none in the domain; **yes in the import**: each legacy piece becomes a 1-piece unit because legacy rows carry only a piece count and type, not containers | Keep ours (local reading) — see §4.1        |
| M9  | Receiving exceptions        | Typed, quantity-bearing over/short/damaged [1.8]                     | None; legacy `osd_comments` free text                                                                                                                                                            | **yes**                                                                                                                                                   | Defer (owed) — see §4.1                     |
| M10 | Adjustments                 | Signed, reasoned movements [1.9]                                     | No adjustment movement                                                                                                                                                                           | **yes**                                                                                                                                                   | Defer (owed) — see §4.1                     |
| M11 | Owner on stock              | Owner is a stock dimension [1.1]                                     | Depositor reached via unit → lot → project → account; a unit never changes depositor                                                                                                             | none in effect (derivable and invariant)                                                                                                                  | —                                           |
| M12 | Business vs record time     | Both kept [1.10]                                                     | Transactions carry user-entered `TransactionDate` and system `OpenedDate`/`ClosedDate`                                                                                                           | none, provided ledger rows carry both                                                                                                                     | —                                           |
| M13 | "Project"                   | [ORIGINAL] [§3]                                                      | Project groups receipts/shipments for one depositor job                                                                                                                                          | local reading                                                                                                                                             | —                                           |
| M14 | Weight on hand              | Falls as goods leave [1.11]; derived vs recorded unsettled [§3]      | `HandlingUnit.Weight` is fixed at receipt; `ShipPieces` lowers `PieceCount` only; no movement or shipment line carries weight, so a part-shipped unit still reports its full received weight     | **yes**                                                                                                                                                   | **Derive (a)** — see §4.2                   |

### 4.1 Decisions (developer, 2026-12-15)

- **M3 — adopt.** A handling unit may be staged for a shipment only once the receipt that brought it
  in has **posted** (closed). Staging a unit on an open receipt is refused. This makes the
  [§3] refusal an implementation rule of pegII, still [SYNTHESIS] in the model.
- **M4 — adopt for goods; header narrowed.** After a receipt posts, everything that **travels with
  the stock** is locked: its handling units, their piece counts, weight, cube and condition, the
  lots' description, model number and piece type, the receipt's own description, and its
  transaction (business) date. Correction is **reverse and re-enter** [1.4]. Only descriptive
  **header** fields that do not travel with the goods — carrier, comments, received-by — remain
  correctable (Wizard) after posting. The same lock applies to a released shipment. Moving a unit
  between warehouse locations is an operation on the unit, not an edit of the receipt, and is not
  affected.
- **M6 — keep ours.** No return transaction. A physical return from the depositor's consignee is
  recorded as an ordinary **new receipt**; reversal remains reserved for "entered in error". The
  [1.5] distinction is honoured by keeping the two on different paths, not by a new concept.
- **M8 — keep ours, local reading.** The legacy data carries a piece count and piece type per lot
  but no container grouping (container counts survive only as free text), so the import mints one
  handling unit per legacy piece. Faithful where a piece is itself a shipping unit (a carton, a
  skid); lossy where several pieces shared a container. Recorded, not repaired.
- **M9, M10 — defer, owed.** Typed receiving exceptions and reasoned adjustment movements are out
  of scope for the ledger change. The ledger records each movement's **kind**, so an adjustment
  kind can be added later without reshaping it.

### 4.2 M14, weight on hand (raised and decided 2026-12-16)

Raised by the movemanager Lots grid change (show pieces and weight **on hand**). Pieces on hand
need nothing new: `PieceCount` is the cached balance M2 already covers. Weight is the divergence.
[1.11] rules out the current behaviour, where a part-shipped unit keeps its received weight. [§3]
leaves the developer two faithful options:

- **(a) Derive (read-side).** Weight on hand = received weight × pieces on hand ÷ pieces received;
  0 once released or reversed. This is the ERPNext/Odoo pattern, with the unit's own per-piece
  average standing in for a product master weight. That stand-in is **[SYNTHESIS]**: it assumes
  equal-weight pieces. No schema change; posted receipts stay locked (M4); history is unaffected.
- **(b) Record (write-side).** A released shipment records the weight that left, per unit, on its
  movements or lines (defaulting to the derived share, overridable with a scale weight). The unit's
  weight on hand becomes received weight minus Σ shipped weight, so a reversal restores it. This is
  the X12 W12 / DP3 17.13 pattern. Needs new persisted weight on the shipment movement.

Neither is preferred by the corpus.

**Decision (developer, 2026-12-16): (a) derive.** Weight on hand is computed on read from the
received weight, pieces received and pieces on hand; nothing new is stored. The equal-weight-pieces
assumption is pegII's **local reading** (its [SYNTHESIS] above). (b) stays open if outbound goods are
ever weighed: it would add a recorded weight without reshaping the ledger.

## 5. Owed

- **The [§3] predicates** — refusing shipment of unposted stock, and which descriptive fields of a
  posted receipt are correctable — are [SYNTHESIS] / unsettled. A 3PL operating standard (e.g. an
  IWLA model warehouse contract, or a WMS vendor's published receiving rules) would settle them;
  none is registered.
- **Official Comments to UCC Article 7** (licensed; `needs-user`) would sharpen §7-203, §7-207 and
  §7-403(c) (`src:ucc-article-7` open question 5).
- **X12 elements 306 and 640** were not read and may carry change/cancel semantics
  (`src:stedi-x12-warehouse` open question 1).
- **Rubric gap.** README § Scope lists "warehouse operations" as context-map-only, but
  [`rubric.md`](../rubric.md) has no row for it and this note had to place itself "past A5's edge".
  Whether commercial warehousing becomes an area (A14?) or stays a scoped note under A5 is a
  decision for the reference's owner, not taken here.
- **Nothing here enters the executable specification.** Minting `receipt` / `movement` /
  `handlingUnit` as spec concepts would need [A8]-style authority rows (who asserts a posting) and
  is not attempted.
