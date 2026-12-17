# Odoo Inventory (community, 17.0) — cited excerpts and notes

Notes plus short quoted excerpts, per `sources/README.md` ("capture only what is cited"; not a
mirror). Odoo community is LGPL-3; even so, only the lines the analysis cites are reproduced here.
The full fetched files are in `sources/odoo/local/` (gitignored) and hashed in `registry.yaml`.

- **Version read:** Odoo **17.0** (branch `17.0`, head `b9b17fbe7677a52550861d0c596ceed7347fbd0e`
  per the GitHub branches API on retrieval day; raw files fetched from the branch, not the sha).
  Three 18.0 files were fetched only to check two version differences (§E).
- **Retrieved:** 2026-12-15.
- **Code base URL:** `https://raw.githubusercontent.com/odoo/odoo/17.0/addons/stock/` + path.
  Line numbers below are of those files as fetched.
- **Docs base URL:** `https://www.odoo.com/documentation/17.0/applications/` + path.

Excerpts are verbatim except `…` elisions. Notes in plain text are ours.

---

## A. Code — `addons/stock/models/stock_move.py`

**A1. Demand vs quantity (L54–60, L158–159).**

```python
    product_uom_qty = fields.Float(
        'Demand', …
        help="This is the quantity of product that is planned to be moved."
             "Lowering this quantity does not generate a backorder."
             "Changing this quantity on assigned moves affects "
             "the product reservation, and should be done with care.")
…
    quantity = fields.Float(
        'Quantity', compute='_compute_quantity', digits='Product Unit of Measure', inverse='_set_quantity', store=True)
```

L332–340 (`_compute_quantity` docstring): *"This field represents the sum of the move lines
`quantity`. It allows the user to know if there is still work to do. … this field will be used in
`_action_done` in order to know if the move will need a backorder or an extra move."*

**A2. Move states (L97–110).**

```python
    state = fields.Selection([
        ('draft', 'New'),
        ('waiting', 'Waiting Another Move'),
        ('confirmed', 'Waiting Availability'),
        ('partially_available', 'Partially Available'),
        ('assigned', 'Available'),
        ('done', 'Done'),
        ('cancel', 'Cancelled')], …
        help="* New: The stock move is created but not confirmed.\n"
             "* Waiting Another Move: A linked stock move should be done before this one.\n"
             "* Waiting Availability: The stock move is confirmed but the product can't be reserved.\n"
             "* Available: The product of the stock move is reserved.\n"
             "* Done: The product has been transferred and the transfer has been confirmed.")
```

Note: `_recompute_state` (L2073–2092) derives `assigned` / `partially_available` / `confirmed` /
`waiting` from `quantity` vs `product_uom_qty` and from chained origin moves; `done`/`cancel` are
terminal there (L2079: `if move.state in ('cancel', 'done') … continue`).

**A3. `picked` (L111–114).** *"This checkbox is just indicative, it doesn't validate or generate any
product moves."*

**A4. Return link, owner restriction (L143–146, L150–153).**

```python
    origin_returned_move_id = fields.Many2one(
        'stock.move', 'Origin return move', copy=False, index=True,
        help='Move that created the return move', check_company=True)
    returned_move_ids = fields.One2many('stock.move', 'origin_returned_move_id', 'All returned moves', …)
…
    # used to depict a restriction on the ownership of quants to consider when marking this move as 'done'
    restrict_partner_id = fields.Many2one(
        'res.partner', 'Owner ', …)
```

**A5. Chaining (L88–95).** `move_dest_ids` *"Optional: next stock move when chaining them"*;
`move_orig_ids` *"Optional: previous stock move when chaining them"*.

**A6. Scrap and inventory flags (L129–130, L141).** `scrapped` is `related='location_dest_id.scrap_location'`;
`is_inventory = fields.Boolean('Inventory')`.

**A7. Done moves cannot be cancelled (L1814–1816).**

```python
    def _action_cancel(self):
        if any(move.state == 'done' and not move.scrapped for move in self):
            raise UserError(_('You cannot cancel a stock move that has been set to \'Done\'. Create a return in order to reverse the moves which took place.'))
```

**A8. Other guards on done/cancel.** L652–655 (`write`): *"You cannot change a cancelled stock move,
create a new line instead."*; *"You cannot change the UoM for a stock move that has been set to
'Done'."* L819: *"You cannot unreserve a stock move that has been set to 'Done'."* L2030: *"You
cannot split a stock move that has been set to 'Done' or 'Cancel'."* L1998–2001: moves not in
draft/cancel that are chained cannot be deleted.

**A9. Validation: over → extra move, under → backorder (L1909–1985, abridged).**

```python
    def _action_done(self, cancel_backorder=False):
        …
            if (move.quantity <= 0 or not move.picked) and not move.is_inventory:
                if float_compare(move.product_uom_qty, 0.0, …) == 0 or cancel_backorder:
                    move._action_cancel()
        …
            moves_ids_todo |= move._create_extra_move().ids
        …
                if float_compare(move.quantity, move.product_uom_qty, precision_digits=rounding) < 0:
                    …
                    new_move_vals = move._split(qty_split)
                    backorder_moves_vals += new_move_vals
        …
        moves_todo.mapped('move_line_ids').sorted()._action_done()
        …
        moves_todo.write({'state': 'done', 'date': fields.Datetime.now()})
        …
        if picking and not cancel_backorder:
            backorder = picking._create_backorder()
```

L1858–1865 (`_create_extra_move` docstring): *"If the quantity done on a move exceeds its quantity
todo, this method will create an extra move … The rationale for the creation of an extra move is the
application of a potential push rule that will handle the extra quantities."*

L1957–1967: on validation, a destination package whose positive quants sit in more than one location
raises *"You cannot move the same package content more than once in the same transfer or split the
same package into two location."*

---

## B. Code — `addons/stock/models/stock_move_line.py`

**B1. Line fields (L36–38, L42–58).**

```python
    quantity = fields.Float(
        'Quantity', digits='Product Unit of Measure', copy=False, store=True,
        compute='_compute_quantity', readonly=False)
…
    package_id = fields.Many2one(
        'stock.quant.package', 'Source Package', ondelete='restrict', …)
…
    lot_id = fields.Many2one(
        'stock.lot', 'Lot/Serial Number', …)
    lot_name = fields.Char('Lot/Serial Number Name')
    result_package_id = fields.Many2one(
        'stock.quant.package', 'Destination Package', …
        help="If set, the operations are packed into this package")
…
    owner_id = fields.Many2one(
        'res.partner', 'From Owner', …
        help="When validating the transfer, the products will be taken from this owner.")
```

L78: `state = fields.Selection(related='move_id.state', store=True, …)` — the line has no state of
its own.

Note: in 17.0 the one `quantity` field carries the *reserved* quantity while the move is open and the
*done* quantity once it is done (the reservation index at L333–339 filters
`state NOT IN ('cancel','done') AND quantity_product_uom > 0 AND not picked`). This is a 17.0
refactor; earlier versions had separate `reserved_uom_qty` / `qty_done`. Our reading, from the code.

**B2. Posting to quants (L571–579, L674–676).**

```python
    def _action_done(self):
        """ This method is called during a move's `action_done`. It'll actually move a quant from
        the source location to the destination location, and unreserve if needed in the source
        location.

        This method is intended to be called on all the move lines of a move. This method is not
        intended to be called when editing a `done` move (that's what the override of `write` here
        is done.
        """
…
            ml._synchronize_quant(-ml.quantity_product_uom, ml.location_id, action="reserved")
            available_qty, in_date = ml._synchronize_quant(-ml.quantity_product_uom, ml.location_id)
            ml._synchronize_quant(ml.quantity_product_uom, ml.location_dest_id, package=ml.result_package_id, in_date=in_date)
```

Note: source quant keyed by `package_id`; destination quant keyed by `result_package_id`. Quant
identity is `(product, location, lot, package, owner)` throughout (`_synchronize_quant`, L688–712).

**B3. Editing a done line rewrites history in place (L433–441, L494–526).**

```python
        triggers = [
            ('location_id', 'stock.location'),
            ('location_dest_id', 'stock.location'),
            ('lot_id', 'stock.lot'),
            ('package_id', 'stock.quant.package'),
            ('result_package_id', 'stock.quant.package'),
            ('owner_id', 'res.partner'),
            ('product_uom_id', 'uom.uom')
        ]
…
        # When editing a done move line, the reserved availability of a potential chained move is impacted. …
            mls = self.filtered(lambda ml: ml.move_id.state == 'done' and ml.product_id.type == 'product')
…
            for ml in mls:
                # undo the original move line
                in_date = ml._synchronize_quant(-ml.quantity_product_uom, ml.location_dest_id, package=ml.result_package_id)[1]
                ml._synchronize_quant(ml.quantity_product_uom, ml.location_id, in_date=in_date)
…
                # Log a note
                if ml.picking_id:
                    ml._log_message(ml.picking_id, ml, 'stock.track_move_template', vals)
…
        res = super(StockMoveLine, self).write(vals)

        for ml in mls:
            available_qty, dummy = ml._synchronize_quant(-ml.quantity_product_uom, ml.location_id)
            ml._synchronize_quant(ml.quantity_product_uom, ml.location_dest_id, package=ml.result_package_id)
```

Note: no compensating record is written; the done line's values are overwritten and the quants are
un-posted and re-posted. The only trace is a chatter note on the picking (`_log_message`).
L427: *"Changing the product is only allowed in 'Draft' state."*

**B4. Done lines cannot be deleted (L540–543).** *"You can not delete product moves if the picking is
done. You can only correct the done quantities."*

**B5. Creating a line directly in `done` state posts immediately (L402–416).** Lines created on an
already-done move (the "unlocked" picking case) call `Quant._update_available_quantity` at create.

---

## C. Code — `addons/stock/models/stock_quant.py`

**C1. Quant fields (L59–93).** `location_id` (required), `lot_id`, `package_id` (*"The package
containing this quant"*), `owner_id` (*"This is the owner of the quant"*), `quantity`
(*"Quantity of products in this quant, … readonly=True"*), `reserved_quantity`, `in_date`
(*"Incoming Date"*).

**C2. Count fields (L99–110).** `inventory_quantity` *"Counted Quantity"*; `inventory_diff_quantity`
*"Indicates the gap between the product's theoretical quantity and its counted quantity."*

**C3. Inventory mode forbids identity edits (L360–372).** Forbidden on write in inventory mode:
`['product_id', 'location_id', 'lot_id', 'package_id', 'owner_id']` → *"Quant's editing is
restricted, you can't do this operation."* L379: *"Quants are auto-deleted when appropriate. If you
must manually delete them, please ask a stock manager to do it."* — and even a manager's delete is
`inventory_quantity = 0; _apply_inventory()` (L380–382), i.e. a move.

**C4. Adjustment = a done move to/from the inventory-loss location (L1049–1068, L1255–1300).**

```python
    def _apply_inventory(self):
        …
            raise UserError(_('Only a stock manager can validate an inventory adjustment.'))
        for quant in self:
            # Create and validate a move so that the quant matches its `inventory_quantity`.
            if float_compare(quant.inventory_diff_quantity, 0, …) > 0:
                move_vals.append(
                    quant._get_inventory_move_values(quant.inventory_diff_quantity,
                                                     quant.product_id.with_company(quant.company_id).property_stock_inventory,
                                                     quant.location_id, package_dest_id=quant.package_id))
            else:
                …
        moves = self.env['stock.move'].with_context(inventory_mode=False).create(move_vals)
        moves._action_done()
```

`_get_inventory_move_values`: name from context `inventory_name`, else *"Product Quantity
Confirmed"* / *"Product Quantity Updated"*; sets `'is_inventory': True`, `'restrict_partner_id':
self.owner_id.id`, and a line carrying `lot_id`, `package_id`/`result_package_id`, `owner_id`.

**C5. Quants are a maintained balance, deduplicated by a job (L1075–1130, L1162–1231).**
`_update_available_quantity` docstring: *"Increase or decrease `quantity` or 'reserved quantity' of a
set of quants for a given set of product_id/location_id/lot_id/package_id/owner_id."* It writes
`quant.quantity + quantity` in place. `_merge_quants` docstring: *"In a situation where one
transaction is updating a quant … and another concurrent one calls this function with the same
argument, we'll create a new quant … This method will find and deduplicate these quants."* —
`GROUP BY product_id, company_id, location_id, lot_id, package_id, owner_id`. `_unlink_zero_quants`
deletes zero rows. `_quant_tasks` = merge + unlink.

Note: there is no routine that recomputes quants from move history. Our reading: absence in the
files read, not a documented statement.

**C6. Reservation by owner (L794–811, `_get_gather_domain`).** Non-strict: an owner filter is applied
only `if owner_id`; strict: `('owner_id', '=', owner_id and owner_id.id or False)`.

**C7. Package (L1460–1532).**

```python
class QuantPackage(models.Model):
    """ Packages containing quants and/or other packages """
    _name = "stock.quant.package"
…
    name = fields.Char(
        'Package Reference', copy=False, index='trigram', required=True,
        default=lambda self: self.env['ir.sequence'].next_by_code('stock.quant.package') or _('Unknown Pack'))
    quant_ids = fields.One2many('stock.quant', 'package_id', 'Bulk Content', readonly=True, …)
    package_type_id = …
    location_id = fields.Many2one(
        'stock.location', 'Location', compute='_compute_package_info', …)
    owner_id = fields.Many2one(
        'res.partner', 'Owner', compute='_compute_owner_id', …)
    package_use = fields.Selection([
        ('disposable', 'Disposable Box'),
        ('reusable', 'Reusable Box'),
        ], …)
    valid_sscc = fields.Boolean('Package name is valid SSCC', compute='_compute_valid_sscc')
```

Notes: `location_id` is *computed* from the location of its positive quants (L1491–1499); `owner_id`
is computed — set only if all quants share one owner (L1501–1507). The docstring says "and/or other
packages" but 17.0 has no parent-package field (grep for `parent` in the class: none). `unpack()`
(L1528–1532): `self.quant_ids.move_quants(message=_("Quantities unpacked"), unpack=True)`.

---

## D. Code — `stock_picking.py`, wizards, others

**D1. Picking (`stock_picking.py` L382–545).**

```python
class Picking(models.Model):
    _name = "stock.picking"
    …
    _description = "Transfer"
…
    name = fields.Char(
        'Reference', default='/',
        copy=False, index='trigram', readonly=True)
    origin = fields.Char(
        'Source Document', index='trigram',
        help="Reference of the document")
…
    backorder_id = fields.Many2one(
        'stock.picking', 'Back Order of', …
        help="If this shipment was split, then this field links to the shipment which contains the already processed part.")
…
    return_id = fields.Many2one('stock.picking', 'Return of', …
        help="If this picking was created as a return of another picking, this field links to the original picking.")
…
    state = fields.Selection([
        ('draft', 'Draft'),
        ('waiting', 'Waiting Another Operation'),
        ('confirmed', 'Waiting'),
        ('assigned', 'Ready'),
        ('done', 'Done'),
        ('cancel', 'Cancelled'),
    ], string='Status', compute='_compute_state', …
…
    owner_id = fields.Many2one(
        'res.partner', 'Assign Owner', …
        help="When validating the transfer, the products will be assigned to this owner.")
…
    is_locked = fields.Boolean(default=True, help='When the picking is not done this allows changing the '
                               'initial demand. When the picking is done this allows '
                               'changing the done quantities.')
…
    _sql_constraints = [
        ('name_uniq', 'unique(name, company_id)', 'Reference must be unique per company!'),
    ]
```

Picking state is `compute='_compute_state'` (from its moves). L847–848 (`create`): `vals['name'] =
picking_type.sequence_id.next_by_id()`. Operation-type sequence prefix (L156–158): `'prefix':
wh.code + '/' + vals['sequence_code'] + '/', 'padding': 5`. Operation type `code` (L45):
`[('incoming', 'Receipt'), ('outgoing', 'Delivery'), ('internal', 'Internal Transfer')]`.
`create_backorder` (L139–145): Ask / Always / Never — *"Never: remaining products are cancelled"*.

L978–996 (`_action_done`): `if picking.owner_id: picking.move_ids.write({'restrict_partner_id':
…}); picking.move_line_ids.write({'owner_id': …})`.
L1246–1249: `action_toggle_is_locked` flips `is_locked` — no other effect.
L1294–1309 (`_create_backorder`): *"create a new picking, the backorder, and move the stock.moves
that are not `done` or `cancel` into it."* L952–956 (`action_cancel`): `self.move_ids._action_cancel()`.
L1500–1523 (`_put_in_pack`): creates a `stock.quant.package` and writes it as `result_package_id` on
the selected lines. L1024–1062 (`_check_entire_pack`): a `stock.package_level` is created when a
picking's lines account for the whole content of a source package.

**D2. Return wizard (`addons/stock/wizard/stock_picking_return.py`).** L52: *"You may only return
Done pickings."* L68: *"No products to return (only lines in Done state and not fully returned yet can
be returned)."* `_prepare_move_default_values` (L94–111): the return move's `location_id` is the
original move's `location_dest_id`, `location_dest_id` the original source (or a return location),
`'origin_returned_move_id': return_line.move_id.id`, `'state': 'draft'`. `_prepare_picking_default_values`
(L113–127): `'return_id': self.picking_id.id`, `'origin': _("Return of %s", self.picking_id.name)`.
`_create_returns` ends with `new_picking.action_confirm(); new_picking.action_assign()` — the return
is a new, ordinary transfer that must itself be validated.

**D3. Scrap (`models/stock_scrap.py`).** State `draft`/`done` (L50–53). `do_scrap` (L140–152):
`name = …next_by_code('stock.scrap')`; creates a move to `scrap_location_id` (`'scrapped': True`,
line carries `package_id`, `owner_id`, `lot_id`) and runs `_action_done()` immediately. Optional
`picking_id` and `origin` (*"Source Document"*). No reason field in 17.0.

**D4. Lot (`models/stock_lot.py` L23–40, L92–102).** `_description = 'Lot/Serial'`; `name` default
from `ir.sequence` `stock.lot.serial`, help *"Unique Lot/Serial Number"*; `ref` *"Internal reference
number in case it differs from the manufacturer's lot/serial number"*; `product_id` required.
`_check_unique_lot`: *"The combination of serial number and product must be unique across a
company."*

**D5. Locations (`models/stock_location.py` L35–43).** `usage`: `supplier` (*"Vendor Location"*),
`view`, `internal`, `customer`, `inventory` (*"Inventory Loss"*), `production`, `transit`.

**D6. Warehouse steps (`models/stock_warehouse.py` L57–72).** `reception_steps`: `one_step`,
`two_steps` (*"Receive goods in input and then stock (2 steps)"*), `three_steps` (*"input, then
quality and then stock"*). `delivery_steps`: `ship_only`, `pick_ship`, `pick_pack_ship`. Locations
`wh_input_stock_loc_id`, `wh_qc_stock_loc_id`, `wh_output_stock_loc_id`, `wh_pack_stock_loc_id`.

**D7. Valuation excludes owned stock (`addons/stock_account/models/stock_move.py` L556–562).**

```python
    def _should_exclude_for_valuation(self):
        """Determines if this move should be excluded from valuation based on its partner.
        :return: True if the move's restrict_partner_id is different from the company's partner (indicating
                it should be excluded from valuation), False otherwise.
        """
        self.ensure_one()
        return self.restrict_partner_id and self.restrict_partner_id != self.company_id.partner_id
```

---

## E. 18.0 spot checks (`https://raw.githubusercontent.com/odoo/odoo/18.0/addons/stock/models/`)

- `stock_move.py` L2020–2022: the same *"You cannot cancel a stock move that has been set to
  'Done'. Create a return …"* guard — unchanged.
- `stock_scrap.py` L56–57: `scrap_reason_tag_ids = fields.Many2many(comodel_name='stock.scrap.reason.tag', …)`;
  L232 `_name = 'stock.scrap.reason.tag'`. **Scrap reasons are new in 18.0**; 17.0 has none.
- `stock_quant.py` L1582–1584: `stock.quant.package` still present; still no parent-package field.

---

## F. Documentation (17.0) — short excerpts

**F1. Consignment** — `inventory_and_mrp/inventory/shipping_receiving/daily_operations/owned_stock.html`,
"Consignment: buy and sell stock without owning it":

> "suppliers will sometimes let companies store and sell products in the company's warehouse,
> without having to buy those items up-front. This is called consignment."

> "Consignment stock is not actually purchased from the vendor; it is simply received and stored.
> … every receipt of consignment stock will start by creating manual receipts."

> "Since the products received from the vendor will be owned by the same vendor, the Receive From
> and Assign Owner fields must match."

> "Since the consignee does not actually own consignment stock, these products are not reflected in
> the Stock Valuation report, and have no impact on the consignee's inventory valuation."

> (Stock on hand report) "For consignment products, the Owner column will be populated with the
> owner of those products".

**F2. Packages** — `inventory_and_mrp/inventory/product_management/configure/package.html`:

> "A package is a physical container holding one or more products. Packages can also be used to
> store items in bulk."

> "the Move Entire Packages feature can be enabled on an operation type to update a package's
> contained item's location upon updating the package's location."

> "Package type … Create package types to include the weight of the package itself (e.g. boxes,
> pallets, other shipping containers)".

**F3. Multi-step receipt** — `…/daily_operations/receipts_delivery_two_steps.html`:

> "In the two-step receipt process, products are received in an input area, then transferred to
> stock. … The products are not available for further processing, until they are transferred into
> stock."

`…/daily_operations/receipts_three_steps.html`: "products are received in an input area, then
transferred to a quality area for inspection. Products that pass the quality inspection are then
transferred into stock."

**F4. Three-step delivery** — `…/daily_operations/delivery_three_steps.html`:

> "products that are part of a delivery order are picked in the warehouse according to their
> removal strategy, and brought to a packing zone. After the items have been packed into the
> different shipments in the packing zone, they are brought to an output location before being
> shipped."

> "Once the delivery order is validated, the product leaves the WH/Output location and moves to the
> Partners/Customers location. Then, the status of the document will change to Done."

**F5. Inventory adjustments** — `inventory_and_mrp/inventory/warehouses_storage/inventory_management/count_products.html`:

> "The discrepancy between the two counts can be due to damages, human errors, theft, or other
> factors."

> "At this stage, the count (inventory adjustment) is recorded, but not yet applied."

> "From this pop-up menu, a reference or reason can be assigned to the inventory adjustment. By
> default, the Inventory Reason field is pre-populated with the date the adjustment is being made
> on".

> "Applying an inventory adjustment simultaneously creates a stock move line (SML) in the Moves
> History report for traceability."

> "In the time between the actual count and applying the inventory adjustment, product moves can
> occur. In that case, the on-hand quantity in the database can change and no longer be consistent
> with the counted quantity. As an extra precaution, Odoo asks for confirmation before applying".

**F6. Scrap** — `…/inventory_management/scrap_inventory.html`:

> "Scrapping inventory … removing scrapped products from physical inventory, and placing it in a
> virtual scrap location (Virtual Locations/Scrap)."

> "Scrap orders (SPs) can also be created from existing operations, such as receipts, delivery
> orders, and internal transfers".

**F7. Returns** — `sales/sales/products_prices/returns.html`:

> "Returns are completed using Reverse Transfers … On the validated delivery order, click Return."

> "click Return to confirm the return. This generates a new warehouse operation for the incoming
> returned product(s). Upon receiving the return, the warehouse team validates the warehouse
> operation".

> "validated, or sent, invoices cannot be changed."

**F8. Reservation methods** — `…/inventory/shipping_receiving/reservation_methods.html`: three
methods (*At Confirmation*, *Manually*, *Before scheduled date*), set per operation type; "When the
Type of Operation is changed to Receipt on an Operations Type form, reservation methods are not
available."

---

## G. Not read / not reachable

- The 17.0 docs page for **lots** was fetched but read only for the receipt-assignment passage
  (`product_tracking/lots.html`: "Clicking Validate before assigning a lot number triggers an error,
  indicating that a lot number must be assigned before validating the receipt.").
- No 17.0 docs page dedicated to **backorders** or to **unlocking done transfers** was found from the
  Inventory index; both are read from code only (D1, B3).
- Enterprise-only modules (Barcode, Quality) were not read; three-step receipt's "quality" step is
  read only as a location, not as the Quality app's checks.
