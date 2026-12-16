# Notes: X12 004010 warehouse transaction sets (940/943/944/945/947, glance at 846), as rendered by Stedi

Retrieved **2026-12-15**. All URLs below are under `https://www.stedi.com/edi/x12-004010/`. Version
**004010 throughout**; no 005010 page was read.

Stedi's pages are a free, **non-normative** rendering of the X12 dictionary. Their own footer says
*"Stedi's EDI Reference is provided for marketing purposes and is free of charge"*, and states no
licence; the normative X12 publication is licensed (src:x12-transportation). Per
`sources/README.md`, this file is **our notes plus short quoted excerpts**, not a mirror. Code lists
are **not** reproduced whole: only the values a finding turns on are quoted. Raw page bytes are
retained in `../local/` (gitignored) with their sha256 recorded in the registry entry proposed for
this source.

**Method.** Pages were fetched as raw HTML and the visible text extracted by a local tag-strip
(no summarizer), following the lesson recorded in `stedi-x12-reference/captured/`: a summarizer's
reading of a code list is not a primary source. Every quotation below is from that extraction.

**What a dictionary page is and is not.** Each transaction-set page gives a purpose sentence and
the loop/segment table (position, name, mandatory/optional, max use). Each segment page gives
element-by-element name, type, requirement and syntax notes. Each element page gives its code
list. **None of them says which N1 qualifier, which reporting code, or which optional segment a
real trading partner uses** — that is implementation-guide material, and none was read.

---

## 1. The transaction sets — purpose sentences

| Set | URL | Purpose, quoted |
| --- | --- | --- |
| 940 Warehouse Shipping Order | `/940` | *"This transaction set can be used to enable the depositor to advise a warehouse to make a shipment, confirm a shipment, or modify or cancel a previously transmitted shipping order."* |
| 943 Warehouse Stock Transfer Shipment Advice | `/943` | *"The transaction set can be used by a depositor or an agent of the depositor to advise the recipient that a transfer shipment has been made. This transaction set provides a receiving location with detail information concerning product being shipped to that location."* |
| 944 Warehouse Stock Transfer Receipt Advice | `/944` | *"The transaction set can be used by a receiving location to advise a depositor or an agent of the depositor that a transfer shipment has been received. This transaction set provides the depositor or the depositor's agent with detail information concerning product that has been received."* |
| 945 Warehouse Shipping Advice | `/945` | *"The transaction set can be used by the warehouse to advise the depositor that shipment was made. It is used to reconcile order quantities with shipment quantities."* |
| 947 Warehouse Inventory Adjustment Advice | `/947` | *"The transaction set can be used to inform a warehouse/depositor of a quantity or status change to inventory records. This transaction set provides detail information concerning the internal adjustments which occur between a warehouse and a depositor."* |
| 846 Inventory Inquiry/Advice | `/846` | four uses, of which: *"(3) for one location to supply another location with inventory information"* — and (4) an availability inquiry *"with no obligation on the seller ... to reserve that inventory."* |

All six pages describe themselves as a *"Draft Standard for Trial Use"*. Stedi's own (marketing)
gloss on `/940`: *"After the order has been fulfilled, Warehouse B will respond to Seller A with an
EDI 945 Warehouse Shipping Advice to confirm the fulfillment"* — Stedi's prose, not X12's.

The pairings stated by the source: **940 (order) → 945 (advice that shipment was made)** and
**943 (advice that a transfer shipment has been made, to the receiving location) → 944 (advice
that it has been received, back to the depositor)**. 947 is the third flow: adjustments not caused
by a receipt or shipment. 846 is a balance report.

## 2. Header ("beginning") segments — identity and purpose

| Set | Segment | Key elements (quoted names) |
| --- | --- | --- |
| 940 | `W05` Shipping Order Identification (`/segment/W05`) | W05-01 **Order Status Code** (473, M, *"Code identifying purpose of transaction set"*); W05-02 **Depositor Order Number** (285, **M**); W05-03 Purchase Order Number; W05-04/05 Link Sequence / Master Reference (Link) Number; W05-06 Transaction Type Code; W05-07 Action Code |
| 943, 945 | `W06` Warehouse Shipment Identification (`/segment/W06`) | W06-01 **Reporting Code** (514, M); W06-02 Depositor Order Number (O); W06-03 Date — *"W0603 is the actual date on which shipment was made."*; W06-04 **Shipment Identification Number**; W06-05 Agent Shipment ID Number; W06-06 Purchase Order Number; W06-07/08 Master Reference / Link Sequence; W06-10 **Shipping Date Change Reason Code** (891, *"Code informing a depositor why shipment of an order was delayed"*); W06-11 Transaction Type; W06-12 Action Code |
| 944 | `W17` Warehouse Receipt Identification (`/segment/W17`) | W17-01 **Reporting Code** (514, M); W17-02 Date (M) — *"W1702 is the date indicating the receipt of a delivery."*; W17-03 **Warehouse Receipt Number** (394, **M**, *"Identification number assigned to a stock replenishment receipt by the warehouse"*); W17-04 **Depositor Order Number** (O); W17-05 Shipment Identification Number (O); W17-06/07 time; W17-08/09 Master Reference / Link Sequence |
| 947 | `W15` Warehouse Adjustment Identification (`/segment/W15`) | W15-01 Date (M); W15-02 **Adjustment Number** — *"W1502 is the identification assigned to an inventory level or status adjustment by the warehouse."*; W15-03 Adjustment Number — *"W1503 is the identification assigned ... by the depositor."* (P0203: either both or neither); W15-04 **Transaction Set Purpose Code** (353, O); W15-05 Transaction Type; W15-06 Action Code |
| 846 | `BIA` (`/segment/BIA`) | BIA-01 Transaction Set Purpose Code (353, M); BIA-02 Report Type Code (755, M); BIA-03 Reference Identification — *"BIA03 identifies the number of the inquiry/advice that is transferred"*; BIA-04 Date (M); BIA-06 Action Code |

Shipment Identification Number (145), as defined on W17/W06: *"Identification number assigned to
the shipment by the shipper that uniquely identifies the shipment from origin to ultimate
destination and is not subject to modification"*.

Note what is **absent**: neither W17 nor W06 carries element 353 (Transaction Set Purpose Code).
The 944/943/945 "purpose" slot is element 514 Reporting Code; the 940's is element 473.

## 3. Purpose / correction vocabularies (code lists, quoted selectively)

**Element 473 Order Status Code** (`/element/473`, 12 codes — all quoted because the set is the
finding): `B Backorder Original` · `C Confirmation` · `D Delete` · `E Backorder Confirmation` ·
`F Cancel` · `G Changes to Other than Line Items` · `L Line Item Replace` · `N Original` ·
`R Change` · `S Future Dated Order` · `T Resubmission` · `X Simulation Exercise`.

**Element 514 Reporting Code** (`/element/514`, 13 codes; used by W17-01 and W06-01):
`F Full Detail` · `X Exceptions Only` · `N No Exceptions` · `J Original Transaction` ·
`R Replacement and Charge` · `A Inventory Adjustment, Full Detail` ·
`B Book Transfer of Inventory, Full Detail` · `C Customer Return - Full Detail` ·
`O Physical Inventory Overage, Full Detail` · `S Physical Inventory Shortage, Full Detail` ·
`P Production Receipt, Full Detail` (and 2 others not relevant). It mixes **report scope**
(full / exceptions only / no exceptions), **transaction kind** (return, production receipt, book
transfer, physical-inventory over/short) and **version** (original, replacement) in one
one-character code.

**Element 353 Transaction Set Purpose Code** (`/element/353`, 65 codes; used by W15-04 and BIA-01),
relevant values: `00 Original` · `01 Cancellation` · `04 Change` · `05 Replace` ·
`06 Confirmation` · `07 Duplicate` · `17 Cancel, to be Reissued` · `18 Reissue` ·
`22 Information Copy` · `25 Incremental` · `41 Corrected and Verified` ·
`42 Temporary Record` — *"Preliminary data that will be replaced with permanent information once
verification of accuracy and completeness has been performed"*.

**Element 893 Warehouse Detail Adjustment Identifier** (`/element/893`, 2 codes; used by W07-09 on
the 944 receipt line and W12-20 on the 945 shipment line), quoted in full:
`1 Adjustment Having Normal Effect on Inventory for Type of Transaction Set in which Code is Used` ·
`2 Adjustment Having Reversal Effect on Inventory for Type of Transaction Set in Which Code is Used`.
Definition: *"Code to identify detail line item as an adjustment to inventory levels"*.

Not read: element 306 Action Code (296 codes) and 640 Transaction Type Code (446 codes), both
present on W05/W06/W15.

## 4. Receipt (944) — line and totals

Detail loop 0200 (repeat 9999): `W07` Item Detail For Stock Receipt (M), `G69`, `N9`, `W20`; then
optional loop 0210 (repeat 50): `W13` Item Detail Exception (M) + `N9`. Heading also carries `W08`
Receipt Carrier Information, `W18` Probe Temperatures, `G08` Pallet Information. Summary: `W14`
Total Receipt Information (M).

- `W07` (`/segment/W07`): W07-01 **Quantity Received** (413, M, *"Number of shipping units
  received"*); W07-02 unit (355, M); W07-03 U.P.C. case code / W07-04..07, -10/-11 product ids;
  W07-08 **Warehouse Lot Number** (451, *"Reference number assigned by the warehouse"*); W07-09
  Warehouse Detail Adjustment Identifier (893). **No ordered/expected quantity on the line.**
- `W13` (`/segment/W13`): W13-01 Quantity (M); W13-02 unit (M); W13-03 **Receiving Condition Code**
  (412, M); W13-04 Warehouse Lot Number; W13-05 **Damage Reason Code** (853) — *"W1305 is required
  when W1303 equals "01" indicating damaged product."*
- `W14` (`/segment/W14`): W14-01 **Quantity Received** (M); W14-02 **Number of Units Shipped** (O);
  W14-03 **Quantity Damaged/On Hold** (O, *"Quantity of product received which cannot be shipped in
  its present form"*); W14-04 **Lading Quantity Received** (*"Number of units (pieces) of the lading
  quantity received"*); W14-05 Lading Quantity.
- `G08` (`/segment/G08`): G08-01 Quantity of Pallets Received; G08-02 Quantity of Pallets Returned
  (*"returned or exchanged"*); G08-03 **Quantity Contested** (*"Number of units representing any
  difference between quantity shipped and quantity received"*); G08-04 Receiving Condition Code.
- `W08` (`/segment/W08`): carrier SCAC, equipment, two seal numbers, W08-08 **Seal Status Code**
  (*"Code indicating condition of door seal upon arrival"*), W08-09 Unit Load Option Code.

**Element 412 Receiving Condition Code** (`/element/412`, 15 codes), relevant values:
`01 Damaged Product or Container` · `02 Quantity Short` · `03 Quantity Over` ·
`04 Quality Problem` · `05 Incorrect Product` · `07 Good Condition` · `08 Rejected` · `09 Hold` ·
`12 Quantity Over - Returned to Supplier` ·
`13 Quantity Received, But Cannot Process Because No Matching Ship Notice` ·
`14 Quantity Received and Processed with No Matching Ship Notice/Manifest`.

**Element 853 Damage Reason Code** (`/element/853`, 21 codes), e.g. `CC Case Crushing` ·
`HD Hidden Damage (Suspected or Actual)` · `IU Improper Unloading` · `LS Load Shift` ·
`VI Vehicle Impact` · `WC Wet or Stained` · `NR Not Reported`.

## 5. Transfer shipment advice (943) — the expected side of a receipt

Detail loop 0200 (repeat 9999): `W04` Item Detail Total (M, *"To designate those line items that
were shipped"*). `W04-01` **Number of Units Shipped** (382, M); product ids; freight/rate class;
commodity; W04-12 Pallet Block and Tiers. Summary `W03` Total Shipment Information: units shipped,
weight, volume, **W03-06 Lading Quantity** (*"Number of units (pieces) of the lading commodity"*).
Heading has `W27` Carrier Detail (M) and `W28` Consolidation Information.

## 6. Outbound: order (940) vs advice (945)

- 940 line `W01` (`/segment/W01`): W01-01 **Quantity Ordered** (330, M). Detail loop 0300 opens
  with `LX` + `MAN` Marks and Numbers + `SDQ` Destination Quantity; line loop 0310 adds `QTY`,
  `G62`, `W20`, hazmat. An `LX` loop 0330 is annotated *"The LX loop conveys serial number data."*
  Summary `W76` Total Shipping Order.
- 945 line `W12` Warehouse Item Detail (`/segment/W12`): W12-01 **Shipment/Order Status Code**
  (368, M, *"Code indicating the status of an order or shipment or the disposition of any
  difference between the quantity ordered and the quantity shipped for a line item or
  transaction"*); W12-02 **Quantity Ordered**; W12-03 **Number of Units Shipped**; W12-04
  **Quantity Difference** (*"variance between ordered and shipped quantities"*); W12-09 Warehouse
  Lot Number; W12-19 **Line Item Change Reason Code** (892); W12-20 Warehouse Detail Adjustment
  Identifier (893). Note: *"Whenever W1201 contains "IS", W1216, W1217, and W1218 refer to the
  original item ordered."*
- 945 detail loop 0300 opens with `LX`, `MAN`, **`PAL` Pallet Information**, `N9` — a
  container/pallet level **above** the item loop 0310. 945 also carries `G72` Allowance or Charge
  (heading and line).

**Element 368** (`/element/368`, 102 codes per W12's link), relevant: `CC Shipment Complete on (Date)` ·
`CL Complete` · `PR Partial Shipment` · `BP Shipment Partial, Back Order to Ship on (Date)` ·
`CP Partial Shipment on (Date), Considered No Backorder` · `SS Split Shipment` ·
`BO Back Ordered` · `IC Item Canceled` · `CS Shipment Complete with Substitution` ·
`IS Item Represents Substitution from Original Order` · `PS In Process, Scheduled to Ship On
(Date)` · `SH Shipped (Date)`.

**Element 892 Line Item Change Reason Code** (`/element/892`, 25 codes), e.g. `01 Out of Stock` ·
`04 On Hold` · `07 Inventory Discrepancy` · `09 Substitution` · `11 Loading Error` — *"Warehouse,
central customer pickup, or common carrier loaded wrong product"* · `14 Improperly Sized Order`.

**Element 891 Shipping Date Change Reason Code** (`/element/891`, 20 codes), e.g.
`02 Carrier Late` · `03 Weather` · `08 Held for Product` · `12 Shipping Location Workload` ·
`14 Depositor Handling`.

## 7. Handling units and marks

- `MAN` (`/segment/MAN`) MAN-01 **Marks and Numbers Qualifier** (88). Element 88 (`/element/88`,
  20 codes), relevant: `AA SSCC-18` · `GM SSCC-18 and Application Identifier` ·
  `CA Shipper-Assigned Case Number` · `MC Master Carton Number` — *"The identification number of
  the outermost (external) container in a shipment leaving the supplier's dock"* ·
  `W Pallet Number` · `SS Shipper Assigned Skid Number` · `CP Carrier-Assigned Package ID Number` ·
  `UC U.P.C. Shipping Container Code`. MAN02/MAN03 may express a **range** (*"MAN02 is the starting
  number of a sequential range and MAN03 is the ending number"*).
- `PAL` (`/segment/PAL`): pallet type, tiers, blocks, PAL-04 Pack — *"PAL04 (Pack) is the number of
  pieces on the pallet"*, pallet tare weight (*"PAL05 (Unit Weight) is the weight of the pallet
  alone, before loading"*), dimensions, gross weight/volume.
- `W20` (`/segment/W20`): W20-01 **Pack** — *"The number of inner containers, or number of eaches if
  there are no inner containers, per outer container"*; size, weight, volume, color.

The term "license plate" does not appear on any page read. SSCC-18 is the only standardised
handling-unit identifier offered.

## 8. Inventory adjustment (947)

Detail loop 0300 (M, repeat >1): `W19` Warehouse Adjustment Item Detail (M), `G69`, `N9`, `CS`,
`AMT`, `G62`; optional `N1` loop 0320 and serial `LX` loop 0330; `FA1/FA2` accounting loop. **No
summary/totals segment.**

`W19` (`/segment/W19`): W19-01 **Quantity or Status Adjustment Reason Code** (181, M, *"Code
indicating reason for change in level or status of inventory"*); W19-02 **Credit/Debit Quantity**
(477, M, *"Number of supplier units credited or debited"*); W19-03 unit (M); product ids;
W19-09 Warehouse Lot Number; weights; W19-16 **Inventory Transaction Type Code** (529, *"Code
defining inventory activity"*).

**Element 181** (`/element/181`, 48 codes), relevant: `03 Shipment Greater Than Previously
Reported` · `04 Receipt Less Than Previously Reported` · `53 Shipment Less Than Previously
Reported` · `54 Receipt Greater Than Previously Reported` · `05 Product Put on Hold` ·
`55 Product Taken Off Hold` · `06 Book Adjustment Decrease` · `56 Book Adjustment Increase` ·
`07 Product Dumped or Destroyed` · `51 Unable-to-Locate (UTL) Product Located` ·
`AA Physical Count` · `AB Accounting Error` · `AC Condition Change` · `AE Reidentification` ·
`AG Ownership Change` · `AK Transfer` · `AU Damaged in Facility` · `AV Damaged in Transit` ·
`AY Receipt Error` · `CO Consignment` · `CR Customer Returned Inventory` ·
`UD Unauthorized Destruction`. The list also carries petroleum-terminal codes (`BN Tariff
Deduction`, `BD Nonrecoverable` — *"unretrievable/unusable liquid product located in the bottom of a
storage tank"*).

**Element 529 Inventory Transaction Type Code** (`/element/529`, 16 codes, quoted in full):
`AD Inventory Adjustment - Decrease` · `AJ Inventory Adjustments` · `BO Bonded Inventory` ·
`CM Commitment` · `DM Damaged` · `DP Dumped or Destroyed` · `DU Inventory Adjustment - Dual` ·
`IT In-Transit` · `PA Physical Inventory Adjustments` · `QU Hold/Quarantined Inventory` ·
`RC Receipts` · `RD Reconditioned On Hand` · `RE Recoup` · `RT Retail Inventory` ·
`SA Saleable Inventory` · `WH Wholesale Inventory`. It mixes **activity** (receipts, adjustment)
with **stock status buckets** (saleable, hold/quarantined, damaged, bonded, in-transit).

## 9. Balances (846)

`LIN` loop (repeat 10000) with a nested `QTY` loop (repeat 99): QTY-01 **Quantity Qualifier**
(673, 832 codes), QTY-02 Quantity. Relevant 673 values: `17 Quantity on Hand` ·
`33 Quantity Available for Sale (stock quantity)` · `QH Quantity on Hold` · `74 Damaged Goods` ·
`20 Unusable Quantity` · `29 Projected Available Inventory` · `02 Cumulative Quantity` ·
`39 Shipped Quantity`. Also `SDQ` Destination Quantity (by location) and `DTM`. BIA-02 Report Type
(755) includes e.g. `MM Manufacturer Inventory Report`, `SI Seller Inventory Report`,
`DD Distributor Inventory Report`; no "warehouse/depositor" report type was found by search of the
list.

## 10. Parties

Every set carries an `N1` loop in its heading (944: M, repeat 10; 943/945: M, repeat 10; 940:
optional, repeat 10; 947: M, repeat 100). Element 98 (`/element/98`, already noted in
`stedi-x12-reference/captured/`) offers, relevant: `DE Depositor` · `WH Warehouse` ·
`SF Ship From` · `ST Ship To` · `SU Supplier/Manufacturer` · `BT Bill-to-Party` ·
`CN Consignee` · `RL Reporting Location` · `ON Product Position Holder`. **The dictionary does not
say which of these each set uses**; that is partner-guide material.

## 11. Pages fetched but not used

`/element/667` was fetched by mistake and not read. `/segment/G62`, `/segment/LIN`, `/segment/SDQ`,
`/segment/QTY`, `/segment/W27` were fetched and only skimmed for structure.
