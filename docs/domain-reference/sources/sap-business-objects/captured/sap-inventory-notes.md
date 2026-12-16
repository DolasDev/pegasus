# Notes: SAP inventory management, handling units and warehouse goods movements

Read 2026-12-15. SAP's documentation is proprietary and states no reuse license, so these are
**notes plus short quoted excerpts** with URL and retrieval date, per `sources/README.md`'s storage
policy. They are not a mirror. Raw page bytes for the static pages are kept at `../local/pages/`
(gitignored), with checksums in `../local/SHA256SUMS`.

Scope: the **inventory and warehouse** part of `src:sap-business-objects` only (MM-IM, LE-SHP,
LO-HU, WM, EWM). Finance, procurement and order objects were not read.

## How it was read, and how far to trust each quote

- **The current help portal does not render.** `help.sap.com/docs/...` pages (S/4HANA) and
  `api.sap.com` (SAP Business Accelerator Hub, including `API_MATERIAL_DOCUMENT_SRV`) return a
  JavaScript shell with no body. Neither could be read.
- **The legacy static library does render.** `help.sap.com/saphelp_<release>/helpdata/...` pages
  for R/3 4.6C, R/3 Enterprise 4.70 and EWM 2007/7.0/9.3/9.4 serve plain HTML. Most quotes below
  come from them. **They are old releases** (4.6C dates from about 2000). The concepts below have
  stayed the same since, but where wording matters for S/4HANA it is a separate claim.
- **Verification.** Every quote marked **[V]** was string-matched against the raw downloaded
  bytes (HTML stripped, whitespace collapsed) and not only taken from a summarizer. Quotes marked
  **[S]** come from a summarizer read (WebFetch) of a page whose raw bytes are a JS shell
  (`userapps.support.sap.com` KBAs). Quotes marked **[C]** come only from a search-engine snippet
  or a secondary (non-SAP or community) page and are **grade C**.

## Page index

| Key | URL | Product / release | Title |
| --- | --- | --- | --- |
| MVT | https://help.sap.com/saphelp_46C/helpdata/EN/fc/6cec6eb435d1118b3f0060b03ca329/content.htm | MM-IM 4.6C (IMG doc) | Copy, Change Movement Types |
| REV | https://help.sap.com/saphelp_46C/helpdata/EN/8a/caa5bcde1111d2b479006094b9440a/content.htm | PP-PI-PMA 4.6C | Reversing of Goods Movements |
| REVREF | https://help.sap.com/saphelp_46c/helpdata/en/a5/63327d43a211d189410000e829fbbd/content.htm | MM-IM 4.6C | Entering a Reversal Document with Reference to a Material Document |
| REVMVT | https://help.sap.com/saphelp_46c/helpdata/en/a5/63328a43a211d189410000e829fbbd/content.htm | MM-IM 4.6C | Entering a Material Document with a Reversal Movement Type |
| ARCH | https://help.sap.com/saphelp_470/helpdata/en/8d/3e5d37462a11d189000000e8323d3a/content.htm | MM-IM 4.70 | Archiving Material Documents (MM-IM) |
| STY | https://help.sap.com/saphelp_46C/helpdata/EN/12/085d9e470311d1894a0000e8323352/content.htm | SAP Retail 4.6C | Inventory Management: Stock Types |
| SCAT | https://help.sap.com/saphelp_470/helpdata/en/c6/f83b924afa11d182b90000e829fbfe/content.htm | WM 4.70 | Stock Category |
| SPST | https://help.sap.com/saphelp_470/helpdata/en/c6/f83b854afa11d182b90000e829fbfe/content.htm | WM 4.70 | Types of Stock (Special Stock) |
| HU | https://help.sap.com/SAPHELP_470/Helpdata/EN/c8/a44b779f3211d2858d0000e81ddea0/content.htm | LO-HU 4.70 | Handling Unit |
| HUEWM | https://help.sap.com/saphelp_ewm2007/helpdata/en/2e/d93d41d19bf623e10000000a155106/content.htm | EWM 2007 | Handling Unit (HU) |
| HUREV | https://help.sap.com/saphelp_470/helpdata/en/73/f5364cdd7a11d3b4fe006094b9b9dd/content.htm | LO-HU 4.70 | Reversing Goods Movements for HUs |
| HUPICK | https://help.sap.com/SAPHELP_470/Helpdata/EN/73/f53655dd7a11d3b4fe006094b9b9dd/content.htm | LO-HU 4.70 | Goods Issue and Picking |
| HUPGI | https://help.sap.com/SAPHELP_470/Helpdata/EN/d6/23453817146924e10000009b38f8cf/content.htm | HU in process mfg 4.70 | Partial Goods Issue Posting with HU |
| BATCH | https://help.sap.com/saphelp_470/helpdata/EN/30/e1a997db3611d185160000e82013e8/content.htm | LO-BM 4.70 | Batch |
| ODLV | https://help.sap.com/saphelp_470/helpdata/en/dd/560739545a11d1a7020000e829fd11/content.htm | LE-SHP 4.70 | Outbound Delivery Structure |
| GISHP | https://help.sap.com/saphelp_46c/helpdata/en/dd/560a80545a11d1a7020000e829fd11/content.htm | LE-SHP 4.6C | Goods Issue |
| GIWMS | https://help.sap.com/doc/9f3cbf53d25ab64ce10000000a174cb4/3.6/en-US/2425c55368511f4be10000000a174cb4.html | SAP WMS 3.6 | Goods Issue |
| GREWM | https://help.sap.com/saphelp_ewm93/helpdata/en/67/c8cb53ad377114e10000000a174cb4/content.htm | EWM 9.3 | Goods Receipt Posting |
| QUANT | https://help.sap.com/saphelp_snc70/helpdata/EN/4b/c49585921f4c88e10000000a42189e/content.htm | EWM (SCM 7.0 library) | Quant |
| SDET | https://help.sap.com/doc/saphelp_ewm94/9.4/en-US/98/cdcb53ad377114e10000000a174cb4/content.htm | EWM 9.4 | Stock Determination |
| DIFF | https://help.sap.com/saphelp_ewm70/helpdata/en/4c/b4e7d24c1f1921e10000000a15822b/content.htm | EWM 7.0 | Difference Analysis |
| PIDIFF | https://help.sap.com/saphelp_46C/helpdata/EN/12/0863e7470311d1894a0000e8323352/content.htm | SAP Retail 4.6C | Physical Inventory: Differences |
| LOWN | https://learning.sap.com/courses/basic-customizing-in-sap-s-4hana-ewm/setting-up-availability-groups-for-inventory-management-im | SAP Learning, S/4HANA EWM | Setting Up Availability Groups for IM |
| LPI | https://learning.sap.com/courses/exploring-foundations-of-physical-inventory-in-sap-s-4hana-cloud-private-edition/defining-movement-types-and-reason-codes | SAP Learning, S/4HANA | Defining Movement Types and Reason Codes |
| LGR | https://learning.sap.com/courses/processes-in-sap-s-4hana-ewm/processing-goods-receipt | SAP Learning, S/4HANA EWM | Processing Goods Receipt |
| KBA-MVT | https://userapps.support.sap.com/sap/support/knowledge/en/3697643 | KBA, S/4HANA Cloud Public | 3697643 Goods Movement types |
| KBA-NUM | https://userapps.support.sap.com/sap/support/knowledge/en/3535266 | KBA, S/4HANA Cloud Public | 3535266 Understanding the handling of Material Document Numbers |

All retrieved 2026-12-15.

## 1. Material document: the record of a goods movement

- Every goods movement must carry a movement type. MVT [V]: *"When you enter a goods movement,
  you must always enter the movement type."*
- **Identity: number + year.** REVREF [V]: *"Enter the document number of the material document to
  be canceled, along with the material document year."* ARCH [V]: *"the material document number
  depends on the transaction type and the year"*, with example ranges (goods issue 1999:
  `0049000000 - 0049999999`; goods receipt 1999: `0050000000 - …`).
- **Header and items.** No static page that defines the material document's header/item split was
  readable. The pattern is evident from REVREF [V]: *"The list contains all of the items of the
  document to be canceled."* Secondary [C] (SAP Learning, seen only in search snippets): the
  header carries document date, posting date, header text and creator, and each item carries
  plant, storage location, movement type and quantity.
- **No edit after posting.** REV [V]: if you entered incorrect data, *"you cannot make these
  changes in the material document. You must reverse the goods movement and post it again."*
  KBA-NUM [C, search snippet only; the preview page does not show it]: *"A material document is
  immutable which means it can only be archived but cannot be deleted nor adjusted after
  posting."*
- **Downstream documents are copies and are not edited either.** GISHP [V]: delivery data *"is
  copied from the outbound delivery into the goods issue document, which cannot be changed
  manually. Any changes must be made in the outbound delivery itself."*

## 2. Reversal / cancellation

- **A reversal is a new document.** REV [V]: *"The system creates a material document (reversal
  document) for each reversal posting"*.
- **Two ways to reverse:**
  - *with reference*. REVREF [V]: you enter the original's number and year and get an item list.
    *"To cancel the entire document, select all of the items."* (so you can also cancel some items)
  - *without reference*, by posting the reversal movement type. REVMVT [V]: *"You enter a reversal
    document without reference to a material document"* … *"You can use this function to reverse
    partial quantities, for example."*
- **Reversal movement type = +1.** MVT [V]: *"The reversal movement type is the movement type + 1
  (reversal of 101 = 102)."* KBA-MVT [S] repeats this for S/4HANA Cloud.
- **Reversal is not the same as a return.** MVT [V], 122: *"Using movement type 122, you can
  distinguish real return deliveries for a purchase order or order from cancellations (102)."*
  You must give a reason for a 122 return, and its *"effects … correspond to a cancellation of
  movement type 101."*
- **Rules once HUs are involved.** HUREV [V]: *"Reversal documents cannot be reversed. It is also
  not possible to reverse a material document that was posted before the material document that
  was just reversed. For handling units, only the document that was posted most recently can be
  reversed."* Prerequisite: *"Handling units that were involved in goods movement postings may not
  be changed after the material posting. This includes repacking as well as assignment to a
  document."*

## 3. Movement types cited (MVT [V] unless marked)

| Code | Text as SAP spells it | Note |
| --- | --- | --- |
| 101 | Goods receipt for purchase order or order | a stock type (unrestricted, QI, blocked) can be entered at GR |
| 102 | (reversal of 101) | by the +1 rule |
| 103 / 105 | Goods receipt … into GR blocked stock / Release from GR blocked stock | 105 *"has the same effects as 101"* |
| 122 | Return delivery to supplier or to production | reason is required; effect = cancellation of 101 |
| 123 | Reversal of return delivery | |
| 311 | Transfer posting storage location to storage location in one step | |
| 411 | Transfer posting of special stocks E, K, and Q to company's own stock | ownership change |
| 551 / 553 / 555 | Scrapping from unrestricted-use / quality inspection / blocked stock | KBA-MVT [S] repeats 551 |
| 601 | Goods issue for delivery (Shipping) | *"created automatically with the Goods issue for delivery function"* |
| 602 | (reversal of 601) | by the +1 rule only; no entry of its own was read |
| 631 / 633 | Transfer posting unrestricted use - customer consignment stock / Goods issue from customer consignment | special stock W |
| 701 / 703 | Inventory differences in unrestricted-use / quality inspection stock (MM-IM) | *"generated automatically during inventory difference posting"* |
| 702 / 704 / 707 / 708 | count decrease (unrestricted, QI) / increase and decrease (blocked) | LPI [V]: 702 *"is used when there is a decrease in unrestricted-use stock as determined by a physical inventory count"* |
| 711 ff. | Inventory differences … (LE-WM) | the WM-side counterpart |

The list can be configured. MVT [V] is the IMG step *"Copy, Change Movement Types"*: *"In this step,
you can change the setting of existing movement types[,] define new movement types"*.

## 4. Stock types, stock categories and special stocks

- **Three stock types.** STY [V]: *"From the Requirements Planning point of view, the
  unrestricted-use stock is always available. Stock in quality inspection or blocked stock is not
  available for withdrawals in the standard system."*
- **Blocked because damaged.** SCAT [V]: blocked stock is *"a company's own stock that should not be
  used. Stock can be blocked, for example, because it has been damaged and for various other
  reasons."* Separately, *"blocked stock returns"* (category R) *"is neither valuated nor is it
  considered to be unrestricted-use stock."*
- **Special stock = separate on grounds of ownership.** SPST [V]: *"Special stock is managed
  separately … for reasons of ownership or for various factors reflecting the location in which
  they are kept."* Consignment (K): *"This stock remains in the ownership of the vendor until it is
  removed from the warehouse and used for production purposes or taken over into the company's own
  valuated stock."* Its *"special stock number … is the same as the supplier (vendor) number"*.
  Returnable transport packaging (M): *"the property of the vendor and is therefore not included
  in the customer's valuated stock."*
- **EWM splits owner from the party entitled to dispose.** LOWN [V]: *"The owner is the
  organization that owns the stock. Usually this is a plant. For vendor consignment stock, the
  vendor (which is known from the inbound delivery) is the owner"* and *"The party entitled to
  dispose is the organization that is entitled to dispose of stock."* QUANT [V] lists the party
  entitled to dispose in the **stock key**. SDET [S] says that during stock removal EWM
  *"considers … Owner and Stock Type"*.
- **Customer-owned stock held for a third party (the 3PL case) was not found in any SAP page we
  read.** Special stock W is *customer consignment*: the company's own goods held at the customer
  (MVT 631/633). That is the reverse of a warehouse holding a customer's goods.

## 5. Balances vs documents

- **ECC / R/3.** No static page that describes the balance tables (MARD, MCHB) was read. The
  relationship came only from secondary sources.
- **S/4HANA (all [C]).** SAP Community and other secondary sources say that `MATDOC` replaced the
  header/item tables `MKPF`/`MSEG`, that the stored aggregate stock tables were dropped, and that
  stock is computed "on the fly" from material documents. One secondary source (cnblogs) says
  standard reads go through a compacted `MATDOC_EXTRACT` instead. The SAP Community blog post
  (https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-sap/sap-s-4hana-inventory-management-tables-new-simplified-data-model-nsdm/ba-p/13497469)
  returned **HTTP 403**. SAP Note 2206980, which it cites, returned **404** (login required).
  **Neither primary was read.**
- What the readable pages *do* show is that a document drives the stock change. GISHP [V]: when
  goods issue is posted, *"Warehouse stock of the material is reduced by the delivery quantity"*.
  GIWMS [V]: *"Goods issue posting results in a decrease in stock in the warehouse."*

## 6. Planned vs posted: deliveries and warehouse tasks

- **The delivery is the plan, the goods movement is the fact.** ODLV [V]: *"The outbound delivery
  is made up of a document header and any number of items."* Its items carry *"Delivery quantity"*,
  *"Picking date"* and *"Tolerances for under- or overdelivery"*. GISHP [V]: *"The outbound
  delivery forms the basis of goods issue posting."*
- **EWM inbound.** GREWM [V]: *"If you receive products delivered in a goods receipt process, you
  must post a goods receipt for the inbound delivery."* *"You can either post the goods receipt for
  the entire inbound delivery, or a partial goods receipt only. If you confirm one or more warehouse
  tasks, carry out a goods receipt posting…"* With HUs, *"you may post goods receipts only for
  complete HUs."* LGR [V]: *"The goods receipt posting would be performed when the goods have
  physically arrived."* LGR [V] says it *"can be done automatically when confirming the warehouse
  task for putaway"*, and *"The warehouse task is a document that tells the warehouse worker what
  to do"*.
- **Picking.** GIWMS [V]: *"You create transfer orders for picking on the basis of the outbound
  delivery."*

## 7. Batch, handling unit, quant

- **Batch.** BATCH [V]: *"The quantity or partial quantity of a certain material or product that
  has been produced according to the same recipe, and represents one homogenous, non- reproducible
  unit with unique specifications."* A batch is a property of the goods, not a container.
- **Handling unit.** HU [V]: *"A handling unit is always a combination of materials and packaging
  materials."* *"A handling unit consists of a handling unit header and handling unit items. For
  identification purposes, it is given a unique number."* *"Handling units have unique, scannable
  identification numbers that can be formed according to standards such as EAN 128 or SSCC."*
- **Nesting.** HU [V]: *"Handling units can be nested, meaning that you can also create new handling
  units from several handling units"*. HUEWM [V]: items *"can consist of products, auxiliary
  packaging materials, or other handling units"*.
- **Partial removal.** HUPICK [V]: *"for a partial pick, the partial quantity that was picked must
  be transfer-posted to a new handling unit. This handling unit is called a pick HU."* HUPGI [V]:
  *"The HU maintains its status, and an HU with contents remaining can be used again."*
- **Quant (EWM).** QUANT [V]: *"Stock of a specific product with the same characteristics in one
  storage bin, resource, transportation unit (TU), or handling unit (HU)."* Stock attributes
  include *"goods receipt date"*. A quant splits on partial moves and is deleted when emptied
  (summarizer read of the same page, [S]).

## 8. Differences, over/short, damage, scrapping

- **Count differences replace book stock and post a document.** PIDIFF [V]: *"The current stock
  level as per the book value is replaced by the quantity actually counted. Similar to the document
  created at goods receipt, the system creates an article document."* There are value tolerances
  per user group.
- **EWM difference analyzer.** DIFF [V]: differences arise from *"Creating physical inventory
  documents[,] Confirming warehouse tasks (WTs)[,] Claims from sales orders[,] Claims from stock
  transfers"*. *"The individual differences are given a link to the document that has caused the
  difference."* When differences are posted, *"In the ERP system, a material document is created
  automatically that reflects the goods movement"*. Reasons for differences are configured.
- **Reason codes.** LPI [V]: the Reason for Movement field *"captures why an inventory adjustment
  was made (for example, counting error, damage, theft)"*.
- **Over/under delivery** appears only as an item tolerance on the delivery (ODLV [V]). No page we
  read gives an inbound over/short/damage receiving procedure.
- **Scrapping** is a goods movement out of a stock type (551/553/555, MVT [V]). It is not an edit
  to the stock.

## Inaccessible on 2026-12-15

- `help.sap.com/docs/...` (all current S/4HANA and EWM pages): JS shell, no body.
- `api.sap.com/api/API_MATERIAL_DOCUMENT_SRV/*`: JS shell. A search snippet [C] mentions only
  `Cancel` / `CancelItem` function imports in the SAP Cloud SDK docs.
- SAP Community blog on the S/4 inventory data model: HTTP 403. SAP Note 2206980: HTTP 404.
- KBA full text (3535266, 3140804): login required. Only the previews and search snippets could be
  read.
